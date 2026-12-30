import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { createPool, withContext } from "@verity/db";
import { customerNote, encryptTokens, HubSpotAdapter, pushOutbox, queueForCrm, runSync, SalesforceAdapter, syncDeals, type CrmAdapter, type CrmDeal, type NewCrmDeal } from "../src/index.js";
import { ADMIN_URL, APP_URL } from "../../db/test/env.js";
import { seed, type Seed } from "../../db/test/seed.js";

const KEY = Buffer.alloc(32, 7).toString("base64"), at = new Date("2027-03-10T15:00:00Z");
let pool: pg.Pool, admin: pg.Client, s: Seed, sys: string, repEmail: string, csm: string;
const ctx = () => ({ tenantId: s.tenantA, userId: sys });
beforeAll(async () => {
  s = await seed(); pool = createPool(APP_URL); admin = new pg.Client({ connectionString: ADMIN_URL }); await admin.connect();
  sys = (await admin.query("INSERT INTO users (tenant_id, email, name, role, is_system) VALUES ($1, $2, 'Sync', 'admin', true) RETURNING id", [s.tenantA, `sync-${s.tenantA}@verity.internal`])).rows[0].id;
  csm = (await admin.query("INSERT INTO users (tenant_id, email, name, role) VALUES ($1, $2, 'Avery Brooks', 'csm') RETURNING id", [s.tenantA, `csm-${s.tenantA}@example.com`])).rows[0].id;
  repEmail = (await admin.query("SELECT email FROM users WHERE id = $1", [s.users.rep1])).rows[0].email;
  await admin.query("INSERT INTO crm_connections (tenant_id, provider, encrypted_tokens) VALUES ($1, 'hubspot', $2)", [s.tenantA, encryptTokens({ accessToken: "a", refreshToken: "r", expiresAt: null }, KEY)]);
  await admin.query("INSERT INTO crm_owners (tenant_id, provider, crm_owner_id, email, name) VALUES ($1, 'hubspot', 'o1', lower($2), 'Rep')", [s.tenantA, repEmail]);
});
afterAll(async () => { await admin.end(); await pool.end(); });

const did: unknown[] = [];
let refuse = "";
const crm = (deals: CrmDeal[] = []): CrmAdapter => ({
  provider: "hubspot",
  async listChangedDeals() { did.push("read"); return { deals, nextCursor: null }; },
  async listChangedActivities() { return { activities: [], nextCursor: null }; },
  async getPriceBook() { return []; }, async listOwners() { return [{ crmOwnerId: "o1", email: repEmail, name: "Rep", active: true }]; },
  async listStages() { return [{ id: "appt", label: "Appointment", pipeline: null, pipelineId: "default", probability: 0.2, isClosed: false, isWon: false }, { id: "won", label: "Won", pipeline: null, pipelineId: "default", probability: 1, isClosed: true, isWon: true }]; },
  async updateDealAmount() {}, async updateDealFields() {},
  async ensureCompany(c) { did.push(["company", c.name]); return `company:${c.name.length}`; },
  async createDeal(d: NewCrmDeal) { if (refuse) throw new Error(refuse); did.push(["deal", d]); return { crmId: "new-1" }; },
  async markCustomer(id, c) { did.push(["customer", id, c]); return null; },
  async ensureContact(p) { did.push(["person", p.name, p.companyCrmId]); },
});
const crmDeal = (won: boolean, crmId = "d1"): CrmDeal => ({ crmId, name: "Harbor Foods", ownerEmail: repEmail, amount: 90000, stage: won ? "closed_won" : "proposal", closeDate: "2026-03-01", isClosed: won, isWon: won, accountCrmId: `company:${crmId}`, accountName: `Harbor ${crmId}` });
const sync = (d: CrmDeal) => withContext(pool, ctx(), (db) => syncDeals(db, ctx(), crm([d]), async () => {}));

describe("a won deal", () => {
  it("creates the customer, with who looks after them, what's still owed and the buyer's own words", async () => {
    await sync(crmDeal(false));
    const deal = (await admin.query("SELECT id FROM deals WHERE crm_id = 'd1'")).rows[0].id;
    const say = (q: string, status: string, quote: string | null, day: string) => admin.query(
      "INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by) VALUES ($1,$2,$3,$4,'call',$5,'Priya Shah',$6,'sum',$7,'user')", [s.tenantA, deal, q, status, `call:${q}${day}`, quote, `2027-02-${day}T12:00:00Z`]);
    await say("why_change", "verified", "We lose two days a week to rework.", "01");
    await say("criteria", "verified", "It has to go live before harvest.", "02");
    await say("worth", "verified", "It saves us 300K.", "03"); await say("worth", "contradicted", "Finance took the 300K back.", "04");   // went backwards
    await say("decider", "verified", "I sign it.", "05");                                                                                 // not a reason to buy
    const promise = (text: string, owner: string | null, extra = "") => admin.query(`INSERT INTO promises (tenant_id, deal_id, owner_id, buyer_name, text, due, first_due, created_by${extra ? `, ${extra}` : ""}) VALUES ($1,$2,$3,$4,$5,'2027-03-20','2027-03-20',$6${extra ? (extra === "with_id" ? ",$6" : ",now()") : ""})`, [s.tenantA, deal, owner, owner ? null : "Priya", text, s.users.rep1]);
    await promise("Train the night shift", s.users.rep1); await promise("Send us the badge list", null); await promise("Already sent", s.users.rep1, "kept_at"); await promise("Tell my manager", s.users.rep1, "with_id");

    await sync(crmDeal(true));
    const c = (await admin.query("SELECT c.*, c.customer_since::text AS since, c.renewal_date::text AS renews FROM customer_profiles c WHERE from_deal = $1", [deal])).rows[0];
    expect(c).toMatchObject({ arr: "90000.00", since: "2026-03-01", renews: "2027-03-01", csm_id: csm, sponsor_status: "none" });
    expect(c.bought_because.map((b: { quote: string }) => b.quote).sort()).toEqual(["It has to go live before harvest.", "We lose two days a week to rework."]);
    expect((await admin.query("SELECT promise, status FROM customer_promises WHERE account_id = $1 ORDER BY position", [c.account_id])).rows)
      .toEqual([{ promise: "It has to go live before harvest.", status: "open" }, { promise: "Train the night shift", status: "open" }]);
    // The person who looks after them can open them, and the deal's owner hears about it.
    expect((await withContext(pool, { tenantId: s.tenantA, userId: csm }, (db) => db.query("SELECT 1 FROM customer_profiles WHERE account_id = $1", [c.account_id]))).rowCount).toBe(1);
    expect((await admin.query("SELECT user_id, title FROM moments WHERE deal_id = $1 AND kind = 'customer'", [deal])).rows).toEqual([{ user_id: s.users.rep1, title: "Harbor Foods is a customer now" }]);
    // Reading the same deal again changes nothing.
    await admin.query("UPDATE customer_profiles SET arr = 95000 WHERE from_deal = $1", [deal]);
    await sync(crmDeal(true));
    expect((await admin.query("SELECT arr, (SELECT count(*)::int FROM customer_promises p WHERE p.account_id = c.account_id) AS n FROM customer_profiles c WHERE from_deal = $1", [deal])).rows[0]).toEqual({ arr: "95000.00", n: 2 });
  });

  it("leaves history alone, and does nothing when the admin turned it off", async () => {
    await sync(crmDeal(true, "old-1"));
    expect((await admin.query("SELECT 1 FROM customer_profiles c JOIN deals d ON d.id = c.from_deal WHERE d.crm_id = 'old-1'")).rowCount).toBe(0);
    await admin.query("UPDATE tenant_settings SET won_customer = false WHERE tenant_id = $1", [s.tenantA]);
    await sync(crmDeal(false, "off-1")); await sync(crmDeal(true, "off-1"));
    expect((await admin.query("SELECT 1 FROM customer_profiles c JOIN deals d ON d.account_id = c.account_id WHERE d.crm_id = 'off-1'")).rowCount).toBe(0);
    await admin.query("UPDATE tenant_settings SET won_customer = true WHERE tenant_id = $1", [s.tenantA]);
  });
});

describe("new records for the CRM", () => {
  const deps = { tokenKey: KEY, providers: {}, adapterFor: () => crm() };
  const target = () => ({ tenantId: s.tenantA, provider: "hubspot" as const, systemUserId: sys });

  it("go out before deals are read back, once, and a refusal is kept and tried again", async () => {
    did.length = 0;
    expect((await runSync(pool, target(), deps, "manual")).summary).toMatchObject({ newRecords: { sent: 1, waiting: 0, errors: [] } });
    expect(did[0]).toMatchObject(["customer", "company:d1", { name: "Harbor d1", dealCrmId: "d1", since: "2026-03-01", csm: "Avery Brooks", promises: ["It has to go live before harvest.", "Train the night shift"] }]);
    expect(did.at(-1)).toBe("read");

    const acc = (await admin.query("INSERT INTO accounts (tenant_id, name, owner_id, website) VALUES ($1, 'Quill', $2, 'quill.com') RETURNING id", [s.tenantA, s.users.rep1])).rows[0].id;
    const deal = (await admin.query("INSERT INTO deals (tenant_id, account_id, owner_id, name, amount, stage, close_date) VALUES ($1,$2,$3,'Quill pilot',40000,'discovery','2027-05-01') RETURNING id", [s.tenantA, acc, s.users.rep1])).rows[0].id;
    const rep = { tenantId: s.tenantA, userId: s.users.rep1 };
    expect(await withContext(pool, rep, async (db) => [await queueForCrm(db, rep, "deal", deal), await queueForCrm(db, rep, "deal", deal)])).toEqual([true, false]);
    did.length = 0; refuse = "HubSpot 403: missing scopes";
    expect(await pushOutbox(pool, ctx(), crm(), true)).toEqual({ sent: 0, waiting: 1, errors: [refuse] });
    expect((await admin.query("SELECT sent_at, attempts, note FROM crm_outbox WHERE ref_id = $1", [deal])).rows[0]).toEqual({ sent_at: null, attempts: 1, note: refuse });
    refuse = "";
    expect((await pushOutbox(pool, ctx(), crm(), true)).sent).toBe(1);
    expect(did.at(-1)).toEqual(["deal", { name: "Quill pilot", amount: 40000, closeDate: "2027-05-01", stageId: "appt", pipelineId: "default", crmOwnerId: "o1", companyCrmId: "company:5", nextStep: null }]);
    expect((await admin.query("SELECT d.crm_id, a.crm_id AS company FROM deals d JOIN accounts a ON a.id = d.account_id WHERE d.id = $1", [deal])).rows[0]).toEqual({ crm_id: "new-1", company: "company:5" });
    expect((await pushOutbox(pool, ctx(), crm(), true)).sent).toBe(0);
  });

  it("say what a person has to fix, and only the queue's own customer sees it", async () => {
    const acc = (await admin.query("SELECT id FROM accounts WHERE name = 'Quill' AND tenant_id = $1", [s.tenantA])).rows[0].id;
    const deal = (await admin.query("INSERT INTO deals (tenant_id, account_id, owner_id, name, amount, stage, close_date) VALUES ($1,$2,$3,'No owner',1,'discovery','2027-05-01') RETURNING id", [s.tenantA, acc, s.users.rep2])).rows[0].id;
    await withContext(pool, ctx(), (db) => queueForCrm(db, ctx(), "deal", deal));
    expect((await pushOutbox(pool, ctx(), crm(), true)).errors[0]).toMatch(/isn't a user in HubSpot with the same email/);
    expect((await withContext(pool, { tenantId: s.tenantB, userId: s.users.otherRep }, (db) => db.query("SELECT 1 FROM crm_outbox"))).rowCount).toBe(0);
    expect((await withContext(pool, { tenantId: s.tenantA, userId: s.users.rep2 }, (db) => db.query("SELECT 1 FROM crm_outbox"))).rowCount).toBe(0);
  });
});

describe("what each CRM is sent", () => {
  type Hit = { method: string; url: string; body: any };
  const wire = (answer: (h: Hit) => unknown) => { const hits: Hit[] = []; const f = (async (url: any, init: any = {}) => {
    const h = { method: init.method ?? "GET", url: decodeURIComponent(String(url)).replace(/^https:\/\/[^/]+/, ""), body: init.body ? JSON.parse(init.body) : null }; hits.push(h);
    const a = answer(h) as { status?: number; json?: unknown } | undefined; const status = a?.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(a?.json ?? {}), { status }); }) as typeof fetch; return { hits, f }; };
  const card = { name: "Harbor <Foods>", dealCrmId: "77", since: "2027-03-01", renews: "2028-03-01", csm: "Avery Brooks", promises: ["Go live"], because: [{ quote: "We lose two days.", who: "Priya Shah" }] };

  it("HubSpot: finds the company by its website, links the deal as it's made, and moves the lifecycle stage only forward", async () => {
    let stage = "opportunity";
    const { hits, f } = wire((h) => h.url.endsWith("/companies/search") ? { json: { results: [{ id: "9" }] } } : h.url.includes("lifecyclestage") ? { json: { properties: { lifecyclestage: stage } } } : { json: { id: "n1" } });
    const a = new HubSpotAdapter(async () => "t", f);
    expect(await a.ensureCompany({ name: "Harbor", website: "https://www.harbor.com/x", crmOwnerId: "o1" })).toBe("company:9");
    expect(hits[0]!.body.filterGroups[0].filters[0]).toEqual({ propertyName: "domain", operator: "EQ", value: "harbor.com" });
    await a.createDeal({ name: "D", amount: 5, closeDate: "2027-05-01", stageId: "appt", pipelineId: "default", crmOwnerId: "o1", companyCrmId: "company:9", nextStep: null }, {});
    expect(hits.at(-1)!.body).toEqual({ properties: { dealname: "D", amount: "5", closedate: "2027-05-01", dealstage: "appt", hubspot_owner_id: "o1", pipeline: "default" }, associations: [{ to: { id: "9" }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 341 }] }] });
    expect(await a.markCustomer("company:9", card, customerNote(card))).toBeNull();
    expect(hits.find((h) => h.method === "PATCH")!.body).toEqual({ properties: { lifecyclestage: "customer" } });
    const note = hits.at(-1)!;
    expect(note.url).toBe("/crm/v3/objects/notes");
    expect(note.body.properties.hs_note_body).toContain("Harbor &lt;Foods&gt; has been a customer since March 1, 2027.");
    expect(note.body.properties.hs_note_body).toContain('"We lose two days." Priya Shah');
    expect(note.body.associations.map((x: any) => [x.to.id, x.types[0].associationTypeId])).toEqual([["9", 190], ["77", 214]]);
    stage = "evangelist"; hits.length = 0;
    await a.markCustomer("company:9", card, []);
    expect(hits.some((h) => h.method === "PATCH")).toBe(false);
  });

  it("HubSpot: doesn't add a person who's already on the company", async () => {
    const { hits, f } = wire((h) => h.url.includes("/associations/contacts") ? { json: { results: [{ toObjectId: 5 }] } } : h.url.endsWith("/batch/read") ? { json: { results: [{ properties: { firstname: "Priya", lastname: "Shah" } }] } } : { json: { id: "c1", results: [] } });
    const a = new HubSpotAdapter(async () => "t", f);
    await a.ensureContact({ name: "priya shah", title: null, email: null, companyCrmId: "company:9" });
    expect(hits.some((h) => h.url === "/crm/v3/objects/contacts")).toBe(false);
    await a.ensureContact({ name: "Marcus Lee", title: "CFO", email: null, companyCrmId: "company:9" });
    expect(hits.at(-1)!.body).toMatchObject({ properties: { firstname: "Marcus", lastname: "Lee", jobtitle: "CFO" }, associations: [{ to: { id: "9" } }] });
  });

  it("Salesforce: uses the org's own word for a customer, and matches a website exactly", async () => {
    const { hits, f } = wire((h) => h.url.includes("FROM Account WHERE Website") ? { json: { records: [{ Id: "001A", Website: "www.notharbor.com" }, { Id: "001B", Website: "http://harbor.com" }] } }
      : h.url.includes("SELECT Type") ? { json: { records: [{ Type: "Prospect" }] } } : h.url.endsWith("/describe") ? { json: { fields: [{ name: "Type", updateable: true, picklistValues: [{ value: "Former Customer", active: true }, { value: "Customer - Direct", active: true }] }] } }
        : h.method === "PATCH" ? { status: 204 } : { json: { id: "00T", records: [] } });
    const a = new SalesforceAdapter("https://x.my.salesforce.com", async () => "t", f);
    expect(await a.ensureCompany({ name: "Harbor", website: "harbor.com", crmOwnerId: null })).toBe("001B");
    expect(await a.markCustomer("001B", card, customerNote(card))).toBeNull();
    expect(hits.find((h) => h.method === "PATCH")!.body).toEqual({ Type: "Customer - Direct" });
    expect(hits.at(-1)!.body).toMatchObject({ WhatId: "001B", Status: "Completed", Subject: "Harbor <Foods> is a customer" });
    await a.ensureContact({ name: "Dana O'Neil", title: null, email: null, companyCrmId: "001B" });
    expect(hits.at(-2)!.url).toContain("Name = 'Dana O\\'Neil'");
    expect(hits.at(-1)!.body).toEqual({ FirstName: "Dana", LastName: "O'Neil", AccountId: "001B" });
  });
});
