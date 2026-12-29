import { audit, type Db, type RequestContext } from "@verity/db";
import { withRetry } from "./retry.js";
import { makeCustomer } from "./won.js";
import type { CrmAdapter, DealFieldUpdate, FieldMapping } from "./types.js";

/**
 * CRM search results can lag a few seconds (HubSpot's search index, for one), so each sync re-reads a window
 * before the last sync. Upserts are idempotent, so reading a record twice is harmless; missing one isn't.
 */
export const SYNC_OVERLAP_MS = 30 * 60_000;
const withOverlap = (d: Date | null) => (d ? new Date(d.getTime() - SYNC_OVERLAP_MS) : null);

export interface SyncResult {
  upserted: number;
  skippedUnknownOwner: number;
}

/**
 * Pulls changed deals from one CRM into Selverity. Runs as the tenant's system user (an admin)
 * so it can write deals for every rep, and still cannot touch any other customer's data.
 */
export async function syncDeals(db: Db, ctx: RequestContext, adapter: CrmAdapter, sleep?: (ms: number) => Promise<void>): Promise<SyncResult> {
  const conn = (await db.query<{ id: string; last_synced_at: Date | null }>(
    "SELECT id, last_synced_at FROM crm_connections WHERE provider = $1", [adapter.provider],
  )).rows[0];
  if (!conn) throw new Error(`No ${adapter.provider} connection for this customer`);
  const mapping = ((await db.query<{ crm_field_mapping: FieldMapping }>("SELECT crm_field_mapping FROM tenant_settings")).rows[0]?.crm_field_mapping) ?? {};
  const owners = new Map(
    (await db.query<{ id: string; email: string }>("SELECT id, lower(email) AS email FROM users WHERE active")).rows.map((u) => [u.email, u.id]),
  );

  const startedAt = new Date();
  let cursor: string | null = null;
  let upserted = 0;
  let skippedUnknownOwner = 0, customers = 0;
  do {
    const page = await withRetry(() => adapter.listChangedDeals(withOverlap(conn.last_synced_at), cursor, mapping), 5, 500, sleep);
    for (const d of page.deals) {
      const ownerId = owners.get(d.ownerEmail.toLowerCase());
      if (!ownerId) { skippedUnknownOwner++; continue; }
      let accountId: string | null = null;
      if (d.accountCrmId) {
        accountId = (await db.query<{ id: string }>(
          `INSERT INTO accounts (tenant_id, crm_id, name, owner_id, industry, employees, website) VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (tenant_id, crm_id) DO UPDATE SET name = EXCLUDED.name,
             industry = coalesce(EXCLUDED.industry, accounts.industry), employees = coalesce(EXCLUDED.employees, accounts.employees),
             website = coalesce(accounts.website, EXCLUDED.website) RETURNING id`,
          [ctx.tenantId, d.accountCrmId, d.accountName ?? "Unknown account", ownerId, d.accountIndustry ?? null, d.accountEmployees ?? null, d.accountWebsite ?? null],
        )).rows[0]!.id;
      }
      // A deal that arrives already won is history. One we were working that turns won makes a customer.
      const was = (await db.query<{ is_won: boolean }>("SELECT is_won FROM deals WHERE crm_id = $1", [d.crmId])).rows[0];
      // A company picked in Selverity stays when the CRM has none on the deal.
      const saved = await db.query<{ id: string }>(
        `INSERT INTO deals (tenant_id, crm_id, name, owner_id, amount, stage, close_date, is_closed, is_won, account_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (tenant_id, crm_id) DO UPDATE SET name = EXCLUDED.name, owner_id = EXCLUDED.owner_id,
           amount = EXCLUDED.amount, stage = EXCLUDED.stage, close_date = EXCLUDED.close_date,
           is_closed = EXCLUDED.is_closed, is_won = EXCLUDED.is_won, account_id = coalesce(EXCLUDED.account_id, deals.account_id), updated_at = now() RETURNING id`,
        [ctx.tenantId, d.crmId, d.name, ownerId, d.amount, d.stage, d.closeDate, d.isClosed, d.isWon, accountId],
      );
      if (was && !was.is_won && d.isWon && (await makeCustomer(db, ctx, saved.rows[0]!.id, startedAt))?.created) customers++;
      upserted++;
    }
    cursor = page.nextCursor;
  } while (cursor);

  await db.query("UPDATE crm_connections SET last_synced_at = $1 WHERE id = $2", [startedAt, conn.id]);
  await audit(db, ctx, { actorType: "sync", action: "crm.sync", entityType: "crm_connection", entityId: conn.id, details: { provider: adapter.provider, upserted, skippedUnknownOwner, customers } });
  return { upserted, skippedUnknownOwner };
}

/**
 * Pulls changed calls, emails, meetings and tasks. Activities are matched to their owner by email
 * and to a deal by the deal's CRM id; activities for deals Selverity hasn't synced yet keep no deal link.
 */
export async function syncActivities(db: Db, ctx: RequestContext, adapter: CrmAdapter, sleep?: (ms: number) => Promise<void>): Promise<SyncResult> {
  const conn = (await db.query<{ id: string; activities_synced_at: Date | null }>(
    "SELECT id, activities_synced_at FROM crm_connections WHERE provider = $1", [adapter.provider],
  )).rows[0];
  if (!conn) throw new Error(`No ${adapter.provider} connection for this customer`);
  const owners = new Map(
    (await db.query<{ id: string; email: string }>("SELECT id, lower(email) AS email FROM users WHERE active")).rows.map((u) => [u.email, u.id]),
  );
  const startedAt = new Date();
  let cursor: string | null = null;
  let upserted = 0;
  let skippedUnknownOwner = 0;
  do {
    const page = await withRetry(() => adapter.listChangedActivities(withOverlap(conn.activities_synced_at), cursor), 5, 500, sleep);
    for (const a of page.activities) {
      const ownerId = owners.get(a.ownerEmail.toLowerCase());
      if (!ownerId) { skippedUnknownOwner++; continue; }
      await db.query(
        `INSERT INTO activities (tenant_id, owner_id, deal_id, kind, subject, occurred_at, crm_id)
         VALUES ($1, $2, (SELECT id FROM deals WHERE crm_id = $3), $4, $5, $6, $7)
         ON CONFLICT (tenant_id, crm_id) DO UPDATE SET owner_id = EXCLUDED.owner_id, deal_id = EXCLUDED.deal_id,
           kind = EXCLUDED.kind, subject = EXCLUDED.subject, occurred_at = EXCLUDED.occurred_at`,
        [ctx.tenantId, ownerId, a.dealCrmId, a.kind, a.subject, a.occurredAt, a.crmId],
      );
      upserted++;
    }
    cursor = page.nextCursor;
  } while (cursor);
  await db.query("UPDATE crm_connections SET activities_synced_at = $1 WHERE id = $2", [startedAt, conn.id]);
  await audit(db, ctx, { actorType: "sync", action: "crm.sync_activities", entityType: "crm_connection", entityId: conn.id, details: { provider: adapter.provider, upserted, skippedUnknownOwner } });
  return { upserted, skippedUnknownOwner };
}

/**
 * Writes approved CRM updates back to the CRM, one deal at a time. Runs as the tenant's system user.
 * A failure is recorded on the proposal and retried on the next run; it never undoes the change in Selverity.
 */
export async function pushApprovedUpdates(db: Db, ctx: RequestContext, adapter: CrmAdapter, sleep?: (ms: number) => Promise<void>): Promise<{ pushed: number; failed: number; errors: string[] }> {
  const mapping = ((await db.query<{ crm_field_mapping: FieldMapping }>("SELECT crm_field_mapping FROM tenant_settings")).rows[0]?.crm_field_mapping) ?? {};
  const toCrmStage = (key: string) => Object.entries(mapping.stages ?? {}).find(([, v]) => v === key)?.[0] ?? key;
  const rows = (await db.query<{ id: string; deal_id: string; crm_id: string | null; field: string; proposed_value: string }>(
    `SELECT p.id, p.deal_id, d.crm_id, p.field, p.proposed_value FROM crm_update_proposals p JOIN deals d ON d.id = p.deal_id
     WHERE p.status = 'approved' AND p.pushed_at IS NULL ORDER BY p.decided_at`,
  )).rows;
  const byDeal = new Map<string, typeof rows>();
  for (const r of rows) byDeal.set(r.deal_id, [...(byDeal.get(r.deal_id) ?? []), r]);
  let pushed = 0, failed = 0;
  const errors: string[] = [];
  for (const list of byDeal.values()) {
    const crmId = list[0]!.crm_id;
    const ids = list.map((r) => r.id);
    if (!crmId) {
      await db.query("UPDATE crm_update_proposals SET push_error = 'Deal is not linked to a CRM record' WHERE id = ANY($1::uuid[])", [ids]);
      failed += ids.length;
      errors.push("A deal isn't linked to a CRM record");
      continue;
    }
    const f: DealFieldUpdate = {};
    for (const r of list) {
      if (r.field === "close_date") f.closeDate = r.proposed_value;
      if (r.field === "stage") f.stage = toCrmStage(r.proposed_value);
      if (r.field === "amount") f.amount = Number(r.proposed_value);
      if (r.field === "next_step") f.nextStep = r.proposed_value;
    }
    try {
      await withRetry(() => adapter.updateDealFields(crmId, f, mapping), 5, 500, sleep);
      await db.query("UPDATE crm_update_proposals SET pushed_at = now(), push_error = NULL WHERE id = ANY($1::uuid[])", [ids]);
      pushed += ids.length;
    } catch (err) {
      await db.query("UPDATE crm_update_proposals SET push_error = $2 WHERE id = ANY($1::uuid[])", [ids, (err as Error).message.slice(0, 500)]);
      failed += ids.length;
      errors.push((err as Error).message.slice(0, 300));
    }
  }
  await audit(db, ctx, { actorType: "sync", action: "crm.write_back", entityType: "tenant", entityId: ctx.tenantId, details: { provider: adapter.provider, pushed, failed } });
  return { pushed, failed, errors: [...new Set(errors)] };
}
