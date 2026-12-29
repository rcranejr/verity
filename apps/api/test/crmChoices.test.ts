import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { SignJWT } from "jose";
import { createPool } from "@verity/db";
import { encryptTokens, type CrmAdapter } from "@verity/crm";
import { buildApp } from "../src/app.js";
import { createAuthenticator } from "../src/auth.js";
import { ADMIN_URL, APP_URL } from "../../../packages/db/test/env.js";
import { seed, type Seed } from "../../../packages/db/test/seed.js";

const SECRET = "test-secret-at-least-32-characters-long", KEY = Buffer.alloc(32, 3).toString("base64");
let s: Seed, pool: pg.Pool, db: pg.Client, app: ReturnType<typeof buildApp>, acc: string, csm: string;
const sent: string[] = [];
const crm: CrmAdapter = {
  provider: "hubspot", async listChangedDeals() { return { deals: [], nextCursor: null }; }, async listChangedActivities() { return { activities: [], nextCursor: null }; }, async getPriceBook() { return []; },
  async listOwners() { return []; }, async listStages() { return [{ id: "a", label: "A", pipeline: null, probability: 0.1, isClosed: false, isWon: false }]; }, async updateDealAmount() {}, async updateDealFields() {},
  async ensureCompany() { return "company:1"; }, async createDeal(d) { sent.push(`deal ${d.name}`); return { crmId: "hs-9" }; }, async markCustomer(_i, c) { sent.push(`customer ${c.name}`); return null; }, async ensureContact(p) { sent.push(`person ${p.name}`); },
};
const req = async (who: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) => app.inject({ method, url, ...(payload ? { payload } : {}), headers: {
  authorization: `Bearer ${await new SignJWT({ org_id: `org_${s.tenantA}` }).setProtectedHeader({ alg: "HS256" }).setSubject(`sso-${(s.users as Record<string, string>)[who] ?? who}`).setAudience("verity-api").setExpirationTime("5m").sign(new TextEncoder().encode(SECRET))}` } });
const until = async (what: string) => { for (let i = 0; i < 60 && !sent.includes(what); i++) await new Promise((r) => setTimeout(r, 50)); return sent; };

beforeAll(async () => {
  s = await seed(); pool = createPool(APP_URL); db = new pg.Client({ connectionString: ADMIN_URL }); await db.connect();
  await db.query("UPDATE tenants SET sso_org_id = 'org_' || id::text WHERE id = $1", [s.tenantA]);
  await db.query("INSERT INTO users (tenant_id, email, name, role, is_system) VALUES ($1, $2, 'System', 'admin', true)", [s.tenantA, `system+${s.tenantA}@verity.internal`]);
  csm = (await db.query("INSERT INTO users (tenant_id, email, name, role) VALUES ($1, $2, 'Avery', 'csm') RETURNING id", [s.tenantA, `avery-${s.tenantA}@example.com`])).rows[0].id;
  await db.query("UPDATE users SET sso_subject = 'sso-' || id::text WHERE tenant_id = $1", [s.tenantA]);
  acc = (await db.query("INSERT INTO accounts (tenant_id, name, owner_id, website) VALUES ($1, 'Harbor', $2, 'harbor.com') RETURNING id", [s.tenantA, s.users.rep1])).rows[0].id;
  app = buildApp({ pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool), now: () => new Date("2027-03-10T15:00:00Z"),
    crm: { publicUrl: "https://verity.example", deps: { tokenKey: KEY, providers: { hubspot: { clientId: "c", clientSecret: "s" } }, adapterFor: () => crm } } });
});
afterAll(async () => { await app.close(); await db.end(); await pool.end(); });

const deal = { name: "Harbor, second site", amount: 60000, closeDate: "2027-05-01" };
describe("the admin's CRM choices", () => {
  it("are an admin's to make: deals start in the CRM until one says otherwise", async () => {
    expect((await req("rep1", "GET", "/crm-choices")).statusCode).toBe(403);
    expect((await req("rep1", "PUT", "/crm-choices", { dealStart: "both" })).statusCode).toBe(403);
    expect((await req("admin", "GET", "/crm-choices")).json()).toEqual({ dealStart: "crm", wonCustomer: true, wonPromises: true, wonToCrm: true, peopleToCrm: false, canEdit: true, crm: null });
    expect((await req("rep1", "GET", `/accounts/${acc}/company`)).json().canStart).toBe(false);
    expect((await req("rep1", "POST", `/accounts/${acc}/deals`, deal)).statusCode).toBe(403);
    expect((await req("admin", "PUT", "/crm-choices", { dealStart: "sometimes" })).statusCode).toBe(400);
    expect((await req("admin", "PUT", "/crm-choices", { dealStart: "both" })).json().dealStart).toBe("both");
    expect((await req("rep1", "GET", `/accounts/${acc}/company`)).json().canStart).toBe(true);
    expect((await req(csm, "GET", `/accounts/${acc}/company`)).statusCode).toBe(404);
  });

  it("without a CRM, a rep starts a deal, wins it, and the customer is there with the right people able to change it", async () => {
    expect((await req("rep3", "POST", `/accounts/${acc}/deals`, deal)).statusCode).toBe(404);          // not their company
    expect((await req("rep1", "POST", `/accounts/${acc}/deals`, { ...deal, closeDate: "2027-01-01" })).statusCode).toBe(400);
    const made = await req("rep1", "POST", `/accounts/${acc}/deals`, { ...deal, square: { unit: "Second site", productId: null, product: "Cranes" } });
    expect([made.statusCode, made.json()]).toEqual([201, { id: expect.any(String), toCrm: false }]);
    expect((await req("rep1", "POST", `/accounts/${acc}/deals`, deal)).statusCode).toBe(409);
    const square = async () => (await req("rep1", "GET", `/accounts/${acc}/map`)).json().cells[0];
    expect(await square()).toMatchObject({ unit: "Second site", product: "Cranes", status: "in_pipeline", amount: 60000 });
    const id = made.json().id;
    expect((await req("rep1", "POST", "/promises", { dealId: id, text: "Train the night shift", due: "2027-03-20" })).statusCode).toBeLessThan(300);
    expect((await req("mgr1", "POST", `/deals/${id}/close`, { won: true })).statusCode).toBe(404);     // the owner closes it
    expect((await req("rep1", "POST", `/deals/${id}/close`, { won: true })).json()).toEqual({ accountId: acc, created: true, promises: 1 });
    expect(await square()).toMatchObject({ status: "owned", amount: 60000, deal: null });
    expect((await req("rep1", "POST", `/deals/${id}/close`, { won: false })).statusCode).toBe(404);
    const c = (await req("rep1", "GET", `/accounts/${acc}/company`)).json();
    expect(c.customer).toMatchObject({ arr: 60000, renewalDate: "2028-03-10", since: "2027-03-10", csm: "Avery", canEdit: false, csms: [], promises: [{ text: "Train the night shift", status: "open" }] });
    expect(c.deals[0]).toMatchObject({ isWon: true, stageLabel: "Won", inCrm: false });
    expect((await req("rep1", "PUT", `/customers/${acc}`, { arr: 1 })).statusCode).toBe(403);
    expect((await req(csm, "PUT", `/customers/${acc}`, { arr: 65000, renewalDate: "2028-04-01" })).json()).toEqual({ ok: true });
    expect((await req(csm, "PUT", `/customers/${acc}`, { csmId: null })).statusCode).toBe(403);        // a leader picks who looks after them
    expect((await req("vp", "PUT", `/customers/${acc}`, { csmId: s.users.rep1 })).statusCode).toBe(400);
    expect((await req("vp", "PUT", `/customers/${acc}`, { csmId: null })).json()).toEqual({ ok: true });
    expect((await req("vp", "GET", `/accounts/${acc}/company`)).json().customer).toMatchObject({ arr: 65000, renewalDate: "2028-04-01", csm: null, csms: [{ name: "Avery" }] });
    expect((await req(csm, "GET", `/accounts/${acc}/company`)).statusCode).toBe(404);
    // A lost deal makes nothing.
    expect((await req("rep3", "POST", `/deals/${s.deals.rep3}/close`, { won: false })).json()).toEqual({ accountId: null, created: false, promises: 0 });
  });

  it("with a CRM, new deals and people go there, and its deals are closed there", async () => {
    await db.query("INSERT INTO crm_connections (tenant_id, provider, encrypted_tokens, scopes) VALUES ($1, 'hubspot', $2, '{oauth}')", [s.tenantA, encryptTokens({ accessToken: "a", refreshToken: "r", expiresAt: null }, KEY)]);
    await db.query("INSERT INTO crm_owners (tenant_id, provider, crm_owner_id, email) SELECT $1, 'hubspot', 'o1', lower(email) FROM users WHERE id = $2", [s.tenantA, s.users.rep1]);
    const id = (await req("rep1", "POST", `/accounts/${acc}/deals`, { ...deal, name: "Third site" })).json();
    expect(id.toCrm).toBe(true);
    expect(await until("deal Third site")).toContain("deal Third site");
    for (let i = 0; i < 40 && !(await db.query("SELECT crm_id FROM deals WHERE id = $1", [id.id])).rows[0].crm_id; i++) await new Promise((r) => setTimeout(r, 50));
    const no = await req("rep1", "POST", `/deals/${id.id}/close`, { won: true });
    expect([no.statusCode, no.json().error]).toEqual([409, expect.stringContaining("Close this one in HubSpot")]);

    const after = { people: [{ name: "Helen Park", title: "Director of IT" }], promises: [{ text: "Send the plan", due: "2027-03-20" }] };
    expect((await req("rep1", "POST", `/deals/${id.id}/after`, after)).statusCode).toBeLessThan(300);
    expect((await db.query("SELECT 1 FROM crm_outbox WHERE tenant_id = $1 AND kind = 'person'", [s.tenantA])).rowCount).toBe(0);
    await req("admin", "PUT", "/crm-choices", { peopleToCrm: true });
    expect((await req("rep1", "POST", `/deals/${id.id}/after`, { ...after, people: [{ name: "Marcus Lee", title: null }] })).statusCode).toBeLessThan(300);
    expect(await until("person Marcus Lee")).toContain("person Marcus Lee");
    expect(sent).not.toContain("person Helen Park");

    // HubSpot has to be asked for the right to add records, and the page says so until it's given.
    expect((await req("admin", "GET", "/integrations")).json().providers[0].newRecords).toMatchObject({ reconnect: true });
    const scope = async () => new URL((await req("admin", "POST", "/integrations/hubspot/connect")).json().authorizeUrl).searchParams.get("scope");
    expect(await scope()).toContain("crm.objects.companies.write");
    await req("admin", "PUT", "/crm-choices", { peopleToCrm: false, dealStart: "crm", wonToCrm: false });
    expect(await scope()).not.toContain("companies.write");
  });

  it("work from the prompt box too", async () => {
    await req("admin", "PUT", "/crm-choices", { dealStart: "both" });
    const open = (await req("rep1", "POST", "/ask/open", { action: "deal_start", accountId: acc })).json();
    expect(JSON.stringify(open)).toContain("Harbor");
    const done = await req("rep1", "POST", "/ask/do", { action: "deal_start", targetIds: [acc], values: { name: "Fourth site", amount: 5000, closeDate: "2027-06-01" } });
    expect([done.statusCode, done.body.slice(0, 300)]).toEqual([200, expect.stringContaining("Started Fourth site at Harbor")]);
  });
});
