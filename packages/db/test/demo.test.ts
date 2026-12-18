import { describe, expect, it } from "vitest";
import pg from "pg";
import { seedDemo } from "../src/index.js";
import { ADMIN_URL } from "./env.js";

describe("demo company", () => {
  it("builds once, and a rebuild detaches the old one instead of deleting permanent records", async () => {
    const first = await seedDemo(ADMIN_URL, new Date("2026-12-18T15:00:00Z"));
    expect((await seedDemo(ADMIN_URL)).created).toBe(false);
    const again = await seedDemo(ADMIN_URL, new Date("2026-12-21T15:00:00Z"), { reset: true });
    expect(again.created).toBe(true);
    expect(again.tenantId).not.toBe(first.tenantId);
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    const old = (await db.query("SELECT sso_org_id, name FROM tenants WHERE id = $1", [first.tenantId])).rows[0];
    expect(old.sso_org_id).toMatch(/^demo-archived-/);
    expect((await db.query("SELECT count(*)::int AS n FROM forecast_submissions WHERE tenant_id = $1", [first.tenantId])).rows[0].n).toBeGreaterThan(0);
    await db.end();
  });
});
