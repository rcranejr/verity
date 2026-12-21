import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { SignJWT } from "jose";
import { createPool } from "@verity/db";
import { buildApp } from "../src/app.js";
import { createAuthenticator } from "../src/auth.js";
import { ensureConsoleOwner } from "../src/console.js";
import { ADMIN_URL, APP_URL } from "../../../packages/db/test/env.js";
import { seed, type Seed } from "../../../packages/db/test/seed.js";

const SECRET = "test-secret-at-least-32-characters-long";
const CONSOLE_SECRET = "console-secret-at-least-32-characters";
const CODE = "staff-code";
let pool: pg.Pool;
let admin: pg.Pool;
let s: Seed;
let app: ReturnType<typeof buildApp>;
const suffix = Math.random().toString(36).slice(2, 8);
const owner = `owner-${suffix}@verity.test`;
const viewer = `viewer-${suffix}@verity.test`;

const customer = async () => {
  const t = await new SignJWT({ org_id: `org_${s.tenantA}` }).setProtectedHeader({ alg: "HS256" }).setSubject(`sso-${s.users.admin}`)
    .setAudience("verity-api").setExpirationTime("5m").sign(new TextEncoder().encode(SECRET));
  return { authorization: `Bearer ${t}` };
};
const staff = async (email: string) => {
  const r = await app.inject({ method: "POST", url: "/console/sign-in", payload: { email, code: CODE } });
  expect(r.statusCode).toBe(200);
  return { authorization: `Bearer ${r.json().token}` };
};

beforeAll(async () => {
  s = await seed();
  admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
  await admin.query("UPDATE tenants SET sso_org_id = 'org_' || id::text WHERE id IN ($1, $2)", [s.tenantA, s.tenantB]);
  await admin.query("UPDATE users SET sso_subject = 'sso-' || id::text WHERE tenant_id IN ($1, $2)", [s.tenantA, s.tenantB]);
  await ensureConsoleOwner(admin, owner);
  await admin.query("INSERT INTO staff (email, name, role) VALUES ($1, 'Vee', 'viewer')", [viewer]);
  pool = createPool(APP_URL);
  app = buildApp({
    pool,
    authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool),
    console: { pool: admin, secret: CONSOLE_SECRET, accessCode: CODE },
  });
});
afterAll(async () => { await app.close(); await pool.end(); await admin.end(); });

describe("Verity Console", () => {
  it("only staff with the code get in, and customer tokens don't work", async () => {
    expect((await app.inject({ method: "POST", url: "/console/sign-in", payload: { email: owner, code: "wrong" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/console/sign-in", payload: { email: "nobody@verity.test", code: CODE } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/console/tenants" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/console/tenants", headers: await customer() })).statusCode).toBe(401);
    const me = (await app.inject({ url: "/console/me", headers: await staff(owner) })).json();
    expect(me.role).toBe("owner");
  });

  it("a staff token doesn't open the customer app", async () => {
    expect((await app.inject({ url: "/me", headers: await staff(owner) })).statusCode).toBe(401);
  });

  it("the customer app can't read staff tables", async () => {
    const c = await pool.connect();
    try { await expect(c.query("SELECT * FROM staff")).rejects.toThrow(/permission denied/); } finally { c.release(); }
  });

  it("lists every customer across tenants", async () => {
    const list = (await app.inject({ url: "/console/tenants", headers: await staff(owner) })).json();
    const a = list.find((t: { id: string }) => t.id === s.tenantA);
    expect(a).toMatchObject({ plan: "enterprise", status: "active" });
    expect(a.users).toBeGreaterThan(0);
    expect(list.some((t: { id: string }) => t.id === s.tenantB)).toBe(true);
  });

  it("changing the plan and switching a feature changes what the customer gets, and is logged", async () => {
    const h = await staff(owner);
    expect((await app.inject({ method: "PATCH", url: `/console/tenants/${s.tenantA}`, headers: h, payload: { plan: "starter" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "PUT", url: `/console/tenants/${s.tenantA}/features/proposals`, headers: h, payload: { enabled: true } })).statusCode).toBe(200);
    const me = (await app.inject({ url: "/me", headers: await customer() })).json();
    expect(me.features).toEqual(["deal_truth", "forecast", "crm_sync", "proposals"]);
    const other = (await app.inject({ url: `/console/tenants/${s.tenantB}`, headers: h })).json();
    expect(other.features).toContain("csm_workbench"); // other customers untouched
    const detail = (await app.inject({ url: `/console/tenants/${s.tenantA}`, headers: h })).json();
    expect(detail.overrides).toEqual({ proposals: true });
    expect(detail.activity.map((a: { action: string }) => a.action)).toEqual(["feature_switched", "customer_updated"]);
    await expect(admin.query("DELETE FROM staff_audit")).rejects.toThrow(/permanent/);
    // Back to the plan default
    await app.inject({ method: "PUT", url: `/console/tenants/${s.tenantA}/features/proposals`, headers: h, payload: { enabled: null } });
    expect((await app.inject({ url: "/me", headers: await customer() })).json().features).not.toContain("proposals");
  });

  it("rejects bad input, and viewers can't change anything", async () => {
    const h = await staff(owner);
    expect((await app.inject({ method: "PATCH", url: `/console/tenants/${s.tenantA}`, headers: h, payload: { plan: "platinum" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: `/console/tenants/${s.tenantA}/features/teleport`, headers: h, payload: { enabled: true } })).statusCode).toBe(400);
    expect((await app.inject({ url: "/console/tenants/not-a-uuid", headers: h })).statusCode).toBe(404);
    const v = await staff(viewer);
    expect((await app.inject({ url: `/console/tenants/${s.tenantA}`, headers: v })).statusCode).toBe(200);
    expect((await app.inject({ method: "PATCH", url: `/console/tenants/${s.tenantA}`, headers: v, payload: { status: "paused" } })).statusCode).toBe(403);
  });
});
