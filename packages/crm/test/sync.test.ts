import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { createPool, withContext } from "@verity/db";
import { CrmHttpError, pushApprovedUpdates, syncOwners, syncActivities, syncDeals, type CrmAdapter, type CrmDeal } from "../src/index.js";
import { ADMIN_URL, APP_URL } from "../../db/test/env.js";
import { seed, type Seed } from "../../db/test/seed.js";

let pool: pg.Pool;
let s: Seed;
let rep1Email: string;
beforeAll(async () => {
  s = await seed();
  pool = createPool(APP_URL);
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query("INSERT INTO crm_connections (tenant_id, provider, secret_ref) VALUES ($1, 'salesforce', 'vault://test')", [s.tenantA]);
  await admin.query(`UPDATE tenant_settings SET crm_field_mapping = '{"stages":{"Proposal/Price Quote":"proposal"}}' WHERE tenant_id = $1`, [s.tenantA]);
  rep1Email = (await admin.query("SELECT email FROM users WHERE id = $1", [s.users.rep1])).rows[0].email;
  await admin.end();
});
afterAll(async () => pool.end());

const fakeAdapter = (pages: CrmDeal[][], failFirst = 0): CrmAdapter => {
  let failures = failFirst;
  return {
    provider: "salesforce",
    async listChangedDeals(_since, cursor) {
      if (failures-- > 0) throw new CrmHttpError(429, "rate limited");
      const i = cursor ? Number(cursor) : 0;
      return { deals: pages[i]!, nextCursor: i + 1 < pages.length ? String(i + 1) : null };
    },
    async listChangedActivities() { return { activities: [], nextCursor: null }; },
    async getPriceBook() { return []; },
    async listOwners() { return []; },
    async listStages() { return []; },
    async updateDealAmount() {},
    async updateDealFields() {},
  };
};

const deal = (crmId: string, ownerEmail: string, amount: number): CrmDeal => ({
  crmId, name: `CRM ${crmId}`, ownerEmail, amount, stage: "proposal", closeDate: "2027-03-27",
  isClosed: false, isWon: false, accountCrmId: "acc-1", accountName: "Ridgeline Logistics",
});

describe("CRM sync", () => {
  it("pages through results, retries rate limits, and assigns deals to owners by email", async () => {
    const ctx = { tenantId: s.tenantA, userId: s.users.vp }; // tenant system user in production
    const adapter = fakeAdapter([[deal("006A", rep1Email, 184000)], [deal("006B", "nobody@example.com", 5000)]], 2);
    const r = await withContext(pool, ctx, (db) => syncDeals(db, ctx, adapter, async () => {}));
    expect(r).toEqual({ upserted: 1, skippedUnknownOwner: 1 });

    const rep1Sees = await withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, async (db) =>
      (await db.query("SELECT amount FROM deals WHERE crm_id = '006A'")).rows,
    );
    expect(Number(rep1Sees[0].amount)).toBe(184000);
  });

  it("updates existing deals instead of duplicating them", async () => {
    const ctx = { tenantId: s.tenantA, userId: s.users.vp };
    await withContext(pool, ctx, (db) => syncDeals(db, ctx, fakeAdapter([[deal("006A", rep1Email, 190000)]]), async () => {}));
    const rows = await withContext(pool, ctx, async (db) => (await db.query("SELECT amount FROM deals WHERE crm_id = '006A'")).rows);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].amount)).toBe(190000);
  });

  it("keeps the company a rep gave a deal when the CRM has none for it", async () => {
    const ctx = { tenantId: s.tenantA, userId: s.users.vp };
    await withContext(pool, ctx, (db) => syncDeals(db, ctx, fakeAdapter([[{ ...deal("006A", rep1Email, 190000), accountCrmId: null, accountName: null }]]), async () => {}));
    const name = await withContext(pool, ctx, async (db) => (await db.query("SELECT a.name FROM deals d JOIN accounts a ON a.id = d.account_id WHERE d.crm_id = '006A'")).rows[0]?.name);
    expect(name).toBe("Ridgeline Logistics");
  });

  it("syncs activities, links them to the synced deal, and keeps them private to the owner's line", async () => {
    const ctx = { tenantId: s.tenantA, userId: s.users.vp };
    const adapter: CrmAdapter = {
      ...fakeAdapter([[]]),
      async listChangedActivities(_since, cursor) {
        return cursor ? { activities: [
          { crmId: "00U1", kind: "meeting", ownerEmail: rep1Email, dealCrmId: null, occurredAt: "2027-01-05T15:00:00Z", subject: "Kickoff" },
        ], nextCursor: null } : { activities: [
          { crmId: "00T1", kind: "call", ownerEmail: rep1Email, dealCrmId: "006A", occurredAt: "2027-01-04T15:00:00Z", subject: "Pricing call" },
          { crmId: "00T2", kind: "email", ownerEmail: "nobody@example.com", dealCrmId: "006A", occurredAt: "2027-01-04T16:00:00Z", subject: null },
        ], nextCursor: "Event|" };
      },
    };
    const r = await withContext(pool, ctx, (db) => syncActivities(db, ctx, adapter, async () => {}));
    expect(r).toEqual({ upserted: 2, skippedUnknownOwner: 1 });
    const mine = await withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, async (db) =>
      (await db.query("SELECT a.kind, d.crm_id FROM activities a LEFT JOIN deals d ON d.id = a.deal_id ORDER BY a.occurred_at")).rows);
    expect(mine).toEqual([{ kind: "call", crm_id: "006A" }, { kind: "meeting", crm_id: null }]);
    const rep2Sees = await withContext(pool, { tenantId: s.tenantA, userId: s.users.rep2 }, async (db) => (await db.query("SELECT 1 FROM activities")).rowCount);
    expect(rep2Sees).toBe(0);
  });

  it("writes approved updates back to the CRM with the CRM's own stage names, and records failures", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const system = (await admin.query("INSERT INTO users (tenant_id, email, name, role, is_system) VALUES ($1, $2, 'Selverity sync', 'admin', true) RETURNING id",
      [s.tenantA, `sync-${s.tenantA}@verity.internal`])).rows[0].id;
    const ctx = { tenantId: s.tenantA, userId: system };
    const dealId = (await admin.query("SELECT id FROM deals WHERE crm_id = '006A' AND tenant_id = $1", [s.tenantA])).rows[0].id;
    for (const [field, value] of [["stage", "proposal"], ["close_date", "2027-04-01"]]) {
      await admin.query(`INSERT INTO crm_update_proposals (tenant_id, deal_id, field, proposed_value, reason, source_ref, quote, status, decided_at)
        VALUES ($1,$2,$3,$4,'test','call:x@1:00','quote','approved',now())`, [s.tenantA, dealId, field, value]);
    }
    await admin.end();
    const sent: unknown[] = [];
    const ok = { ...fakeAdapter([[]]), async updateDealFields(crmId: string, f: unknown) { sent.push([crmId, f]); } };
    expect(await withContext(pool, ctx, (db) => pushApprovedUpdates(db, ctx, ok, async () => {}))).toEqual({ pushed: 2, failed: 0, errors: [] });
    expect(sent).toEqual([["006A", { stage: "Proposal/Price Quote", closeDate: "2027-04-01" }]]);
    expect(await withContext(pool, ctx, (db) => pushApprovedUpdates(db, ctx, ok, async () => {}))).toEqual({ pushed: 0, failed: 0, errors: [] });
    // A CRM error is recorded on the proposal and retried next run.
    const admin2 = new pg.Client({ connectionString: ADMIN_URL });
    await admin2.connect();
    await admin2.query(`INSERT INTO crm_update_proposals (tenant_id, deal_id, field, proposed_value, reason, source_ref, quote, status, decided_at)
      VALUES ($1,$2,'next_step','Send pricing','test','call:x@1:00','quote','approved',now())`, [s.tenantA, dealId]);
    await admin2.end();
    const down = { ...fakeAdapter([[]]), async updateDealFields() { throw new CrmHttpError(400, "Salesforce 400"); } };
    expect(await withContext(pool, ctx, (db) => pushApprovedUpdates(db, ctx, down, async () => {}))).toEqual({ pushed: 0, failed: 1, errors: ["Salesforce 400"] });
    expect((await withContext(pool, ctx, (db) => db.query("SELECT push_error FROM crm_update_proposals WHERE field = 'next_step'"))).rows[0].push_error).toBe("Salesforce 400");
  });

  it("re-reads a window before the last sync, so records the CRM's search indexed late aren't missed", async () => {
    const ctx = { tenantId: s.tenantA, userId: s.users.vp };
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query("UPDATE crm_connections SET last_synced_at = '2027-01-06T15:00:00Z' WHERE tenant_id = $1 AND provider = 'salesforce'", [s.tenantA]);
    await admin.end();
    let asked: Date | null = null;
    const adapter: CrmAdapter = { ...fakeAdapter([[]]), async listChangedDeals(since) { asked = since; return { deals: [], nextCursor: null }; } };
    await withContext(pool, ctx, (db) => syncDeals(db, ctx, adapter, async () => {}));
    expect(asked!.toISOString()).toBe("2027-01-06T14:30:00.000Z");
  });

  it("gives a user created from an email their real name from the CRM, so transcripts match them", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const sys = (await admin.query("SELECT id FROM users WHERE tenant_id = $1 AND is_system", [s.tenantA])).rows[0].id;
    await admin.query("INSERT INTO users (tenant_id, email, name, role) VALUES ($1, 'rcranejr@example.com', 'rcranejr', 'admin')", [s.tenantA]);
    await admin.end();
    const ctx = { tenantId: s.tenantA, userId: sys };
    const adapter: CrmAdapter = { ...fakeAdapter([[]]), async listOwners() { return [{ crmOwnerId: "9", email: "RCraneJr@example.com", name: "Rick Crane", active: true }]; } };
    await withContext(pool, ctx, (db) => syncOwners(db, ctx, adapter));
    const name = await withContext(pool, ctx, async (db) => (await db.query("SELECT name FROM users WHERE email = 'rcranejr@example.com'")).rows[0].name);
    expect(name).toBe("Rick Crane");
  });
});
