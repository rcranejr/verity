import type pg from "pg";
import { audit, withContext, type Db, type RequestContext } from "@verity/db";
import { withRetry } from "./retry.js";
import type { CrmAdapter, CustomerCard, FieldMapping } from "./types.js";
import type { BoughtBecause } from "./won.js";

/** A person has to fix something first. Retried on the next sync like any other failure. */
class NotYet extends Error {}

/** The background sync gives up after this many tries (about a day); Sync now always tries again. */
const MAX_TRIES = 100;
const NAMES = { hubspot: "HubSpot", salesforce: "Salesforce" } as const;

async function ownerIn(db: Db, adapter: CrmAdapter, userId: string): Promise<string> {
  const o = (await db.query<{ name: string; crm_owner_id: string | null }>(
    `SELECT u.name, (SELECT o.crm_owner_id FROM crm_owners o WHERE o.provider = $2 AND o.active AND o.email = lower(u.email) LIMIT 1) AS crm_owner_id FROM users u WHERE u.id = $1`, [userId, adapter.provider])).rows[0];
  if (!o?.crm_owner_id) throw new NotYet(`${o?.name ?? "The owner"} isn't a user in ${NAMES[adapter.provider]} with the same email`);
  return o.crm_owner_id;
}

/** The company's id in the CRM: the one it already has, one with the same website or name, or a new one. */
async function companyIn(db: Db, adapter: CrmAdapter, accountId: string, crmOwnerId: string | null, sleep?: (ms: number) => Promise<void>): Promise<string> {
  const a = (await db.query<{ name: string; website: string | null; crm_id: string | null }>("SELECT name, website, crm_id FROM accounts WHERE id = $1 FOR UPDATE", [accountId])).rows[0]!;
  if (a.crm_id) return a.crm_id;
  const crmId = await withRetry(() => adapter.ensureCompany!({ name: a.name, website: a.website, crmOwnerId }), 5, 500, sleep);
  // When another company here already stands for that CRM record, the next sync puts the deal on it.
  await db.query("UPDATE accounts SET crm_id = $2 WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM accounts WHERE crm_id = $2)", [accountId, crmId]);
  return crmId;
}

async function sendDeal(db: Db, adapter: CrmAdapter, dealId: string, sleep?: (ms: number) => Promise<void>): Promise<string | null> {
  const d = (await db.query<{ name: string; owner_id: string; amount: string; stage: string; close_date: string | null; is_closed: boolean; is_won: boolean; crm_id: string | null; account_id: string | null; next_step: string | null }>(
    "SELECT name, owner_id, amount, stage, close_date::text AS close_date, is_closed, is_won, crm_id, account_id, next_step FROM deals WHERE id = $1 FOR UPDATE", [dealId])).rows[0];
  if (!d || d.crm_id) return null;
  if (!d.account_id) throw new NotYet("Put this deal on a company first");
  if (!d.close_date) throw new NotYet("Give this deal a close date first");
  const mapping = (await db.query<{ m: FieldMapping | null }>("SELECT crm_field_mapping AS m FROM tenant_settings")).rows[0]?.m ?? {};
  const stages = await withRetry(() => adapter.listStages(), 5, 500, sleep);
  const stage = d.is_closed ? stages.find((s) => s.isClosed && s.isWon === d.is_won)
    : stages.find((s) => !s.isClosed && (mapping.stages?.[s.id] ?? s.id) === d.stage) ?? stages.find((s) => !s.isClosed);
  if (!stage) throw new NotYet(`${NAMES[adapter.provider]} has no stage that fits this deal`);
  const crmOwnerId = await ownerIn(db, adapter, d.owner_id), companyCrmId = await companyIn(db, adapter, d.account_id, crmOwnerId, sleep);
  const { crmId } = await adapter.createDeal!({ name: d.name, amount: Number(d.amount), closeDate: d.close_date, stageId: stage.id, pipelineId: stage.pipelineId ?? null, crmOwnerId, companyCrmId, nextStep: d.next_step }, mapping);
  await db.query("UPDATE deals SET crm_id = $2 WHERE id = $1", [dealId, crmId]);
  return null;
}

/** The customer as the CRM should show it: written fresh each time from what Selverity has now. */
async function cardFor(db: Db, dealId: string): Promise<(CustomerCard & { accountId: string; ownerId: string }) | null> {
  const c = (await db.query<{ account_id: string; owner_id: string; name: string; crm_id: string | null; since: string; renews: string | null; csm: string | null; because: BoughtBecause[] }>(
    `SELECT c.account_id, d.owner_id, a.name, d.crm_id, c.customer_since::text AS since, c.renewal_date::text AS renews, u.name AS csm, c.bought_because AS because
     FROM deals d JOIN accounts a ON a.id = d.account_id JOIN customer_profiles c ON c.account_id = a.id LEFT JOIN users u ON u.id = c.csm_id WHERE d.id = $1`, [dealId])).rows[0];
  if (!c) return null;
  const promises = (await db.query<{ promise: string }>("SELECT promise FROM customer_promises WHERE account_id = $1 ORDER BY position", [c.account_id])).rows.map((p) => p.promise);
  return { accountId: c.account_id, ownerId: c.owner_id, name: c.name, dealCrmId: c.crm_id, since: c.since, renews: c.renews, csm: c.csm, promises, because: c.because.map((b) => ({ quote: b.quote, who: b.who })) };
}

const nice = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
/** The note marketing and everyone else reads in the CRM. */
export function customerNote(c: CustomerCard): string[] {
  return [
    `${c.name} has been a customer since ${nice(c.since)}.`,
    `Looked after by ${c.csm ?? "nobody yet"}.${c.renews ? ` Renews ${nice(c.renews)}.` : ""}`,
    ...(c.promises.length ? ["", "What we promised:", ...c.promises.map((p) => `- ${p}`)] : []),
    ...(c.because.length ? ["", "Why they bought, in their own words (ask them before using this in public):", ...c.because.map((b) => `"${b.quote}"${b.who ? ` ${b.who}` : ""}`)] : []),
    "", "Written by Selverity.",
  ];
}

async function sendPerson(db: Db, adapter: CrmAdapter, id: string, sleep?: (ms: number) => Promise<void>): Promise<string | null> {
  const p = (await db.query<{ name: string; title: string | null; email: string | null; account_crm_id: string | null; company: string; owner_id: string | null }>(
    `SELECT s.name, s.title, s.email, a.crm_id AS account_crm_id, a.name AS company, a.owner_id FROM plan_stakeholders s JOIN account_plans p ON p.id = s.plan_id JOIN accounts a ON a.id = p.account_id WHERE s.id = $1`, [id])).rows[0];
  if (!p) return null;   // removed since
  if (!p.account_crm_id) throw new NotYet(`${p.company} isn't in ${NAMES[adapter.provider]} yet`);
  await withRetry(() => adapter.ensureContact!({ name: p.name, title: p.title, email: p.email, companyCrmId: p.account_crm_id! }), 5, 500, sleep);
  return null;
}

export interface OutboxResult { sent: number; waiting: number; errors: string[] }

/**
 * Sends new deals, customers and people to the CRM, oldest first. Each one is saved on its own, so one refusal never
 * loses another record's CRM id and nothing is created twice. Only the first CRM connected gets them.
 */
export async function pushOutbox(pool: pg.Pool, ctx: RequestContext, adapter: CrmAdapter, all: boolean, sleep?: (ms: number) => Promise<void>): Promise<OutboxResult> {
  const items = await withContext(pool, ctx, async (db) => (await db.query<{ id: string; kind: "deal" | "customer" | "person"; ref_id: string }>(
    `SELECT id, kind, ref_id FROM crm_outbox WHERE sent_at IS NULL AND ($2 OR attempts < ${MAX_TRIES})
       AND $1 = (SELECT provider FROM crm_connections WHERE status <> 'disconnected' ORDER BY connected_at NULLS LAST, provider LIMIT 1)
     ORDER BY created_at, (kind = 'deal') DESC LIMIT 50`, [adapter.provider, all])).rows);
  let sent = 0;
  const errors: string[] = [];
  for (const it of items) {
    try {
      await withContext(pool, ctx, async (db) => {
        if (!adapter.createDeal || !adapter.ensureCompany || !adapter.markCustomer || !adapter.ensureContact) throw new NotYet("This CRM can't take new records");
        let note: string | null = null;
        if (it.kind === "deal") note = await sendDeal(db, adapter, it.ref_id, sleep);
        else if (it.kind === "person") note = await sendPerson(db, adapter, it.ref_id, sleep);
        else {
          const c = await cardFor(db, it.ref_id);
          if (c) {
            const crmOwnerId = await ownerIn(db, adapter, c.ownerId).catch(() => null);
            note = await adapter.markCustomer(await companyIn(db, adapter, c.accountId, crmOwnerId, sleep), c, customerNote(c));
          }
        }
        await db.query("UPDATE crm_outbox SET sent_at = now(), attempts = attempts + 1, note = $2 WHERE id = $1", [it.id, note]);
        await audit(db, ctx, { actorType: "sync", action: `crm.send_${it.kind}`, entityType: it.kind === "person" ? "plan_stakeholder" : "deal", entityId: it.ref_id, details: { provider: adapter.provider } });
      });
      sent++;
    } catch (err) {
      const message = (err as Error).message.slice(0, 300);
      errors.push(message);
      await withContext(pool, ctx, (db) => db.query("UPDATE crm_outbox SET attempts = attempts + 1, note = $2 WHERE id = $1", [it.id, message]));
    }
  }
  return { sent, waiting: errors.length, errors: [...new Set(errors)] };
}
