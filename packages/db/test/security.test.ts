import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { audit, createPool, withContext } from "../src/index.js";
import { APP_URL } from "./env.js";
import { seed, type Seed } from "./seed.js";

let pool: pg.Pool;
let s: Seed;

beforeAll(async () => {
  s = await seed();
  pool = createPool(APP_URL);
});
afterAll(async () => pool.end());

const dealNames = (tenantId: string, userId: string) =>
  withContext(pool, { tenantId, userId }, async (db) =>
    (await db.query<{ name: string }>("SELECT name FROM deals ORDER BY name")).rows.map((r) => r.name),
  );

describe("customer data separation", () => {
  it("a user never sees another customer's deals", async () => {
    const names = await dealNames(s.tenantA, s.users.vp);
    expect(names).not.toContain("Other customer deal");
    expect(await dealNames(s.tenantB, s.users.otherRep)).toEqual(["Other customer deal"]);
  });

  it("claiming another customer's tenant with your user ID shows nothing", async () => {
    expect(await dealNames(s.tenantB, s.users.vp)).toEqual([]);
  });

  it("no context means no data, not all data", async () => {
    const client = await pool.connect();
    try {
      const { rows } = await client.query("SELECT * FROM deals");
      expect(rows).toEqual([]);
    } finally {
      client.release();
    }
  });

  it("cannot write a row into another customer", async () => {
    await expect(
      withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, (db) =>
        db.query("INSERT INTO deals (tenant_id, owner_id, name, stage) VALUES ($1,$2,'x','proposal')", [
          s.tenantB, s.users.otherRep,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("visibility follows the reporting hierarchy", () => {
  it("a rep sees only their own deals", async () => {
    expect(await dealNames(s.tenantA, s.users.rep1)).toEqual(["Rep1 deal"]);
  });
  it("a manager sees their team's deals only", async () => {
    expect(await dealNames(s.tenantA, s.users.mgr1)).toEqual(["Rep1 deal", "Rep2 deal"]);
    expect(await dealNames(s.tenantA, s.users.mgr2)).toEqual(["Rep3 deal"]);
  });
  it("a VP sees the whole company", async () => {
    expect(await dealNames(s.tenantA, s.users.vp)).toEqual(["Rep1 deal", "Rep2 deal", "Rep3 deal"]);
  });
  it("evidence follows deal visibility", async () => {
    const ctxRep1 = { tenantId: s.tenantA, userId: s.users.rep1 };
    await withContext(pool, ctxRep1, (db) =>
      db.query(
        `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, summary, occurred_at, created_by)
         VALUES ($1,$2,'why_change','verified','call','call-1@12:41','Pain stated', now(), 'ai')`,
        [s.tenantA, s.deals.rep1],
      ),
    );
    const seen = (userId: string) =>
      withContext(pool, { tenantId: s.tenantA, userId }, async (db) => (await db.query("SELECT id FROM evidence")).rowCount);
    expect(await seen(s.users.rep1)).toBe(1);
    expect(await seen(s.users.rep2)).toBe(0);
    expect(await seen(s.users.mgr1)).toBe(1);
  });
});

describe("audit trail", () => {
  it("records entries and refuses edits and deletes", async () => {
    const ctx = { tenantId: s.tenantA, userId: s.users.mgr1 };
    await withContext(pool, ctx, (db) => audit(db, ctx, { actorType: "user", action: "deal.view", entityType: "deal", entityId: s.deals.rep1 }));
    await expect(withContext(pool, ctx, (db) => db.query("UPDATE audit_log SET action = 'x'"))).rejects.toThrow(/permission denied/);
    await expect(withContext(pool, ctx, (db) => db.query("DELETE FROM audit_log"))).rejects.toThrow(/permission denied/);
  });
  it("reps cannot read the audit trail; managers can", async () => {
    const count = (userId: string) =>
      withContext(pool, { tenantId: s.tenantA, userId }, async (db) => (await db.query("SELECT id FROM audit_log")).rowCount);
    expect(await count(s.users.rep1)).toBe(0);
    expect(await count(s.users.mgr1)).toBeGreaterThan(0);
    expect(await count(s.users.vp)).toBeGreaterThan(0);
  });
  it("a manager can't read another team's activity", async () => {
    const count = (userId: string) =>
      withContext(pool, { tenantId: s.tenantA, userId }, async (db) => (await db.query("SELECT id FROM audit_log")).rowCount);
    expect(await count(s.users.mgr2)).toBe(0);
  });
});

describe("forecast snapshots", () => {
  const submit = (userId: string, worst: number, commit: number, best: number) =>
    withContext(pool, { tenantId: s.tenantA, userId }, (db) =>
      db.query(
        `INSERT INTO forecast_submissions (tenant_id, user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week,
           worst_case, commit_amount, best_case, crm_numbers, evidence_numbers, deal_snapshot)
         VALUES ($1,$2,'self',2027,1,1,$3,$4,$5,'{}','{}','[]') RETURNING id`,
        [s.tenantA, userId, worst, commit, best],
      ),
    );

  it("rejects worst > commit or commit > best", async () => {
    await expect(submit(s.users.rep2, 500, 400, 600)).rejects.toThrow(/check constraint/);
  });
  it("is locked once submitted", async () => {
    await submit(s.users.rep1, 400, 500, 600);
    await expect(submit(s.users.rep1, 400, 500, 600)).rejects.toThrow(/duplicate key/);
    await expect(
      withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, (db) =>
        db.query("UPDATE forecast_submissions SET commit_amount = 1"),
      ),
    ).rejects.toThrow(/permission denied/);
  });
  it("cannot be submitted on someone else's behalf", async () => {
    await expect(
      withContext(pool, { tenantId: s.tenantA, userId: s.users.mgr1 }, (db) =>
        db.query(
          `INSERT INTO forecast_submissions (tenant_id, user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week,
             worst_case, commit_amount, best_case, crm_numbers, evidence_numbers, deal_snapshot)
           VALUES ($1,$2,'self',2027,1,4,1,2,3,'{}','{}','[]')`,
          [s.tenantA, s.users.rep2],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});
