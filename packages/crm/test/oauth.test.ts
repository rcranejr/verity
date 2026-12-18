import { describe, expect, it } from "vitest";
import { buildTestPlan, decryptTokens, encryptTokens, HubSpotAdapter, hubspotOAuth, pkcePair, salesforceOAuth, suggestStageMapping } from "../src/index.js";

const key = Buffer.alloc(32, 7).toString("base64");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("token encryption", () => {
  it("round-trips, never stores plain text, and rejects tampering or the wrong key", () => {
    const t = { accessToken: "access-123", refreshToken: "refresh-456", expiresAt: null };
    const enc = encryptTokens(t, key);
    expect(enc).not.toContain("access-123");
    expect(decryptTokens(enc, key)).toEqual(t);
    const parts = enc.split(".");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => decryptTokens(parts.join("."), key)).toThrow();
    expect(() => decryptTokens(enc, Buffer.alloc(32, 8).toString("base64"))).toThrow();
  });
});

describe("HubSpot OAuth", () => {
  it("builds the install URL with required and optional scopes and the state", () => {
    const u = new URL(hubspotOAuth.authorizeUrl({ clientId: "cid", clientSecret: "s" }, "https://v.example/api/integrations/hubspot/callback", "st8"));
    expect(u.origin + u.pathname).toBe("https://app.hubspot.com/oauth/authorize");
    expect(u.searchParams.get("scope")).toContain("crm.objects.deals.write");
    expect(u.searchParams.get("state")).toBe("st8");
  });

  it("exchanges the code with a form POST to the v3 token endpoint and reads the account", async () => {
    const calls: { url: string; body: string }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      return url.endsWith("/introspect") ? json({ hub_id: 4242, hub_domain: "rick-test.hubspot.com" })
        : json({ access_token: "at", refresh_token: "rt", expires_in: 1800, hub_id: 4242, scopes: ["oauth", "crm.objects.deals.read"] });
    }) as typeof fetch;
    const r = await hubspotOAuth.exchange({ clientId: "cid", clientSecret: "sec" }, "https://v.example/cb", "code-1", f);
    expect(calls[0]!.url).toBe("https://api.hubapi.com/oauth/v3/token");
    expect(new URLSearchParams(calls[0]!.body).get("grant_type")).toBe("authorization_code");
    expect(r.account).toEqual({ id: "4242", name: "rick-test.hubspot.com", scopes: ["oauth", "crm.objects.deals.read"] });
    expect(r.tokens.refreshToken).toBe("rt");
  });
});

describe("Salesforce OAuth", () => {
  it("uses PKCE and reads the org from the identity URL", async () => {
    const { verifier, challenge } = pkcePair();
    const url = new URL(salesforceOAuth.authorizeUrl({ clientId: "c", clientSecret: "s" }, "https://v.example/cb", "st", challenge));
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    let sent = "";
    const f = (async (_u: string, init: RequestInit) => { sent = String(init.body); return json({
      access_token: "at", refresh_token: "rt", instance_url: "https://rick-dev-ed.my.salesforce.com",
      id: "https://login.salesforce.com/id/00DORG000000001/005USER00000001", scope: "api refresh_token" }); }) as typeof fetch;
    const r = await salesforceOAuth.exchange({ clientId: "c", clientSecret: "s" }, "https://v.example/cb", "code", verifier, f);
    expect(new URLSearchParams(sent).get("code_verifier")).toBe(verifier);
    expect(r.account.id).toBe("00DORG000000001");
    expect(r.tokens.instanceUrl).toBe("https://rick-dev-ed.my.salesforce.com");
  });
});

describe("HubSpot adapter", () => {
  it("refreshes a rejected token and retries the request once", async () => {
    const tokensSeen: boolean[] = [];
    const getToken = async (force?: boolean) => { tokensSeen.push(!!force); return force ? "fresh" : "stale"; };
    let n = 0;
    const f = (async (_url: string, init: RequestInit) => {
      n++;
      return (init.headers as Record<string, string>).Authorization === "Bearer stale" ? json({ message: "expired" }, 401)
        : json({ results: [{ id: "1", email: "Rick@Example.com", firstName: "Rick", lastName: "C" }] });
    }) as typeof fetch;
    const owners = await new HubSpotAdapter(getToken, f).listOwners();
    expect(owners).toEqual([{ crmOwnerId: "1", email: "Rick@Example.com", name: "Rick C", active: true }]);
    expect(tokensSeen).toEqual([false, true]);
    expect(n).toBe(2);
  });

  it("reads pipeline stages, including which ones are closed won", async () => {
    const f = (async () => json({ results: [{ id: "default", label: "Sales", stages: [
      { id: "appointmentscheduled", label: "Appointment scheduled", metadata: { probability: "0.2", isClosed: "false" } },
      { id: "contractsent", label: "Contract sent", metadata: { probability: "0.9", isClosed: "false" } },
      { id: "closedwon", label: "Closed won", metadata: { probability: "1.0", isClosed: "true" } },
      { id: "closedlost", label: "Closed lost", metadata: { probability: "0.0", isClosed: "true" } },
    ] }] })) as typeof fetch;
    const stages = await new HubSpotAdapter(async () => "t", f).listStages();
    const verity = [{ key: "discovery", probability: 0.1 }, { key: "qualification", probability: 0.2 }, { key: "proposal", probability: 0.5 },
      { key: "negotiation", probability: 0.8 }, { key: "closed_won", probability: 1 }];
    expect(suggestStageMapping(stages, verity)).toEqual({
      appointmentscheduled: "qualification", contractsent: "negotiation", closedwon: "closed_won", closedlost: "closed_lost" });
  });
});

describe("test data for a test CRM", () => {
  const stages = [
    { id: "appointmentscheduled", label: "Appointment", pipeline: null, pipelineId: "default", probability: 0.2, isClosed: false, isWon: false },
    { id: "qualifiedtobuy", label: "Qualified", pipeline: null, pipelineId: "default", probability: 0.4, isClosed: false, isWon: false },
    { id: "contractsent", label: "Contract", pipeline: null, pipelineId: "default", probability: 0.9, isClosed: false, isWon: false },
    { id: "closedwon", label: "Won", pipeline: null, pipelineId: "default", probability: 1, isClosed: true, isWon: true },
    { id: "closedlost", label: "Lost", pipeline: null, pipelineId: "default", probability: 0, isClosed: true, isWon: false },
  ];
  it("builds the same companies, buying teams and deals every time, across open, won and lost stages", () => {
    const now = new Date("2026-12-18T12:00:00Z");
    const a = buildTestPlan(stages, now);
    expect(buildTestPlan(stages, now)).toEqual(a);
    const deals = a.companies.flatMap((c) => c.deals);
    expect(a.companies).toHaveLength(6);
    expect(a.companies.every((c) => c.contacts.length === 3 && c.contacts.every((p) => p.email.endsWith(".example.com")))).toBe(true);
    expect(new Set(deals.map((d) => d.stageId))).toEqual(new Set(stages.map((s) => s.id)));
    expect(deals.every((d) => d.closeDate >= "2026-10-01" && d.closeDate < "2027-04-01")).toBe(true);
  });

  it("creates each company, its contacts and deals in HubSpot, linked together, and reuses records that already exist", async () => {
    const calls: string[] = [];
    let id = 100;
    const existing: Record<string, string> = { "companies:northwind.example.com": "1" };   // left over from an earlier, partly failed run
    const f = (async (url: string, init: RequestInit) => {
      const path = url.replace("https://api.hubapi.com", "");
      calls.push(`${init.method} ${path}`);
      if (path.endsWith("/search")) {
        const object = path.split("/")[4]!;
        const value = JSON.parse(String(init.body)).filterGroups[0].filters[0].value;
        return json({ results: existing[`${object}:${value}`] ? [{ id: existing[`${object}:${value}`] }] : [] });
      }
      return json({ id: String(++id) });
    }) as typeof fetch;
    const plan = { companies: [{ company: { name: "Northwind", domain: "northwind.example.com", industry: "Logistics" },
      contacts: [{ firstName: "Dana", lastName: "Ortiz", email: "dana@northwind.example.com", jobTitle: "VP Ops" }],
      deals: [{ name: "Northwind · Platform", amount: 90000, closeDate: "2027-02-10", stageId: "contractsent", pipelineId: "default" }] }] };
    const r = await new HubSpotAdapter(async () => "t", f).writeTestPlan(plan, "owner-7");
    expect(r).toEqual({ companies: 0, contacts: 1, deals: 1 });
    expect(calls.filter((c) => !c.endsWith("/search"))).toEqual([
      "POST /crm/v3/objects/contacts", "PUT /crm/v4/objects/contacts/101/associations/default/companies/1",
      "POST /crm/v3/objects/deals", "PUT /crm/v4/objects/deals/103/associations/default/companies/1", "PUT /crm/v4/objects/deals/103/associations/default/contacts/101",
    ]);
  });
});
