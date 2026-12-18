import { audit, type Db, type RequestContext } from "@verity/db";
import { withRetry } from "./retry.js";
import type { CrmAdapter, FieldMapping } from "./types.js";

export interface SyncResult {
  upserted: number;
  skippedUnknownOwner: number;
}

/**
 * Pulls changed deals from one CRM into Verity. Runs as the tenant's system user (an admin)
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
  let skippedUnknownOwner = 0;
  do {
    const page = await withRetry(() => adapter.listChangedDeals(conn.last_synced_at, cursor, mapping), 5, 500, sleep);
    for (const d of page.deals) {
      const ownerId = owners.get(d.ownerEmail.toLowerCase());
      if (!ownerId) { skippedUnknownOwner++; continue; }
      let accountId: string | null = null;
      if (d.accountCrmId) {
        accountId = (await db.query<{ id: string }>(
          `INSERT INTO accounts (tenant_id, crm_id, name, owner_id) VALUES ($1,$2,$3,$4)
           ON CONFLICT (tenant_id, crm_id) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
          [ctx.tenantId, d.accountCrmId, d.accountName ?? "Unknown account", ownerId],
        )).rows[0]!.id;
      }
      await db.query(
        `INSERT INTO deals (tenant_id, crm_id, name, owner_id, amount, stage, close_date, is_closed, is_won, account_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (tenant_id, crm_id) DO UPDATE SET name = EXCLUDED.name, owner_id = EXCLUDED.owner_id,
           amount = EXCLUDED.amount, stage = EXCLUDED.stage, close_date = EXCLUDED.close_date,
           is_closed = EXCLUDED.is_closed, is_won = EXCLUDED.is_won, account_id = EXCLUDED.account_id, updated_at = now()`,
        [ctx.tenantId, d.crmId, d.name, ownerId, d.amount, d.stage, d.closeDate, d.isClosed, d.isWon, accountId],
      );
      upserted++;
    }
    cursor = page.nextCursor;
  } while (cursor);

  await db.query("UPDATE crm_connections SET last_synced_at = $1 WHERE id = $2", [startedAt, conn.id]);
  await audit(db, ctx, { actorType: "sync", action: "crm.sync", entityType: "crm_connection", entityId: conn.id, details: { provider: adapter.provider, upserted, skippedUnknownOwner } });
  return { upserted, skippedUnknownOwner };
}

/**
 * Pulls changed calls, emails, meetings and tasks. Activities are matched to their owner by email
 * and to a deal by the deal's CRM id; activities for deals Verity hasn't synced yet keep no deal link.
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
    const page = await withRetry(() => adapter.listChangedActivities(conn.activities_synced_at, cursor), 5, 500, sleep);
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
