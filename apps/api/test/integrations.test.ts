import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { SignJWT } from "jose";
import { createPool } from "@verity/db";
import { encryptTokens, type CrmAdapter, type CrmDeal, type TestPlan } from "@verity/crm";
import { buildApp } from "../src/app.js";
import { createAuthenticator } from "../src/auth.js";
import { ADMIN_URL, APP_URL } from "../../../packages/db/test/env.js";
import { seed, type Seed } from "../../../packages/db/test/seed.js";

const SECRET = "test-secret-at-least-32-characters-long";
const tokenKey = Buffer.alloc(32, 3).toString("base64");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let s: Seed;
let pool: pg.Pool;
let app: ReturnType<typeof buildApp>;
let rep1Email = "";
const written: { plan: TestPlan; ownerId: string }[] = [];
const order: string[] = [];
const as = async (user: keyof Seed["users"]) => ({
  authorization: `Bearer ${await new SignJWT({ org_id: `org_${s.tenantA}` }).setProtectedHeader({ alg: "HS256" }).setSubject(`sso-${s.users[user]}`)
    .setAudience("verity-api").setExpirationTime("5m").sign(new TextEncoder().encode(SECRET))}`,
});

// A fake HubSpot: token endpoints, plus a CRM with one deal for rep1 and an owner who isn't a Selverity user yet.
const fakeFetch = (async (url: string) => url.endsWith("/introspect") ? json({ hub_id: 4242, hub_domain: "rick-test.hubspot.com" })
  : json({ access_token: "at-1", refresh_token: "rt-1", expires_in: 1800, hub_id: 4242, scopes: ["oauth", "crm.objects.deals.read"] })) as typeof fetch;
const fakeCrm = (): CrmAdapter & { writeTestPlan: (plan: TestPlan, ownerId: string) => Promise<unknown> } => ({
  provider: "hubspot",
  async listChangedDeals() {
    order.push("read deals");
    const d: CrmDeal = { crmId: "hs-1", name: "HubSpot Test Deal", ownerEmail: rep1Email, amount: 75000, stage: "proposal", closeDate: "2027-03-20",
      isClosed: false, isWon: false, accountCrmId: "company:9", accountName: "Test Company" };
    return { deals: [d], nextCursor: null };
  },
  async listChangedActivities() { return { activities: [], nextCursor: null }; },
  async getPriceBook() { return []; },
  async updateDealAmount() {},
  async updateDealFields(crmId: string, f: unknown) { order.push(`write ${crmId} ${JSON.stringify(f)}`); },
  async listOwners() { return [{ crmOwnerId: "o1", email: rep1Email, name: "Rep One", active: true }, { crmOwnerId: "o2", email: "new.person@example.com", name: "New Person", active: true }]; },
  async writeTestPlan(plan: TestPlan, ownerId: string) { written.push({ plan, ownerId }); return { companies: plan.companies.length, contacts: 18, deals: 8 }; },
  async listStages() { return [{ id: "presentationscheduled", label: "Presentation scheduled", pipeline: null, probability: 0.6, isClosed: false, isWon: false },
    { id: "closedwon", label: "Closed won", pipeline: null, probability: 1, isClosed: true, isWon: true }]; },
});

beforeAll(async () => {
  s = await seed();
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query("UPDATE tenants SET sso_org_id = 'org_' || id::text WHERE id = $1", [s.tenantA]);
  await admin.query("UPDATE users SET sso_subject = 'sso-' || id::text WHERE tenant_id = $1", [s.tenantA]);
  await admin.query("INSERT INTO users (tenant_id, email, name, role, is_system) VALUES ($1, $2, 'Selverity system', 'admin', true)", [s.tenantA, `system+${s.tenantA}@verity.internal`]);
  rep1Email = (await admin.query("SELECT email FROM users WHERE id = $1", [s.users.rep1])).rows[0].email;
  await admin.end();
  pool = createPool(APP_URL);
  app = buildApp({
    pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool), now: () => new Date("2027-01-06T15:00:00Z"),
    crm: { publicUrl: "https://verity.example", testData: true, deps: { tokenKey, providers: { hubspot: { clientId: "cid", clientSecret: "secret" } }, fetch: fakeFetch, adapterFor: () => fakeCrm() } },
  });
});
afterAll(async () => { await app.close(); await pool.end(); });

const waitForRun = async () => {
  for (let i = 0; i < 40; i++) {
    const t = (await app.inject({ url: "/integrations", headers: await as("admin") })).json();
    const run = t.providers[0].runs[0];
    if (run && run.status !== "running") return t;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("sync didn't finish");
};

describe("connecting HubSpot", () => {
  let state = "";

  it("only admins can start a connection, and the link carries a one-time state", async () => {
    expect((await app.inject({ method: "POST", url: "/integrations/hubspot/connect", headers: await as("mgr1") })).statusCode).toBe(403);
    expect((await app.inject({ url: "/integrations", headers: await as("rep1") })).statusCode).toBe(403);
    const r = (await app.inject({ method: "POST", url: "/integrations/hubspot/connect", headers: await as("admin") })).json();
    const u = new URL(r.authorizeUrl);
    expect(u.searchParams.get("redirect_uri")).toBe("https://verity.example/api/integrations/hubspot/callback");
    state = u.searchParams.get("state")!;
    expect(state.length).toBeGreaterThan(20);
    expect((await app.inject({ method: "POST", url: "/integrations/salesforce/connect", headers: await as("admin") })).statusCode).toBe(409);
  });

  it("the redirect back stores encrypted tokens, maps stages, runs the first sync, and can't be replayed", async () => {
    const r = await app.inject({ url: `/integrations/hubspot/callback?code=abc&state=${state}` });
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe("https://verity.example/admin/integrations?connected=hubspot");
    const replay = await app.inject({ url: `/integrations/hubspot/callback?code=abc&state=${state}` });
    expect(replay.headers.location).toContain("error=");

    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const c = (await admin.query("SELECT encrypted_tokens, external_account_id, external_account_name, status FROM crm_connections WHERE tenant_id = $1", [s.tenantA])).rows[0];
    expect(c.encrypted_tokens).not.toContain("at-1");
    expect(c.encrypted_tokens).not.toContain("rt-1");
    expect(c).toMatchObject({ external_account_id: "4242", external_account_name: "rick-test.hubspot.com", status: "connected" });
    const mapping = (await admin.query("SELECT crm_field_mapping FROM tenant_settings WHERE tenant_id = $1", [s.tenantA])).rows[0].crm_field_mapping.stages;
    expect(mapping).toEqual({ presentationscheduled: "proposal", closedwon: "closed_won" });
    await admin.end();

    const t = await waitForRun();
    expect(t.providers[0].connection.status).toBe("connected");
    expect(t.providers[0].runs[0]).toMatchObject({ status: "ok", trigger: "connect" });
    expect(t.providers[0].runs[0].summary).toMatchObject({ owners: 2, deals: 1 });
    const deals = (await app.inject({ url: "/deals", headers: await as("rep1") })).json();
    expect(deals.map((d: { name: string }) => d.name)).toContain("HubSpot Test Deal");
  });

  it("lists CRM owners, shows who's already a user, and imports the rest", async () => {
    const owners = (await app.inject({ url: "/integrations/hubspot/owners", headers: await as("admin") })).json();
    expect(owners.find((o: { crm_owner_id: string }) => o.crm_owner_id === "o1").user_id).toBe(s.users.rep1);
    expect(owners.find((o: { crm_owner_id: string }) => o.crm_owner_id === "o2").user_id).toBeNull();
    const r = await app.inject({ method: "POST", url: "/integrations/hubspot/owners/import", headers: await as("admin"),
      payload: { people: [{ crmOwnerId: "o2", role: "rep", managerId: s.users.mgr1 }] } });
    expect(r.json()).toEqual({ created: 1 });
  });

  it("lets admins correct the stage mapping, but only to real Selverity stages", async () => {
    const st = (await app.inject({ url: "/integrations/hubspot/stages", headers: await as("admin") })).json();
    expect(st.crmStages).toHaveLength(2);
    expect((await app.inject({ method: "PUT", url: "/integrations/hubspot/stages", headers: await as("admin"), payload: { mapping: { presentationscheduled: "made_up" } } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/integrations/hubspot/stages", headers: await as("admin"), payload: { mapping: { presentationscheduled: "negotiation" } } })).json()).toEqual({ ok: true });
  });

  it("an approved change is written to the CRM right away, before deals are read back", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const dealId = (await admin.query("SELECT id FROM deals WHERE crm_id = 'hs-1'")).rows[0].id;
    const proposal = (await admin.query(`INSERT INTO crm_update_proposals (tenant_id, deal_id, field, current_value, proposed_value, reason, source_ref, quote)
      VALUES ($1,$2,'close_date','2027-03-20','2027-01-30','Buyer said so','call:x@1:00','I would plan on January thirtieth') RETURNING id`, [s.tenantA, dealId])).rows[0].id;
    await admin.end();
    order.length = 0;
    expect((await app.inject({ method: "POST", url: "/crm-updates/approve", headers: await as("rep1"), payload: { ids: [proposal] } })).json()).toEqual({ approved: 1 });
    for (let i = 0; i < 40 && !order.includes("read deals"); i++) await new Promise((r) => setTimeout(r, 50));
    expect(order.slice(0, 2)).toEqual(['write hs-1 {"closeDate":"2027-01-30"}', "read deals"]);
    const t = (await app.inject({ url: "/integrations", headers: await as("admin") })).json();
    expect(t.providers[0].writeBack).toEqual({ waiting: 0, errors: [] });
  });

  it("syncs on demand, and disconnecting removes the tokens", async () => {
    expect((await app.inject({ method: "POST", url: "/integrations/hubspot/sync", headers: await as("admin") })).json().status).toBe("ok");
    expect((await app.inject({ method: "POST", url: "/integrations/hubspot/disconnect", headers: await as("admin") })).json()).toEqual({ ok: true });
    expect((await app.inject({ url: "/integrations", headers: await as("admin") })).json().providers[0].connection).toBeNull();
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    expect((await admin.query("SELECT encrypted_tokens FROM crm_connections WHERE tenant_id = $1", [s.tenantA])).rows[0].encrypted_tokens).toBeNull();
    await admin.end();
  });
});

describe("Fill my test CRM", () => {
  const sandboxAs = async (user: keyof Seed["users"]) => ({
    authorization: `Bearer ${await new SignJWT({ org_id: "sandbox" }).setProtectedHeader({ alg: "HS256" }).setSubject(`sso-${s.users[user]}`)
      .setAudience("verity-api").setExpirationTime("5m").sign(new TextEncoder().encode(SECRET))}`,
  });
  const reconnect = async (scopes: string[]) => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`UPDATE crm_connections SET status = 'connected', scopes = $2, encrypted_tokens = $3 WHERE tenant_id = $1`,
      [s.tenantA, scopes, encryptTokens({ accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3_600_000).toISOString() }, tokenKey)]);
    await admin.end();
  };

  it("is refused outside the sandbox company", async () => {
    await reconnect(["oauth", "crm.objects.companies.write", "crm.objects.contacts.write"]);
    expect((await app.inject({ method: "POST", url: "/integrations/hubspot/test-data", headers: await as("admin") })).statusCode).toBe(403);
    expect((await app.inject({ url: "/integrations", headers: await as("admin") })).json().testData).toBeNull();
  });

  it("in the sandbox, needs the extra HubSpot permissions, then fills the CRM as the admin's owner and syncs", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query("UPDATE tenants SET sso_org_id = 'sandbox' WHERE id = $1", [s.tenantA]);
    await admin.query("UPDATE users SET email = $2 WHERE id = $1", [s.users.admin, rep1Email.replace("rep1", "boss")]);
    await admin.query("UPDATE crm_owners SET email = $2 WHERE tenant_id = $1 AND crm_owner_id = 'o2'", [s.tenantA, rep1Email.replace("rep1", "boss")]);
    await admin.end();
    try {
      await reconnect(["oauth"]);
      expect((await app.inject({ url: "/integrations", headers: await sandboxAs("admin") })).json().testData).toMatchObject({ granted: false });
      expect((await app.inject({ method: "POST", url: "/integrations/hubspot/test-data", headers: await sandboxAs("admin") })).statusCode).toBe(409);
      expect((await app.inject({ method: "POST", url: "/integrations/hubspot/test-data", headers: await sandboxAs("rep1") })).statusCode).toBe(403);
      const connect = (await app.inject({ method: "POST", url: "/integrations/hubspot/connect", headers: await sandboxAs("admin") })).json();
      expect(new URL(connect.authorizeUrl).searchParams.get("scope")).toContain("crm.objects.companies.write");

      await reconnect(["oauth", "crm.objects.companies.write", "crm.objects.contacts.write"]);
      const r = (await app.inject({ method: "POST", url: "/integrations/hubspot/test-data", headers: await sandboxAs("admin") })).json();
      expect(r.created).toEqual({ companies: 6, contacts: 18, deals: 8 });
      expect(r.sync.status).toBe("ok");
      expect(written[0]!.ownerId).toBe("o2");
      expect((await app.inject({ url: "/integrations", headers: await sandboxAs("admin") })).json().testData.lastFill).not.toBeNull();
    } finally {
      const back = new pg.Client({ connectionString: ADMIN_URL });
      await back.connect();
      await back.query("UPDATE tenants SET sso_org_id = 'org_' || id::text WHERE id = $1", [s.tenantA]);
      await back.end();
    }
  });
});
