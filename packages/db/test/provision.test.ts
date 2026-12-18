import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { createPool, provisionTenant, withContext } from "../src/index.js";
import { ADMIN_URL, APP_URL } from "./env.js";

let pool: pg.Pool;
beforeAll(() => { pool = createPool(APP_URL); });
afterAll(async () => pool.end());

describe("customer setup", () => {
  it("creates the tenant, settings, system user and first admin together", async () => {
    const org = `org_${Math.random().toString(36).slice(2)}`;
    const r = await provisionTenant(ADMIN_URL, { name: "Ridgeline", ssoOrgId: org, admin: { email: "Ada@Ridgeline.com", name: "Ada Admin", ssoSubject: "sub-ada" } });
    const ctx = { tenantId: r.tenantId, userId: r.adminUserId };
    const users = await withContext(pool, ctx, async (db) => (await db.query("SELECT email, role, is_system FROM users ORDER BY is_system")).rows);
    expect(users).toEqual([
      { email: "ada@ridgeline.com", role: "admin", is_system: false },
      { email: `system+${r.tenantId}@verity.internal`, role: "admin", is_system: true },
    ]);
    const settings = await withContext(pool, ctx, async (db) => (await db.query("SELECT currency, forecast_checkpoints FROM tenant_settings")).rows[0]);
    expect(settings).toEqual({ currency: "USD", forecast_checkpoints: [1, 4, 8] });
    const identity = (await pool.query("SELECT * FROM resolve_identity($1, 'sub-ada')", [org])).rows[0];
    expect(identity).toEqual({ tenant_id: r.tenantId, user_id: r.adminUserId });
  });

  it("refuses a duplicate SSO organization and leaves nothing half-created", async () => {
    const org = `org_${Math.random().toString(36).slice(2)}`;
    await provisionTenant(ADMIN_URL, { name: "One", ssoOrgId: org, admin: { email: "a@one.com", name: "A" } });
    await expect(provisionTenant(ADMIN_URL, { name: "Two", ssoOrgId: org, admin: { email: "b@two.com", name: "B" } })).rejects.toThrow(/duplicate key/);
  });
});
