import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { SignJWT } from "jose";
import { createPool } from "@verity/db";
import { buildApp } from "../src/app.js";
import { createAuthenticator } from "../src/auth.js";
import { ADMIN_URL, APP_URL } from "../../../packages/db/test/env.js";
import { seed, type Seed } from "../../../packages/db/test/seed.js";

const SECRET = "test-secret-at-least-32-characters-long";
let pool: pg.Pool;
let s: Seed;
let app: ReturnType<typeof buildApp>;
let orgA: string;

const token = (sub: string, org = orgA) =>
  new SignJWT({ org_id: org }).setProtectedHeader({ alg: "HS256" }).setSubject(sub).setAudience("verity-api").setExpirationTime("5m")
    .sign(new TextEncoder().encode(SECRET));
const as = async (user: keyof Seed["users"]) => ({ authorization: `Bearer ${await token(`sso-${s.users[user]}`)}` });

beforeAll(async () => {
  s = await seed();
  orgA = `org_${s.tenantA}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query("UPDATE tenants SET sso_org_id = 'org_' || id::text WHERE id IN ($1, $2)", [s.tenantA, s.tenantB]);
  await admin.query("UPDATE users SET sso_subject = 'sso-' || id::text WHERE tenant_id IN ($1, $2)", [s.tenantA, s.tenantB]);
  await admin.query("UPDATE deals SET close_date = '2027-03-15' WHERE tenant_id = $1", [s.tenantA]);
  await admin.end();
  pool = createPool(APP_URL);
  app = buildApp({
    pool,
    authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool),
    now: () => new Date("2027-01-06T15:00:00Z"),
  });
});
afterAll(async () => { await app.close(); await pool.end(); });

describe("sign-in", () => {
  it("rejects requests without a valid token", async () => {
    expect((await app.inject({ url: "/deals" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/deals", headers: { authorization: "Bearer nonsense" } })).statusCode).toBe(401);
  });
  it("rejects a real user presenting another customer's organization", async () => {
    const t = await token(`sso-${s.users.rep1}`, `org_${s.tenantB}`);
    expect((await app.inject({ url: "/deals", headers: { authorization: `Bearer ${t}` } })).statusCode).toBe(401);
  });
  it("returns the signed-in user", async () => {
    const r = await app.inject({ url: "/me", headers: await as("mgr1") });
    expect(r.json()).toMatchObject({ id: s.users.mgr1, role: "manager" });
  });
});

describe("deals", () => {
  it("a rep sees only their own deals; others' deals are not found", async () => {
    const list = (await app.inject({ url: "/deals", headers: await as("rep1") })).json();
    expect(list.map((d: { name: string }) => d.name)).toEqual(["Rep1 deal"]);
    expect((await app.inject({ url: `/deals/${s.deals.rep2}`, headers: await as("rep1") })).statusCode).toBe(404);
  });
  it("a rep entry is saved as 'claimed' and counts at a quarter weight", async () => {
    const headers = await as("rep1");
    const r = await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/entries`, headers, payload: { questionKey: "champion", summary: "Dana is our champion" } });
    expect(r.statusCode).toBe(201);
    expect(r.json().status).toBe("claimed");
    const room = (await app.inject({ url: `/deals/${s.deals.rep1}`, headers })).json();
    expect(room.truth.questions.find((q: { key: string }) => q.key === "champion").status).toBe("claimed");
    expect(room.truth.score).toBe(3); // 0.25 / 8 questions
  });
});

describe("forecast submission", () => {
  it("opens the week 1 checkpoint and computes CRM and evidence numbers", async () => {
    const f = (await app.inject({ url: "/forecast/current", headers: await as("rep2") })).json();
    expect(f.checkpoint).toBe(1);
    expect(f.crm).toEqual({ worst: 0, commit: 50000, best: 100000 });
    expect(f.evidence.commit).toBe(0);
  });
  it("blocks out-of-order numbers and unexplained gaps, then locks after submitting", async () => {
    const headers = await as("rep2");
    const post = (payload: object) => app.inject({ method: "POST", url: "/forecast/submissions", headers, payload });
    expect((await post({ worst: 90000, commit: 80000, best: 100000 })).statusCode).toBe(422);
    expect((await post({ worst: 50000, commit: 80000, best: 100000 })).statusCode).toBe(422);
    expect((await post({ worst: 50000, commit: 80000, best: 100000, note: "CFO confirmed verbally" })).statusCode).toBe(201);
    expect((await post({ worst: 10000, commit: 20000, best: 30000 })).statusCode).toBe(409);
  });
});

describe("audit trail", () => {
  it("is hidden from reps and visible to managers", async () => {
    expect((await app.inject({ url: "/audit", headers: await as("rep1") })).json()).toEqual([]);
    const log = (await app.inject({ url: "/audit", headers: await as("mgr1") })).json();
    expect(log.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(["forecast.submit", "evidence.rep_entry", "deal.view"]));
  });
});
