import { audit, type Db, type RequestContext } from "@verity/db";

export interface CrmChoices { dealStart: "crm" | "both"; wonCustomer: boolean; wonPromises: boolean; wonToCrm: boolean; peopleToCrm: boolean }

export async function crmChoices(db: Db): Promise<CrmChoices> {
  return (await db.query<CrmChoices>(
    `SELECT deal_start AS "dealStart", won_customer AS "wonCustomer", won_promises AS "wonPromises", won_to_crm AS "wonToCrm", people_to_crm AS "peopleToCrm" FROM tenant_settings`)).rows[0]!;
}

/** Queues a new record for the CRM. Nothing is queued when no CRM is connected: it simply stays in Selverity. */
export async function queueForCrm(db: Db, ctx: RequestContext, kind: "deal" | "customer" | "person", refId: string): Promise<boolean> {
  const r = await db.query(
    `INSERT INTO crm_outbox (tenant_id, kind, ref_id, created_by) SELECT $1, $2, $3, app_user_id()
     WHERE EXISTS (SELECT 1 FROM crm_connections WHERE status <> 'disconnected') ON CONFLICT DO NOTHING`, [ctx.tenantId, kind, refId]);
  return !!r.rowCount;
}

/** The buyer's own confirmed words on why they bought, newest for each question. A question that later went backwards is left out. */
export interface BoughtBecause { question: "why_change" | "criteria" | "worth"; quote: string; who: string | null; at: string }

const day = (d: Date) => d.toISOString().slice(0, 10);
const spoken = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * A won deal becomes a customer: the record, who looks after them, the renewal date, what was promised and why they
 * bought. Runs as the customer's system user. A customer that's already here keeps its numbers; it only gains the promises.
 */
export async function makeCustomer(db: Db, ctx: RequestContext, dealId: string, at: Date): Promise<{ accountId: string; created: boolean; promises: number } | null> {
  const s = await crmChoices(db);
  if (!s.wonCustomer) return null;
  const deal = (await db.query<{ id: string; name: string; owner_id: string; owner: string; amount: string; close_date: string | null; account_id: string | null }>(
    `SELECT d.id, d.name, d.owner_id, u.name AS owner, d.amount, d.close_date::text AS close_date, d.account_id FROM deals d JOIN users u ON u.id = d.owner_id WHERE d.id = $1 AND d.is_won`, [dealId])).rows[0];
  if (!deal) return null;
  let accountId = deal.account_id;
  if (!accountId) {
    accountId = (await db.query<{ id: string }>("SELECT id FROM accounts WHERE lower(name) = lower($1) ORDER BY created_at LIMIT 1", [deal.name])).rows[0]?.id
      ?? (await db.query<{ id: string }>("INSERT INTO accounts (tenant_id, name, owner_id) VALUES ($1, $2, $3) RETURNING id", [ctx.tenantId, deal.name, deal.owner_id])).rows[0]!.id;
    await db.query("UPDATE deals SET account_id = $2 WHERE id = $1", [deal.id, accountId]);
  }
  const words = (await db.query<{ question_key: BoughtBecause["question"]; status: string; quote: string | null; speaker: string | null; occurred_at: Date }>(
    `SELECT DISTINCT ON (question_key) question_key, status, quote, speaker, occurred_at FROM evidence
     WHERE deal_id = $1 AND question_key IN ('why_change', 'criteria', 'worth') AND status IN ('verified', 'contradicted') ORDER BY question_key, occurred_at DESC`, [deal.id])).rows
    .filter((w) => w.status === "verified" && w.quote?.trim())
    .map((w): BoughtBecause => ({ question: w.question_key, quote: w.quote!.trim(), who: w.speaker, at: w.occurred_at.toISOString() }));

  // The close date can still sit in the future when a deal is marked won early; they're a customer from today at the latest.
  const today = day(at), since = deal.close_date && deal.close_date < today ? deal.close_date : today;
  const created = !!(await db.query(
    `INSERT INTO customer_profiles (tenant_id, account_id, arr, customer_since, renewal_date, csm_id, sponsor_status, bought_because, from_deal)
     VALUES ($1, $2, $3, $4::date, ($4::date + interval '1 year')::date,
       (SELECT u.id FROM users u WHERE u.role = 'csm' AND u.active AND NOT u.is_system ORDER BY (SELECT count(*) FROM customer_profiles c WHERE c.csm_id = u.id), u.name LIMIT 1), 'none', $5, $6)
     ON CONFLICT (account_id) DO NOTHING`, [ctx.tenantId, accountId, deal.amount, since, JSON.stringify(words), deal.id])).rowCount;
  if (created) await db.query(
    `INSERT INTO account_team (tenant_id, account_id, user_id, role) SELECT $1, account_id, csm_id, 'csm' FROM customer_profiles WHERE account_id = $2 AND csm_id IS NOT NULL ON CONFLICT DO NOTHING`, [ctx.tenantId, accountId]);

  let promises = 0;
  if (s.wonPromises) {
    const matters = words.find((w) => w.question === "criteria");
    // What we still owe them, not what they owe us or what colleagues owe each other.
    const owed = (await db.query<{ text: string; owner: string; due: string }>(
      `SELECT p.text, u.name AS owner, p.due::text AS due FROM promises p JOIN users u ON u.id = p.owner_id
       WHERE p.deal_id = $1 AND p.with_id IS NULL AND p.kept_at IS NULL AND p.dropped_at IS NULL ORDER BY p.due, p.created_at`, [deal.id])).rows;
    const list = [
      ...(matters ? [{ text: matters.quote, source: `${matters.who ?? "The buyer"} said it matters most, ${spoken(matters.at)}` }] : []),
      ...owed.map((p) => ({ text: p.text, source: `${p.owner} promised it for ${spoken(p.due)}` })),
    ];
    for (const p of list) promises += (await db.query(
      `INSERT INTO customer_promises (tenant_id, account_id, position, promise, source, status)
       SELECT $1, $2, (SELECT coalesce(max(position) + 1, 0) FROM customer_promises WHERE account_id = $2), $3, $4, 'open'
       WHERE NOT EXISTS (SELECT 1 FROM customer_promises WHERE account_id = $2 AND lower(promise) = lower($3))`, [ctx.tenantId, accountId, p.text, p.source])).rowCount ?? 0;
  }
  if (s.wonToCrm) await queueForCrm(db, ctx, "customer", deal.id);
  if (created) await db.query("SELECT raise_moment($1, $2, 'customer', $3, $4, $5, $6)", [ctx.tenantId, deal.id, `${deal.name} is a customer now`,
    promises ? `${promises} ${promises === 1 ? "promise" : "promises"} carried over. Check them while it's fresh.` : "Add what you promised them while it's fresh.", `/accounts/${accountId}?view=customer`, at]);
  await audit(db, ctx, { actorType: "system", action: "customer.from_deal", entityType: "account", entityId: accountId, details: { dealId: deal.id, created, promises } });
  return { accountId, created, promises };
}
