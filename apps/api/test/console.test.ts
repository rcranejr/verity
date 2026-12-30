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

describe("Selverity Console", () => {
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

describe("ontology in the Console", () => {
  it("a draft is checked, published as a new version, and the customer app runs on it", async () => {
    const h = await staff(owner);
    // no draft yet: built-in 1.0.0 is live
    const first = (await app.inject({ url: "/console/ontology", headers: h })).json();
    expect(first.live.version).toBe("1.0.0");
    expect((await app.inject({ method: "POST", url: "/console/ontology/draft", headers: h })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/console/ontology/draft", headers: h })).statusCode).toBe(409);
    const doc = first.live;
    // A broken edit is reported, not published
    const broken = structuredClone(doc);
    broken.gates.find((g: { key: string }) => g.key === "prove").requires = { kind: "verified_or_claimed", question: "criteria" };
    const r1 = (await app.inject({ method: "PUT", url: "/console/ontology/draft", headers: h, payload: { doc: broken } })).json();
    expect(r1.problems).toContain('Default journey: Gate "Prove": it must need something the buyer verified. A rep\'s claim alone can\'t clear it.');
    expect((await app.inject({ method: "POST", url: "/console/ontology/publish", headers: h })).statusCode).toBe(400);
    // A good edit: rename a gate, tighten the claimed range, weight sponsor higher
    const good = structuredClone(doc);
    good.gates.find((g: { key: string }) => g.key === "prove").label = "Prove value";
    good.truthWeights.bounds.claimed = [0, 0.2];
    good.truthWeights.defaults.claimed = 0.2;
    await admin.query("UPDATE tenant_settings SET score_weights = score_weights || '{\"claimed\":0.4}' WHERE tenant_id = $1", [s.tenantA]);
    const r2 = (await app.inject({ method: "PUT", url: "/console/ontology/draft", headers: h, payload: { doc: good, notes: "Tighter claims" } })).json();
    expect(r2.problems).toEqual([]);
    expect(r2.version).toBe("1.1.0");
    const nameA = (await admin.query("SELECT name FROM tenants WHERE id = $1", [s.tenantA])).rows[0].name;
    expect(r2.impact.find((i: { customer: string }) => i.customer === nameA).effects).toEqual(["claimed 0.4 would become 0.2"]);
    // Viewers and support can't publish
    expect((await app.inject({ method: "POST", url: "/console/ontology/publish", headers: await staff(viewer) })).statusCode).toBe(403);
    const pub = await app.inject({ method: "POST", url: "/console/ontology/publish", headers: h });
    expect(pub.json().version).toBe("1.1.0");
    await expect(admin.query("DELETE FROM ontology_versions WHERE version = '1.1.0'")).rejects.toThrow(/permanent/);
    // The customer app reads it
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [s.tenantA, s.users.admin]);
      expect((await c.query("SELECT tenant_ontology()->>'version' AS v")).rows[0].v).toBe("1.1.0");
      await expect(c.query("SELECT * FROM ontology_versions")).rejects.toThrow(/permission denied/);
      await c.query("ROLLBACK");
    } finally { c.release(); }
    // JSON-LD export
    const ld = await app.inject({ url: "/console/ontology/1.1.0/jsonld", headers: h });
    expect(ld.json()["owl:versionInfo"]).toBe("1.1.0");
    // OWL + SHACL export
    const ttl = await app.inject({ url: "/console/ontology/1.1.0/turtle", headers: h });
    expect(ttl.headers["content-type"]).toContain("text/turtle");
    expect(ttl.body).toContain('owl:versionInfo "1.1.0"');
    expect(ttl.body).toContain("sh:targetClass v:Deal");
    expect((await app.inject({ url: "/console/ontology/9.9.9/turtle", headers: h })).statusCode).toBe(404);
  });

  it("a customer can be pinned to an older version, and a rollback publishes the old rules as a new version", async () => {
    const h = await staff(owner);
    expect((await app.inject({ method: "PATCH", url: `/console/tenants/${s.tenantB}`, headers: h, payload: { ontologyVersion: "9.9.9" } })).statusCode).toBe(400);
    const rb = await app.inject({ method: "POST", url: "/console/ontology/rollback", headers: h, payload: { version: "1.0.0" } });
    expect(rb.json().version).toBe("1.2.0");
    expect((await app.inject({ method: "PATCH", url: `/console/tenants/${s.tenantB}`, headers: h, payload: { ontologyVersion: "1.1.0" } })).statusCode).toBe(200);
    const o = (await app.inject({ url: "/console/ontology", headers: h })).json();
    expect(o.live.version).toBe("1.2.0");
    expect(o.versions.map((v: { version: string }) => v.version)).toEqual(["1.2.0", "1.1.0"]);
    expect(o.versions[1].pinned).toBe(1);
  });
});
