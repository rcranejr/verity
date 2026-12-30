import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { Parser } from "n3";
import { SignJWT } from "jose";
import { createPool, withContext } from "@verity/db";
import { AiGateway, OutputError } from "@verity/ai";
import { buildApp } from "../src/app.js";
import { fiscalQuarterOf } from "@verity/core";
import { createAuthenticator } from "../src/auth.js";
import { notifyTick, refusal } from "../src/notify.js";
import { buildDigest } from "../src/routes/moments.js";
import { encryptTokens } from "@verity/crm";
import { runCaptureSync } from "../src/capture/sync.js";
import { ADMIN_URL, APP_URL } from "../../../packages/db/test/env.js";
import { seed, type Seed } from "../../../packages/db/test/seed.js";
import { installVerticalLibrary } from "../../../packages/db/src/verticalLibrary.js";

const SECRET = "test-secret-at-least-32-characters-long";
let draftEvidenceId = "";
/** A stand-in for Claude in the journey builder: renames a gate, tries to sneak in a claim-only gate (then fixes it when told), or just answers. */
function fakeBuilder(content: string) {
  const journey = JSON.parse(content.split("The journey as it stands:\n")[1]!.split("\n\n")[0]!);
  const request = content.split("The admin's request:\n")[1]!.split("\n\n")[0]!;
  const fixing = content.includes("Your last proposal broke these core rules");
  let out: unknown;
  if (request.includes("rename")) {
    journey[1].label = "Discovery call";
    out = { reply: "Renamed Plan & open to Discovery call.", proposal: { summary: "Renamed gate 2", gates: journey } };
  } else if (request.includes("legal")) {
    const legal = { key: "legal", label: "Legal review", meaning: "Their lawyers have the paper.", requires: fixing
      ? { kind: "all", of: [{ kind: "verified", question: "process" }, { kind: "fact", fact: "proposalSent" }] }
      : { kind: "fact", fact: "proposalSent" } };
    journey.splice(journey.length - 1, 0, legal);
    out = { reply: fixing ? "Added Legal review, cleared when the buyer confirms the paper process." : "Added Legal review.", proposal: { summary: "Added Legal review", gates: journey } };
  } else if (request.includes("budget")) {
    const fields = JSON.parse(content.split("Custom fields as they stand:\n")[1]!.split("\n\n")[0]!);
    fields.push({ key: "budget", label: "Confirmed budget", concept: "deal", type: "number", needsProof: true, help: "What the buyer said they can spend." });
    out = { reply: "Added a Confirmed budget field on deals.", proposal: { summary: "Added Confirmed budget", fields } };
  } else if (request.includes("stage")) {
    // First try lets Negotiation expect the won gate; the fixed one expects Agree the plan.
    out = { reply: fixing ? "Negotiation now expects Agree the plan." : "Negotiation now expects Close.",
      proposal: { summary: "Mapped Negotiation", stageGates: { negotiation: fixing ? "agree_plan" : "close" } } };
  } else out = { reply: "A gate clears only on buyer evidence, so a deal can't skip one.", proposal: null };
  return { content: [{ type: "text", text: JSON.stringify(out) }], usage: { input_tokens: 50, output_tokens: 20 } };
}

/** A stand-in for Claude in the screen builder: uses a made-up field first, then fixes it when told. */
let screenCalls: string[] = [];
function fakeScreen(content: string) {
  screenCalls.push(content);
  const field = screenCalls.length === 1 ? "win_chance" : "q.worth";
  return say({ reply: "Here are the deals where value isn't confirmed.", app: { name: "Value to confirm", roles: ["rep"], blocks: [{ kind: "records", of: "deals", view: "list", filters: [{ field, op: "is_not", value: "verified" }], columns: ["name", "account", "amount", "q.worth"], groupBy: null, sort: { field: "amount", dir: "desc" }, ask: "worth" }, { kind: "feature", feature: "forecast" }, { kind: "action", action: "log" }] } });
}

/** A stand-in for Claude in Ask: names a panel first, then answers from the facts, mixing in lines the check must drop. */
let askCalls: string[] = [];
function fakeAsk(content: string) {
  askCalls.push(content);
  const request = content.split("The prompt:\n")[1]!;
  const ref = content.match(/^(D\d+): Rep1 deal/m)?.[1] ?? "D1";
  const cite = content.match(/(E\d+) \([^)]*Marcus Lee[^)]*\)/)?.[1];
  if (request.includes("garbled")) return { content: [{ type: "text", text: "Sorry, no JSON today" }], usage: { input_tokens: 5, output_tokens: 5 } };
  const out = request.includes("tell you") ? { panels: [{ panel: "log", subject: ref, fill: { questionKey: "worth", summary: "They save $700,000 a year" } }], lines: [{ text: "Saved it.", kind: "note", cites: [] }], choices: [] }
    : request.includes("someone else") ? { panels: [{ panel: "evidence", subject: "D99" }, { panel: "secrets", subject: null }], lines: [], choices: ["D98"] }
    : { panels: [{ panel: "evidence", subject: ref }], choices: [], lines: cite ? [
      { text: 'Marcus Lee said "If the numbers hold, I sign it."', kind: "buyer", cites: [cite] },
      { text: "Marcus Lee confirmed the budget.", kind: "buyer", cites: [] },
      { text: 'Marcus said "We sign on Friday."', kind: "buyer", cites: [cite] },
      { text: "They will save $900,000 a year.", kind: "note", cites: [] },
      { text: "Priya approved it.", kind: "buyer", cites: ["E77"] },
      { text: "No buyer has said why now yet.", kind: "gap", cites: [] },
    ] : [] };
  return { content: [{ type: "text", text: JSON.stringify(out) }], usage: { input_tokens: 50, output_tokens: 20 } };
}

const fakeModel = {
  messages: {
    create: async (req: { system: string; messages: { content: string }[] }) => req.system.includes("rough note about a call") && req.messages[0]!.content.includes("Helen Park") ? say({ points: [{ questionKey: "worth", summary: "The number is $900K", who: null }, { questionKey: "decider", summary: "Helen signs off", who: "Helen Park" }], closeDate: null, promises: [], people: [{ name: "Helen Park", title: "CFO" }] }) : req.system.includes("read a photo") ? say({ text: (req.messages[0]!.content as unknown as { type: string }[])[0]!.type === "image" ? "Legal needs a month" : "" }) : req.system.includes("match what a seller offers") ? say(fakeFit) : req.system.includes("brief a salesperson on one company") ? say(fakeLearn) : req.system.includes("decide where to start at one company") ? say(fakeBets) : req.system.includes("one first conversation with one team") ? say(fakeApproach) : req.system.includes("send from their own mailbox") ? say(fakeEmail) : req.system.includes("then someone there talked") ? say(fakeReading) : req.system.includes("answer sales people's prompts") ? fakeAsk(req.messages[0]!.content) : req.system.includes("build apps for a sales team") ? fakeScreen(req.messages[0]!.content) : req.system.includes("shape their company's buyer journey") ? fakeBuilder(req.messages[0]!.content) : req.system.includes("follow-up recap") ? ({
      content: [{ type: "text", text: JSON.stringify({
        recap: { subject: "Recap: business case", body: "Marcus, thanks for the time today.", nextSteps: [{ text: "Send the order form", owner: "rep1", due: null }] },
        crmUpdates: [
          { field: "next_step", value: "Send the order form", reason: "Agreed on the call", quote: "I'll send the order form", speaker: "rep1", at: "0:08" },
          { field: "close_date", value: "2027-03-01", reason: "Invented", quote: "We'll sign by March 1", speaker: "Marcus Lee", at: "0:03" },
          { field: "stage", value: "made_up_stage", reason: "Not a real stage", quote: "If the numbers hold, I sign it.", speaker: "Marcus Lee", at: "0:03" },
        ],
      }) }],
      usage: { input_tokens: 100, output_tokens: 50 },
    }) : req.system.includes("one industry vertical") ? ({
      content: [{ type: "text", text: JSON.stringify({ traits: [
        { kind: "role", term: "Safety director", text: "The safety director signs off on anything drivers carrying hazmat touch", strength: "usual", changesParent: false, source: "Industry association reports", match: "Safety", months: null },
        { kind: "trigger", term: "Hazmat incident", text: "A spill, a DOT audit or a new hazmat contract", strength: "usual", changesParent: false, source: "Trade press", match: "spill|audit|hazmat", months: null },
        { kind: "measure", term: "Incident rate", text: "Incidents per million miles and cost per mile", strength: "always", changesParent: false, source: "Public company filings", match: null, months: null },
      ] }) }],
      usage: { input_tokens: 100, output_tokens: 50 },
    }) : req.messages[0]!.content.includes("Source: email:") ? ({
      content: [{ type: "text", text: JSON.stringify({ evidence: [
        { questionKey: "decider", status: "verified", quote: "The CFO signs anything over $200K.", speaker: "dana@ridge.test", at: "p1", summary: "CFO signs" },
      ] }) }],
      usage: { input_tokens: 10, output_tokens: 5 },
    }) : req.system.includes("first-touch sales email") ? ({
      content: [{ type: "text", text: JSON.stringify({ subject: "Your new VP of Sales", body: "Dana,\n\nCongrats on the move. Worth 20 minutes next week?\n\nRep" }) }], usage: { input_tokens: 10, output_tokens: 5 },
    }) : req.system.includes("proposal that a buyer will read") ? ({
      content: [{ type: "text", text: JSON.stringify({ text: "Every week you wait costs real money." }) }], usage: { input_tokens: 10, output_tokens: 5 },
    }) : req.system.includes("account plan") ? ({
      content: [{ type: "text", text: JSON.stringify({
        snapshot: [{ label: "Fleet", value: "2,300 trucks", source: "research_notes", sourceN: 1 }], annualRevenue: 1400000000,
        stakeholders: [{ name: "Marcus Lee", title: "CFO", suggestedRole: "economic_buyer", source: "evidence" }],
        priority: { text: "Cut re-routing time", evidenceId: draftEvidenceId },
        currentState: { text: "Manual routing", evidenceId: "made-up-id" },
        futureState: { text: "Routes plan themselves", evidenceId: draftEvidenceId },
        capabilities: [{ text: "Oracle TMS integration", evidenceId: null }],
        valueItems: [{ kind: "annual", label: "Dispatcher time", amount: 114400, calculation: "40 x 52 x $55", evidenceId: draftEvidenceId }],
        steps: [{ text: "Meet the CIO", ownerName: "Dana" }],
      }) }],
      usage: { input_tokens: 100, output_tokens: 50 },
    }) : ({
      content: [{ type: "text", text: JSON.stringify({ evidence: [
        { questionKey: "decider", status: "verified", quote: "If the numbers hold, I sign it.", speaker: "Marcus Lee", at: "0:03", summary: "CFO will sign" },
      ] }) }],
      usage: { input_tokens: 100, output_tokens: 50 },
    }),
  },
};
/** Claude in the plan builder: one real match, one with an invented quote, and words for two steps (one of them made up). */
const NOTES = { company: "Northwind Freight runs 2,300 trucks. [1]", people: "Ana Ruiz is Chief Data Officer. [1]", signals: "Its Freight unit is hiring an ontologist to connect fleet data. [1] The CEO says AI answers must be traceable to a source. [1]" };
const fakeFit = { units: [{ name: "Freight", note: "Trucks" }], cells: [
  { unit: "Freight", product: "graph_ai_suite", useCase: "Ask questions about the fleet", question: "Who checks the answers?", signals: [
    { signal: "graph_ai_suite-4", quote: "hiring an ontologist to connect fleet data", sourceN: 1 }, { signal: "graph_ai_suite-2", quote: "AI answers must be traceable to a source", sourceN: 1 }] },
  { unit: "Freight", product: "graphdb", signals: [{ signal: "graphdb-4", quote: "hiring an ontologist to connect fleet data", sourceN: 1 }] },
  { unit: "Freight", product: "m365", signals: [{ signal: "m365-2", quote: "they are rolling out Copilot everywhere", sourceN: 1 }] }] };
const HIRING = { quote: "hiring an ontologist to connect fleet data", sourceN: 1 }, TRACE = { quote: "AI answers must be traceable to a source", sourceN: 1 };
const fakeLearn = { found: [{ text: "Freight is hiring an ontologist.", ...HIRING }, { text: "They have a big budget.", quote: "a budget of ten million for graph software", sourceN: 1 }], missing: ["Who pays for data platforms"] };
const fakeBets = { bets: [
  { unit: "Freight", product: "graph_ai_suite", bet: "They may be building shared terms by hand.", whyNow: { text: "They're hiring now.", ...HIRING }, for: [{ text: "Answers have to be traceable.", ...TRACE }], against: [] },
  { unit: "Rail", product: null, bet: "Invented.", whyNow: null, for: [{ text: "Made up", quote: "rail has already picked a graph database", sourceN: 1 }], against: [] },
] };
const fakeApproach = { people: [{ name: "Ana Ruiz", title: "Chief Data Officer", why: "She owns the data." }, { name: "Somebody Invented", why: "No." }], opener: "What happens to an ontology once it's built?", whyOpener: "It's about their work.", avoid: ["Don't pitch."], followUps: { share: "Send a story." } };
const fakeEmail = { subject: "Your ontologist role", body: "Ana,\n\nI saw the role. Others save 45% here. Who will use it?\n\nRep2" };
const fakeReading = { headline: "The hunch was half right", changes: ["They do it by hand."], question: "Is that worth fixing this year?", why: "She raised it." };
const say = (o: unknown) => ({ content: [{ type: "text", text: JSON.stringify(o) }], usage: { input_tokens: 10, output_tokens: 5 } });
let pool: pg.Pool;
let s: Seed;
let app: ReturnType<typeof buildApp>;
let orgA: string;
let gw: AiGateway;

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
  await admin.query("UPDATE users SET vibe_access = true WHERE id = $1", [s.users.admin]); // no role includes it
  await admin.query("UPDATE deals SET close_date = '2027-03-15' WHERE tenant_id = $1", [s.tenantA]);
  await admin.end();
  pool = createPool(APP_URL);
  app = buildApp({
    pool,
    authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool),
    now: () => new Date("2027-01-06T15:00:00Z"),
    gateway: (gw = new AiGateway(fakeModel, { model: "test", inputUsdPerMTok: 0, outputUsdPerMTok: 0 }, pool)),
    research: async (_db, _ctx, _company, focus) => ({ notes: NOTES[focus ?? "company"], sources: [{ n: 1, url: "https://ridgeline.example/about", title: "About Ridgeline" }], aiCallId: "00000000-0000-0000-0000-000000000000" }),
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
    expect(r.json()).toMatchObject({ id: s.users.mgr1, role: "manager", demo: null });
    expect((await app.inject({ method: "POST", url: "/demo/rebuild", headers: await as("admin") })).statusCode).toBe(404); // only staging offers a rebuild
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
  it("checks the journey gates with SHACL and says what is missing; exports the deal as RDF with provenance", async () => {
    const headers = await as("rep1");
    const g = (await app.inject({ url: `/deals/${s.deals.rep1}/gates`, headers })).json();
    expect(g.gates[0]).toMatchObject({ key: "target", cleared: true, missing: [] });
    const stuck = g.gates[g.current - 1];
    expect(stuck.cleared).toBe(false);
    expect(stuck.missing.length).toBeGreaterThan(0);
    expect(g.gates.slice(0, g.current - 1).every((x: { cleared: boolean }) => x.cleared)).toBe(true);
    const ttl = await app.inject({ url: `/deals/${s.deals.rep1}/graph`, headers });
    expect(ttl.headers["content-type"]).toContain("text/turtle");
    expect(ttl.body).toContain("v:recordedBy \"user\""); // the rep's own entry, recorded by a person
    expect(new Parser().parse(ttl.body).length).toBeGreaterThan(10);
    expect((await app.inject({ url: `/deals/${s.deals.rep2}/gates`, headers })).statusCode).toBe(404);
    expect((await app.inject({ url: `/deals/${s.deals.rep2}/graph`, headers })).statusCode).toBe(404);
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

const teamsVtt = `WEBVTT

00:00:03.500 --> 00:00:07.000
<v Marcus Lee>If the numbers hold, I sign it.</v>

00:00:08.000 --> 00:00:10.000
<v rep1>Great, I'll send the order form.</v>
`;

describe("call transcripts", () => {
  it("imports a Teams transcript, tells buyer from seller, and stores evidence from it", async () => {
    const r = await app.inject({
      method: "POST", url: `/deals/${s.deals.rep1}/calls`, headers: await as("rep1"),
      payload: { source: "teams", title: "Business case call", occurredAt: "2027-01-05T15:00:00Z", vtt: teamsVtt },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ lines: 2, buyerSpeakers: ["Marcus Lee"], evidenceStored: 1, crmProposals: 1 });
    expect(r.json().followUpId).toBeTruthy();
    const call = (await app.inject({ url: `/calls/${r.json().callId}`, headers: await as("rep1") })).json();
    expect(call.lines.map((l: { side: string }) => l.side)).toEqual(["buyer", "seller"]);
    const room = (await app.inject({ url: `/deals/${s.deals.rep1}`, headers: await as("rep1") })).json();
    expect(room.truth.questions.find((q: { key: string }) => q.key === "decider").status).toBe("verified");
  });

  it("won't import into a deal the user can't see, and others can't open the call", async () => {
    const r = await app.inject({
      method: "POST", url: `/deals/${s.deals.rep1}/calls`, headers: await as("rep2"),
      payload: { source: "zoom", title: "x", occurredAt: "2027-01-05T15:00:00Z", vtt: teamsVtt },
    });
    expect(r.statusCode).toBe(404);
  });
});

describe("admin user management", () => {
  it("only admins can add users", async () => {
    const payload = { email: "new.rep@example.com", name: "New Rep", role: "rep", managerId: s.users.mgr1 };
    expect((await app.inject({ method: "POST", url: "/admin/users", headers: await as("mgr1"), payload })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/admin/users", headers: await as("admin"), payload })).statusCode).toBe(201);
    expect((await app.inject({ method: "POST", url: "/admin/users", headers: await as("admin"), payload })).statusCode).toBe(409);
  });

  it("a deactivated user can no longer sign in", async () => {
    const headers = await as("rep3");
    expect((await app.inject({ url: "/me", headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "PATCH", url: `/admin/users/${s.users.rep3}`, headers: await as("vp"), payload: { active: false } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PATCH", url: `/admin/users/${s.users.rep3}`, headers: await as("admin"), payload: { active: false } })).statusCode).toBe(200);
    expect((await app.inject({ url: "/me", headers })).statusCode).toBe(401);
  });
});

describe("development sign-in", () => {
  it("doesn't exist unless explicitly enabled", async () => {
    expect((await app.inject({ method: "POST", url: "/dev/sign-in", payload: { email: "x@y.z" } })).statusCode).toBe(404);
  });
  it("when enabled, only signs in real active users", async () => {
    const { createDevSignIn } = await import("../src/auth.js");
    const cfg = { audience: "verity-api", devSecret: SECRET };
    const dev = buildApp({ pool, authenticate: createAuthenticator(cfg, pool), devSignIn: createDevSignIn(cfg) });
    expect((await dev.inject({ method: "POST", url: "/dev/sign-in", payload: { email: "nobody@example.com" } })).statusCode).toBe(401);
    await dev.close();
  });
});

describe("forecast history and categories", () => {
  it("shows the rep's submitted checkpoints and per-deal categories from three sources", async () => {
    const headers = await as("rep2");
    const subs = (await app.inject({ url: "/forecast/submissions", headers })).json();
    expect(subs.map((x: { checkpoint_week: number }) => x.checkpoint_week)).toEqual([1]);
    expect((await app.inject({ method: "PUT", url: `/deals/${s.deals.rep2}/category`, headers, payload: { category: "commit" } })).statusCode).toBe(200);
    const deal = (await app.inject({ url: "/forecast/current", headers })).json().deals[0];
    expect(deal).toMatchObject({ repCategory: "commit", crmCategory: "best_case", evidenceCategory: "pipeline" });
  });
  it("a manager can't change a rep's category", async () => {
    expect((await app.inject({ method: "PUT", url: `/deals/${s.deals.rep2}/category`, headers: await as("mgr1"), payload: { category: "omit" } })).statusCode).toBe(404);
  });
});

describe("account planning", () => {
  let accountId = "";
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    accountId = (await admin.query("INSERT INTO accounts (tenant_id, name, owner_id) VALUES ($1, 'Ridgeline', $2) RETURNING id", [s.tenantA, s.users.rep1])).rows[0].id;
    await admin.query("UPDATE deals SET account_id = $1 WHERE id = $2", [accountId, s.deals.rep1]);
    draftEvidenceId = (await admin.query("SELECT id FROM evidence WHERE deal_id = $1 AND speaker = 'Marcus Lee' LIMIT 1", [s.deals.rep1])).rows[0].id;
    await admin.end();
  });

  it("lets Claude draft the plan, keeps only real sources, and never marks anything buyer-confirmed", async () => {
    const r = await app.inject({ method: "POST", url: `/accounts/${accountId}/plan/draft`, headers: await as("rep1"), payload: { researchNotes: "Ridgeline runs 2,300 trucks." } });
    expect(r.statusCode).toBe(200);
    const p = r.json();
    expect(p.plan).toMatchObject({ priority_source: "call", future_state_source: "call", current_state: "Manual routing", annual_revenue: "1400000000.00" });
    expect(p.plan.priority_source_ref).toBe(`evidence:${draftEvidenceId}`);
    expect(p.valueItems[0]).toMatchObject({ amount: 114400, buyer_confirmed: false });
    expect(p.stakeholders[0]).toMatchObject({ name: "Marcus Lee", suggested_role: "economic_buyer", confirmed_role: null, contacted: true });
  });

  it("blocks 'ready' until every gap is closed, then accepts it", async () => {
    const headers = await as("rep1");
    const url = `/accounts/${accountId}/plan`;
    expect((await app.inject({ method: "POST", url: `${url}/ready`, headers })).statusCode).toBe(422);
    await app.inject({ method: "PATCH", url, headers, payload: { relationshipHistory: "Pilot ran Jan-Feb", ttvDays: 60, ttvMilestone: "2 depots live", ttvBuyerConfirmed: true } });
    await app.inject({ method: "PUT", url: `${url}/stakeholders`, headers, payload: [
      { name: "Marcus Lee", title: "CFO", confirmedRole: "economic_buyer", visionConfirmed: true },
      { name: "Kevin Wu", title: "CIO", confirmedRole: "champion" },
    ] });
    const blocked = await app.inject({ method: "POST", url: `${url}/ready`, headers });
    expect(blocked.json().problems).toEqual(expect.arrayContaining([expect.stringContaining("Kevin Wu marked as champion")]));
    await app.inject({ method: "PUT", url: `${url}/stakeholders`, headers, payload: [
      { name: "Marcus Lee", title: "CFO", confirmedRole: "economic_buyer", visionConfirmed: true }, { name: "Kevin Wu", title: "CIO", confirmedRole: "unknown" },
    ] });
    await app.inject({ method: "PUT", url: `${url}/steps`, headers, payload: [{ text: "a", committed: true }, { text: "b", committed: true }, { text: "c", committed: true }] });
    const ok = await app.inject({ method: "POST", url: `${url}/ready`, headers });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().plan.status).toBe("ready");
    const edited = await app.inject({ method: "PATCH", url, headers, payload: { currentState: "Spreadsheets in 11 depots" } });
    expect(edited.json().plan.status).toBe("draft");
  });

  it("other reps can't see the plan", async () => {
    expect((await app.inject({ url: `/accounts/${accountId}/plan`, headers: await as("rep2") })).statusCode).toBe(404);
  });

  it("the Deal Room shows Value and Vision from the plan, and Velocity from stage history", async () => {
    const room = (await app.inject({ url: `/deals/${s.deals.rep1}`, headers: await as("rep1") })).json();
    expect(room.fourVs.value.score).toBeGreaterThan(0);
    expect(room.fourVs.vision.score).toBeGreaterThan(0);
    expect(room.fourVs.velocity).toMatchObject({ score: null, daysInStage: 0 });
  });
});

describe("prospect accounts and web research", () => {
  type Cell = { unit: string; product: string; productId: string; status: string; amount: number; fit: string; setByHand: boolean; coveredBy: string | null; found: number };
  const call = async (user: keyof Seed["users"], method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: object) => app.inject({ method, url, headers: await as(user), ...(payload ? { payload } : {}) });
  let id = "";
  const cell = (b: { cells: Cell[] }, product: string) => b.cells.find((c) => c.product === product && c.unit === "Freight")!;

  it("only admins and RevOps set what we sell; everyone reads it", async () => {
    expect((await call("rep2", "POST", "/sell-profiles", { template: "graphwise" })).statusCode).toBe(403);
    expect((await call("admin", "POST", "/sell-profiles", { template: "toString" })).statusCode).toBe(400);
    expect((await call("admin", "POST", "/sell-profiles", { template: "graphwise" })).statusCode).toBe(201);
    expect((await call("admin", "POST", "/sell-profiles", { template: "graphwise" })).statusCode).toBe(409);
    const v = (await call("rep2", "GET", "/sell-profiles")).json();
    expect(v).toMatchObject({ canEdit: false, templates: [], profiles: [{ name: "Graphwise", isDefault: true }] });
    expect(v.profiles[0].products).toHaveLength(6);
  });

  it("a rep starts a plan from a web address, and gets the same account back for the same address", async () => {
    expect((await call("rep2", "POST", "/accounts/from-website", { website: "not a site" })).statusCode).toBe(400);
    const r = await call("rep2", "POST", "/accounts/from-website", { website: "https://www.northwind-freight.example/about" });
    expect(r.statusCode).toBe(201);
    id = r.json().id;
    expect((await call("rep2", "POST", "/accounts/from-website", { website: "northwind-freight.example" })).json()).toEqual({ id, existing: true });
    const b = (await call("rep2", "GET", `/accounts/${id}/build`)).json();
    expect(b).toMatchObject({ account: { name: "Northwind Freight" }, motion: "win", motionSet: false, profile: { name: "Graphwise" }, canEdit: true, claude: true, cells: [] });
    expect((await call("rep1", "GET", `/accounts/${id}/build`)).statusCode).toBe(404);
    for (const [m, u] of [["POST", "draft"], ["POST", "fit"], ["POST", "research/company"]] as const) expect((await call("rep1", m, `/accounts/${id}/build/${u}`)).statusCode).toBe(404);
  });

  it("research fills the plan, and every match traces to a sentence and a link", async () => {
    expect((await call("rep2", "POST", `/accounts/${id}/build/draft`)).statusCode).toBe(409); // nothing researched yet
    expect((await Promise.all((["company", "people", "signals"] as const).map((f) => call("rep2", "POST", `/accounts/${id}/build/research/${f}`)))).map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect((await call("rep2", "POST", `/accounts/${id}/build/draft`)).statusCode).toBe(200);
    const p = (await call("rep2", "GET", `/accounts/${id}/plan`)).json();
    expect(p.plan.snapshot[0]).toMatchObject({ label: "Fleet", url: "https://ridgeline.example/about" });
    expect(p.plan.research_sources).toHaveLength(1);
    const f = await call("rep2", "POST", `/accounts/${id}/build/fit`);
    expect(f.statusCode).toBe(200);
    const b = f.json();
    expect(cell(b, "Graph AI Suite")).toMatchObject({ status: "open", fit: "strong", found: 2, amount: 0, setByHand: false });
    expect(cell(b, "GraphDB")).toMatchObject({ status: "open", fit: "possible", coveredBy: "Graph AI Suite" });
    expect(cell(b, "Graphwise for Microsoft 365")).toMatchObject({ status: "unknown", found: 0 }); // the quote was invented
    expect(b.plays[0].productId).toBe(cell(b, "Graph AI Suite").productId);
    expect(b.fitStale).toBe(false);
  });

  it("changing what we sell changes the white space at once, but never what a rep set", async () => {
    let b = (await call("rep2", "GET", `/accounts/${id}/build`)).json();
    const ai = cell(b, "Graph AI Suite"), db = cell(b, "GraphDB");
    b = (await call("rep2", "PUT", `/accounts/${id}/build/cell`, { unit: "Freight", productId: db.productId, status: "owned" })).json();
    expect(cell(b, "GraphDB")).toMatchObject({ status: "owned", setByHand: true });
    expect(b.motion).toBe("expand"); // they own something, so this is an expansion
    const profile = (await call("admin", "GET", "/sell-profiles")).json().profiles[0];
    const product = profile.products.find((x: { id: string }) => x.id === ai.productId);
    const { id: pid, key: _key, ...body } = product;
    const url = `/sell-profiles/${profile.id}/products/${pid}`;
    expect((await call("rep2", "PUT", url, { ...body, typicalDeal: 5 })).statusCode).toBe(403);
    expect((await call("admin", "PUT", url, { ...body, typicalDeal: 150000 })).statusCode).toBe(200);
    b = (await call("rep2", "GET", `/accounts/${id}/build`)).json();
    expect(cell(b, "Graph AI Suite").amount).toBe(150000);
    expect(b.fitStale).toBe(true);
    await call("admin", "PUT", url, { ...body, signals: body.signals.slice(0, 2) });
    b = (await call("rep2", "POST", `/accounts/${id}/build/fit`)).json();
    expect(cell(b, "Graph AI Suite")).toMatchObject({ fit: "possible", found: 1 });
    expect(cell(b, "GraphDB")).toMatchObject({ status: "owned", setByHand: true, found: 1 });
    expect((await call("rep2", "PATCH", `/accounts/${id}/build`, { motion: "win" })).json().motion).toBe("win");
  });

  it("another line of business has its own white space on the same account", async () => {
    const v = (await call("admin", "POST", "/sell-profiles", { name: "Services" })).json();
    expect((await call("admin", "POST", `/sell-profiles/${v.id}/products`, { name: "Bad link", signals: [], misfits: [], buyers: [], questions: [], proof: [{ text: "x", url: "javascript:alert(1)" }], typicalDeal: null, active: true })).statusCode).toBe(400);
    expect((await call("admin", "POST", `/sell-profiles/${v.id}/products`, { name: "Training", signals: [{ text: "New team", weight: 2 }], misfits: [], buyers: [], questions: [], proof: [], typicalDeal: 9000, active: true })).statusCode).toBe(200);
    let b = (await call("rep2", "PATCH", `/accounts/${id}/build`, { profileId: v.id })).json();
    expect(b).toMatchObject({ profile: { name: "Services" }, cells: [], fitStale: true });
    const graphwise = b.profiles.find((p: { name: string }) => p.name === "Graphwise").id;
    b = (await call("rep2", "PATCH", `/accounts/${id}/build`, { profileId: graphwise })).json();
    expect(cell(b, "GraphDB").status).toBe("owned");
  });

  it("keeps pasted LinkedIn notes, and clears them when emptied", async () => {
    expect((await call("rep2", "PUT", `/accounts/${id}/build/notes`, { notes: "Ana posted about Copilot" })).json()).toMatchObject({ pasted: "Ana posted about Copilot", fitStale: true });
    expect((await call("rep2", "PUT", `/accounts/${id}/build/notes`, { notes: " " })).json().pasted).toBe("");
  });
});

describe("the guided plan", () => {
  type G = { bets: { id: string; unit: string; label: string; stage: string; person: string | null; statement: string; reasons: { url: string }[]; approach: { tailored: boolean; opener: string; people: { name: string }[] }; touches: { id: string; canUndo: boolean }[]; said: { confirmed: boolean }[]; changed: { headline: string } | null; next: { ask: string } | null; deal: { id: string } | null }[]; learned: { found: { text: string; url: string }[]; missing: string[] }; chosenId: string | null; move: { step: string }; openDeals: { id: string }[]; parkedAt: string | null };
  const call = async (user: keyof Seed["users"], method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) => app.inject({ method, url, headers: await as(user), ...(payload ? { payload } : {}) });
  let id = "", bet = "";
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  beforeAll(async () => { await admin.connect(); });
  afterAll(async () => { await admin.end(); });
  const g = async (): Promise<G> => (await call("rep2", "GET", `/accounts/${id}/guide`)).json();
  const freight = (x: G) => x.bets.find((b) => b.unit === "Freight")!;

  it("starts cold with one move: learn", async () => {
    id = (await call("rep2", "POST", "/accounts/from-website", { website: "https://cold-freight.example" })).json().id;
    expect(await g()).toMatchObject({ bets: [], move: { step: "learn" }, learned: null, claude: true, canEdit: true });
    expect((await call("rep2", "POST", `/accounts/${id}/guide/suggest`)).statusCode).not.toBe(500);
    for (const f of ["company", "people", "signals"]) await call("rep2", "POST", `/accounts/${id}/build/research/${f}`);
    expect((await call("rep2", "POST", `/accounts/${id}/guide/learn`)).statusCode).toBe(200);
    const x = await g();
    expect(x.learned.found.map((f) => f.text)).toEqual(["Freight is hiring an ontologist."]); // the invented one is gone
    expect(x.learned.missing).toEqual(["Who pays for data platforms"]);
  });

  it("suggests only bets with a real sentence behind them, and labels them itself", async () => {
    const r = await call("rep2", "POST", `/accounts/${id}/guide/suggest`);
    expect(r.statusCode).toBe(200);
    const x: G = r.json();
    expect(x.bets.map((b) => b.unit)).toEqual(["Freight"]);
    expect(freight(x)).toMatchObject({ label: "go", stage: "hunch", reasons: [{ url: "https://ridgeline.example/about" }] });
    bet = freight(x).id;
    expect((await call("rep2", "PATCH", `/accounts/${id}/guide`, { chosen: bet })).json()).toMatchObject({ chosenId: bet, move: { step: "get_in" } });
  });

  it("plans the way in with people it can trace, and flags a number nobody gave it", async () => {
    const x: G = (await call("rep2", "POST", `/accounts/${id}/guide/bets/${bet}/approach`)).json();
    expect(freight(x).approach).toMatchObject({ tailored: true, people: [{ name: "Ana Ruiz" }] });
    expect(freight(x).approach.people).toHaveLength(1);
    const mail = (await call("rep2", "POST", `/accounts/${id}/guide/bets/${bet}/email`, { kind: "first", person: "Ana Ruiz" })).json();
    expect(mail).toMatchObject({ subject: "Your ontologist role", unsourced: ["45%"], to: { name: "Ana Ruiz" } });
  });

  it("keeps track of what was sent, and lets it be undone", async () => {
    const tally = async () => Number((await admin.query("SELECT count(*) FROM build_block_outcomes WHERE account_id = $1", [id])).rows[0].count);
    const x: G = (await call("rep2", "POST", `/accounts/${id}/guide/bets/${bet}/touches`, { kind: "sent", person: "Ana Ruiz" })).json();
    expect(x).toMatchObject({ move: { step: "get_in", due: false } });
    expect(await tally()).toBe(1);
    expect((await call("rep2", "DELETE", `/accounts/${id}/guide/touches/${freight(x).touches[0]!.id}`)).statusCode).toBe(200);
    expect(await tally()).toBe(0);
    expect(freight(await g()).touches).toEqual([]);
  });

  it("a reply makes a bet Heard, never Confirmed, and reaches the deal as something to confirm", async () => {
    expect((await call("rep2", "POST", `/accounts/${id}/guide/bets/${bet}/touches`, { kind: "replied", person: "Ana Ruiz", outcome: "talked" })).statusCode).toBe(400); // what did they say?
    let x: G = (await call("rep2", "POST", `/accounts/${id}/guide/bets/${bet}/touches`, { kind: "replied", person: "Ana Ruiz", outcome: "talked", note: "They match terms by hand in spreadsheets." })).json();
    expect(freight(x)).toMatchObject({ stage: "heard", said: [{ confirmed: false }], changed: { headline: "The hunch was half right" }, next: { ask: "Is that worth fixing this year?" } });
    expect(x.move.step).toBe("prove");
    const deal = (await admin.query("INSERT INTO deals (tenant_id, account_id, owner_id, name, stage, amount) SELECT tenant_id, id, owner_id, 'Freight graph', 'discovery', 50000 FROM accounts WHERE id = $1 RETURNING id", [id])).rows[0].id;
    x = (await call("rep2", "PATCH", `/accounts/${id}/guide/bets/${bet}`, { dealId: deal })).json();
    expect(freight(x)).toMatchObject({ stage: "heard", deal: { id: deal } });
    expect((await admin.query("SELECT DISTINCT status, source_type FROM evidence WHERE deal_id = $1", [deal])).rows).toEqual([{ status: "claimed", source_type: "rep_entry" }]);
    expect((await call("rep2", "DELETE", `/accounts/${id}/guide/touches/${freight(x).touches[0]!.id}`)).statusCode).toBe(409);
  });

  it("keeps the bet you're working on when it looks for others, and doesn't bring back a dropped one", async () => {
    let x: G = (await call("rep2", "POST", `/accounts/${id}/guide/bets`, { unit: "Rail", statement: "They may want this too." })).json();
    expect(x.bets.map((b) => b.unit)).toEqual(["Freight", "Rail"]);
    expect((await call("rep2", "POST", `/accounts/${id}/guide/bets`, { unit: "Rail", statement: "Again" })).statusCode).toBe(409);
    await call("rep2", "PATCH", `/accounts/${id}/guide/bets/${x.bets[1]!.id}`, { dropped: true });
    x = (await call("rep2", "POST", `/accounts/${id}/guide/suggest`)).json();
    expect(x.bets.map((b) => [b.unit, b.id])).toEqual([["Freight", bet]]);
  });

  it("runs one thread from an open square to a play, a deal and something they own", async () => {
    type M = { headline: string; totals: { owned: number; deals: number; open: number }; cells: { unit: string; product: string; status: string; amount: number; playId: string | null; deal: { id: string } | null }[]; unplaced: { name: string }[]; canEdit: boolean };
    type P = G & { plays: string[]; goal: { now: number; total: number; target: number; short: number }; ideas: { unit: string; product: string }[]; bets: { id: string; unit: string; title: string; amount: number | null; amountFrom: string; date: string; pencilled: boolean; deal: { id: string } | null; moves: { text: string; from: string }[] }[] };
    const map = async (): Promise<M> => (await call("rep2", "GET", `/accounts/${id}/map`)).json(), at = async () => (await map()).cells.find((c) => c.unit === "Yard")!;
    const headers = await as("rep2"), put = (body: object) => app.inject({ method: "PUT", url: `/accounts/${id}/map/square`, headers, payload: body });
    expect((await put({ unit: "Yard", productId: null, product: "Gate cameras", status: "open", amount: 80000 })).statusCode).toBe(200);
    expect(await at()).toMatchObject({ status: "open", amount: 80000, playId: null });
    let x = (await call("rep2", "GET", `/accounts/${id}/guide`)).json() as P;
    expect(x.ideas).toContainEqual(expect.objectContaining({ unit: "Yard", product: "Gate cameras" }));
    await admin.query("UPDATE white_space SET reasons = $2 WHERE account_id = $1 AND business_unit = 'Yard'", [id, JSON.stringify([{ signalId: "s1", quote: "Gate waits doubled this year", url: null, title: "News" }])]);
    x = (await call("rep2", "POST", `/accounts/${id}/guide/bets`, { unit: "Yard", product: "Gate cameras", statement: "Trucks queue at the gate." })).json();
    expect((x.bets.find((b) => b.unit === "Yard") as unknown as { reasons: object[] }).reasons).toEqual([{ text: "Gate waits doubled this year", quote: "Gate waits doubled this year", url: null, title: "News" }]);
    const yard = () => x.bets.find((b) => b.unit === "Yard")!, play = yard().id;
    expect(yard()).toMatchObject({ title: "Gate cameras, Yard", amount: 80000, amountFrom: "square", pencilled: true });
    expect(yard().moves.map((m) => m.from)).toEqual(["auto", "auto", "auto", "auto"]);
    // The same team can have a second play for something else.
    expect((await call("rep2", "POST", `/accounts/${id}/guide/bets`, { unit: "Yard", product: "Gate cameras", statement: "Again" })).statusCode).toBe(409);
    x = (await call("rep2", "PATCH", `/accounts/${id}/guide/bets/${play}`, { amount: 90000, date: "2027-09-01" })).json();
    expect(yard()).toMatchObject({ amount: 90000, amountFrom: "you", date: "2027-09-01", pencilled: false });
    x = (await call("rep2", "PATCH", `/accounts/${id}/guide`, { goal: 500000 })).json();
    expect(x.goal).toMatchObject({ target: 500000, short: 500000 - x.goal.total });
    // A dated move is a promise, so it's in the Monday review too.
    const due = "2027-02-01";
    expect((await call("rep2", "POST", "/promises", { betId: play, text: "Visit the west gate", due })).statusCode).toBe(201);
    x = (await call("rep2", "GET", `/accounts/${id}/guide`)).json();
    expect(yard().moves).toContainEqual(expect.objectContaining({ text: "Visit the west gate", from: "yours" }));
    expect((await call("rep1", "POST", "/promises", { betId: play, text: "Not theirs to add", due })).statusCode).toBe(404);
    const deal = (await admin.query("INSERT INTO deals (tenant_id, account_id, owner_id, name, stage, amount, close_date) SELECT tenant_id, id, owner_id, 'Gate cameras', 'discovery', 75000, '2027-08-15' FROM accounts WHERE id = $1 RETURNING id", [id])).rows[0].id;
    x = (await call("rep2", "PATCH", `/accounts/${id}/guide/bets/${play}`, { dealId: deal })).json();
    expect(yard()).toMatchObject({ amount: 75000, amountFrom: "deal", date: "2027-08-15", deal: { id: deal } });
    expect(await at()).toMatchObject({ status: "in_pipeline", amount: 75000, playId: play, deal: { id: deal } });
    expect((await call("rep2", "GET", `/deals/${deal}/company`)).json().plays).toContainEqual({ id: play, dealId: deal });
    // Research can't take a deal off its square, and closing the deal anywhere settles it.
    await admin.query("UPDATE deals SET is_closed = true WHERE id = $1", [deal]);
    expect(await at()).toMatchObject({ status: "open", deal: null });
    await admin.query("UPDATE deals SET is_closed = false WHERE id = $1", [deal]);
    expect(await at()).toMatchObject({ status: "in_pipeline" });
    await admin.query("UPDATE deals SET is_closed = true, is_won = true WHERE id = $1", [deal]);
    expect(await at()).toMatchObject({ status: "owned", amount: 75000 });
    x = (await call("rep2", "GET", `/accounts/${id}/guide`)).json();
    expect(x.plays).not.toContain(play);
    expect((await call("rep1", "GET", `/accounts/${id}/map`)).statusCode).toBe(404);
    expect((await app.inject({ method: "PUT", url: `/accounts/${id}/map/square`, headers: await as("rep1"), payload: { unit: "Yard", productId: null, product: "Gate cameras", status: "open", amount: 1 } })).statusCode).toBe(404);
    await call("rep2", "PATCH", `/accounts/${id}/guide/bets/${play}`, { dropped: true });
    await admin.query("DELETE FROM promises WHERE bet_id = $1", [play]);
  });

  it("nobody else can read or change it", async () => {
    expect((await call("rep1", "GET", `/accounts/${id}/guide`)).statusCode).toBe(404);
    for (const [m, u, p] of [["PATCH", "", { parked: true }], ["POST", "/learn", {}], ["POST", "/suggest", {}], ["POST", "/bets", { unit: "X", statement: "Y" }], ["PATCH", `/bets/${bet}`, { statement: "Z" }], ["POST", `/bets/${bet}/approach`, {}],
      ["POST", `/bets/${bet}/touches`, { kind: "sent" }], ["POST", `/bets/${bet}/email`, { kind: "first" }]] as const) expect([u, (await call("rep1", m, `/accounts/${id}/guide${u}`, p)).statusCode]).toEqual([u, 404]);
  });

  it("parks an account until something changes there, and working it brings it back", async () => {
    expect((await call("rep2", "PATCH", `/accounts/${id}/guide`, { parked: true })).json()).toMatchObject({ parkedAt: expect.any(String), move: { urgency: 0, due: false } });
    await call("rep2", "POST", `/accounts/${id}/guide/bets/${bet}/touches`, { kind: "sent", person: "Ana Ruiz" });
    expect((await g()).parkedAt).toBeNull();
  });
});

describe("methodology modules", () => {
  it("licensed modules are off by default and need a license reference; only admins can change them", async () => {
    const mods = (await app.inject({ url: "/modules", headers: await as("rep1") })).json();
    expect(mods.find((m: { key: string }) => m.key === "gap_selling")).toMatchObject({ tier: "licensed", enabled: false, rightsHolder: "A Sales Growth Company" });
    expect(mods.find((m: { key: string }) => m.key === "meddpicc").enabled).toBe(true);
    const put = (user: keyof Seed["users"], payload: object) => as(user).then((headers) => app.inject({ method: "PUT", url: "/admin/modules/gap_selling", headers, payload }));
    expect((await put("rep1", { enabled: true, licenseRef: "ASG-1" })).statusCode).toBe(403);
    expect((await put("admin", { enabled: true })).statusCode).toBe(422);
    expect((await put("admin", { enabled: true, licenseRef: "ASG-2027-001" })).statusCode).toBe(200);
    const core = await as("admin").then((headers) => app.inject({ method: "PUT", url: "/admin/modules/deal_truth", headers, payload: { enabled: false } }));
    expect(core.statusCode).toBe(400);
  });

  it("the Deal Room scores only enabled methodologies, including Gap Selling from the account plan once licensed", async () => {
    const room = (await app.inject({ url: `/deals/${s.deals.rep1}`, headers: await as("rep1") })).json();
    const keys = room.methodologies.map((m: { key: string }) => m.key);
    expect(keys).toEqual(expect.arrayContaining(["gap_selling", "meddpicc", "bant", "problem_to_outcome"]));
    expect(keys).not.toContain("spiced");
    const gap = room.methodologies.find((m: { key: string }) => m.key === "gap_selling");
    expect(gap.elements.find((e: { element: string }) => e.element === "Current state").score).toBe(100);
  });
});

describe("proposal content from the account plan", () => {
  it("builds every proposal section from the plan, with sourcing per section", async () => {
    const accountId = (await app.inject({ url: "/accounts", headers: await as("rep1") })).json().find((a: { name: string }) => a.name === "Ridgeline").id;
    const c = (await app.inject({ url: `/accounts/${accountId}/proposal-content`, headers: await as("rep1") })).json();
    expect(c.preparedFor).toEqual([{ name: "Marcus Lee", title: "CFO" }]);
    expect(c.currentState).toEqual({ status: "needs_buyer", content: "Spreadsheets in 11 depots" });
    expect(c.financialImpact.content.price).toBe(100000);
    expect(c.mutualActionPlan.content).toHaveLength(3);
  });
});

describe("team forecast", () => {
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query("INSERT INTO quotas (tenant_id, user_id, fiscal_year, fiscal_quarter, amount) VALUES ($1, $2, 2027, 1, 50000)", [s.tenantA, s.users.rep2]);
    for (const day of ["2027-01-04", "2027-01-05"]) {
      await admin.query("INSERT INTO activities (tenant_id, owner_id, deal_id, kind, occurred_at) VALUES ($1, $2, $3, 'call', $4)", [s.tenantA, s.users.rep2, s.deals.rep2, day]);
    }
    await admin.end();
  });

  it("is for managers only, and a manager sees only their own line", async () => {
    expect((await app.inject({ url: "/forecast/team", headers: await as("rep1") })).statusCode).toBe(403);
    expect((await app.inject({ url: `/forecast/team?managerId=${s.users.mgr2}`, headers: await as("mgr1") })).statusCode).toBe(404);
  });

  it("opens on the whole company for an admin, who has no team of their own and can't submit its call", async () => {
    const [vp, t] = await Promise.all((["vp", "admin"] as const).map(async (u) => (await app.inject({ url: "/forecast/team", headers: await as(u) })).json()));
    expect(t.manager).toEqual(vp.manager);
    expect(t.reports.length).toBe(vp.reports.length);
    expect(t.totals).toEqual(vp.totals);
    expect(t).toMatchObject({ isMe: false, canSubmit: false });
  });

  it("rolls up each rep's call, the CRM, the evidence, quota and Volume", async () => {
    const t = (await app.inject({ url: "/forecast/team", headers: await as("mgr1") })).json();
    expect(t.reports.map((r: { user: { name: string } }) => r.user.name)).toEqual(expect.arrayContaining(["rep1", "rep2"]));
    expect(t.reports.map((r: { user: { name: string } }) => r.user.name)).not.toContain("rep3");
    const rep2 = t.reports.find((r: { user: { id: string } }) => r.user.id === s.users.rep2);
    expect(rep2.call.commit).toBe(80000);
    expect(rep2.quota).toBe(50000);
    expect(rep2.volume.coverage).toBe(2);
    expect(rep2.volume.unbackedDeals).toBe(0);
    expect(rep2.activities).toBe(2);
    expect(t.totals.submitted).toBe(1);
    expect(t.totals.teamCommitTotal).toBe(80000);
    expect(t.canSubmit).toBe(true);
  });

  it("a manager can call above the team only with a reason, for direct reports only, and the call locks", async () => {
    const headers = await as("mgr1");
    const post = (payload: object) => app.inject({ method: "POST", url: "/forecast/team-submissions", headers, payload });
    const call = { worst: 60000, commit: 100000, best: 200000, perRep: { [s.users.rep2]: 100000 } };
    const blocked = await post(call);
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().problems.join(" ")).toContain("$20,000 above your team's own commits");
    expect((await post({ ...call, perRep: { [s.users.rep3]: 100000 } })).statusCode).toBe(400);
    expect((await post({ ...call, note: "rep2's buyer confirmed the order form date with me" })).statusCode).toBe(201);
    expect((await post({ ...call, note: "again" })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/forecast/team-submissions", headers: await as("rep1"), payload: call })).statusCode).toBe(403);
  });

  it("the VP sees each manager's team call and the teams under them", async () => {
    const t = (await app.inject({ url: "/forecast/team", headers: await as("vp") })).json();
    const mgr1 = t.reports.find((r: { user: { id: string } }) => r.user.id === s.users.mgr1);
    expect(mgr1.isManager).toBe(true);
    expect(mgr1.call.commit).toBe(100000);
    expect(mgr1.quota).toBe(50000);
    const drill = (await app.inject({ url: `/forecast/team?managerId=${s.users.mgr1}`, headers: await as("vp") })).json();
    expect(drill.myCalls[0].commit).toBe(100000);
    expect(drill.canSubmit).toBe(false);
  });

  it("the database itself stops reps from submitting team calls or setting quotas", async () => {
    const ctx = { tenantId: s.tenantA, userId: s.users.rep1 };
    await expect(withContext(pool, ctx, (db) => db.query(
      `INSERT INTO forecast_submissions (tenant_id, user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week, worst_case, commit_amount, best_case, crm_numbers, evidence_numbers, deal_snapshot)
       VALUES ($1, $2, 'team', 2027, 1, 1, 0, 0, 0, '{}', '{}', '[]')`, [s.tenantA, s.users.rep1]))).rejects.toThrow(/row-level security/);
    await expect(withContext(pool, ctx, (db) => db.query(
      "INSERT INTO quotas (tenant_id, user_id, fiscal_year, fiscal_quarter, amount) VALUES ($1, $2, 2027, 1, 1)", [s.tenantA, s.users.rep1]))).rejects.toThrow(/row-level security/);
  });
});

describe("rep forecast context", () => {
  it("shows the rep's quota, who it rolls up to, their Volume and call accuracy", async () => {
    const f = (await app.inject({ url: "/forecast/current", headers: await as("rep2") })).json();
    expect(f.quota).toBe(50000);
    expect(f.rollsUpTo).toBe("mgr1");
    expect(f.volume.coverage).toBe(2);
    expect(f.volume.unbackedDeals).toBe(0);
    expect(f.accuracy.label).toBe("No history yet");
    expect(f.recentActivities[s.deals.rep2]).toBe(2);
  });
});

describe("today", () => {
  let meetingId = "";
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    meetingId = (await admin.query("INSERT INTO activities (tenant_id, owner_id, deal_id, kind, subject, occurred_at) VALUES ($1,$2,$3,'meeting','Proposal review','2027-01-06T17:00:00Z') RETURNING id",
      [s.tenantA, s.users.rep1, s.deals.rep1])).rows[0].id;
    await admin.end();
  });

  it("shows the rep's top actions, today's meetings with a goal, CRM updates and recap drafts", async () => {
    const t = (await app.inject({ url: "/today?tz=America/New_York", headers: await as("rep1") })).json();
    expect(t.dateLabel).toBe("Wednesday, January 6");
    expect(t.actions.length).toBeGreaterThan(0);
    expect(t.actions.length).toBeLessThanOrEqual(3);
    expect(t.meetings).toHaveLength(1);
    expect(t.meetings[0].goal).toBeTruthy();
    expect(t.crmUpdates.map((u: { proposed: string }) => u.proposed)).toEqual(["Send the order form"]);
    expect(t.followUps[0].subject).toBe("Recap: business case");
    expect(t.quarter.checkpoint).toBe(1);
  });

  it("gives a pre-call brief only to people who can see the deal", async () => {
    const b = (await app.inject({ url: `/meetings/${meetingId}/brief`, headers: await as("rep1") })).json();
    expect(b.brief.deal.id).toBe(s.deals.rep1);
    expect(b.brief.questions.length).toBeGreaterThan(0);
    expect((await app.inject({ url: `/meetings/${meetingId}/brief`, headers: await as("rep2") })).statusCode).toBe(404);
  });

  it("only the deal's owner approves CRM updates, and approving changes the deal", async () => {
    const id = (await app.inject({ url: "/today", headers: await as("rep1") })).json().crmUpdates[0].id;
    expect((await app.inject({ method: "POST", url: "/crm-updates/approve", headers: await as("mgr1"), payload: { ids: [id] } })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/crm-updates/approve", headers: await as("rep1"), payload: { ids: [id] } })).json()).toEqual({ approved: 1 });
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    expect((await admin.query("SELECT next_step FROM deals WHERE id = $1", [s.deals.rep1])).rows[0].next_step).toBe("Send the order form");
    await admin.end();
    expect((await app.inject({ url: "/today", headers: await as("rep1") })).json().crmUpdates).toHaveLength(0);
  });

  it("the rep edits and marks the recap sent; their manager can read it but not change it", async () => {
    const id = (await app.inject({ url: "/today", headers: await as("rep1") })).json().followUps[0].id;
    expect((await app.inject({ url: `/follow-ups/${id}`, headers: await as("mgr1") })).json().mine).toBe(false);
    expect((await app.inject({ method: "PATCH", url: `/follow-ups/${id}`, headers: await as("mgr1"), payload: { status: "sent" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "PATCH", url: `/follow-ups/${id}`, headers: await as("rep1"), payload: { body: "Marcus, thanks again.", status: "sent" } })).json().status).toBe("sent");
    expect((await app.inject({ url: "/today", headers: await as("rep1") })).json().followUps).toHaveLength(0);
  });
});

describe("momentum: Today v2, build block and team pace", () => {
  let meetingId = "";
  let prospect = "";
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const fy = (await admin.query("SELECT fiscal_year_start_month, sales_cycle_days FROM tenant_settings WHERE tenant_id = $1", [s.tenantA])).rows[0];
    const target = fiscalQuarterOf(new Date(new Date("2027-01-06T15:00:00Z").getTime() + fy.sales_cycle_days * 86_400_000), fy.fiscal_year_start_month);
    for (const u of [s.users.rep1, s.users.rep2, s.users.rep3]) {
      await admin.query("INSERT INTO quotas (tenant_id, user_id, fiscal_year, fiscal_quarter, amount) VALUES ($1,$2,$3,$4,400000) ON CONFLICT DO NOTHING",
        [s.tenantA, u, target.fiscalYear, target.quarter]);
    }
    meetingId = (await admin.query("INSERT INTO activities (tenant_id, owner_id, deal_id, kind, subject, occurred_at) VALUES ($1,$2,$3,'meeting','Discovery','2027-01-06T13:00:00Z') RETURNING id",
      [s.tenantA, s.users.rep1, s.deals.rep1])).rows[0].id;
    prospect = (await admin.query("INSERT INTO accounts (tenant_id, name, owner_id) VALUES ($1,'Larkspur Logistics',$2) RETURNING id", [s.tenantA, s.users.rep1])).rows[0].id;
    await admin.query("INSERT INTO account_signals (tenant_id, account_id, source, kind, headline, suggested_opener, occurred_at) VALUES ($1,$2,'linkedin','person_move','New VP of Sales','Congrats on the move.','2027-01-04T12:00:00Z')",
      [s.tenantA, prospect]);
    await admin.end();
  });

  it("Today carries the dial, streak, runway, leader tip and a dollar value on each move", async () => {
    const t = (await app.inject({ url: "/today?tz=America/New_York", headers: await as("rep1") })).json();
    expect(t.momentum.dial).toHaveProperty("evidenceBacked");
    expect(t.momentum.streak.week).toHaveLength(5);
    expect(t.momentum.runway.weeklyGoal).toBeGreaterThanOrEqual(0);
    expect(t.momentum.tip.tip).toBeTruthy();
    for (const a of t.actions) expect(typeof a.worth).toBe("number");
    expect(t.meetings.find((m: { id: string }) => m.id === meetingId)).toMatchObject({ ended: true, debrief: null });
  });

  it("a move outcome saves the rep's claim, never a verified answer, and only on the rep's own deal", async () => {
    const payload = { dealId: s.deals.rep1, actionKind: "close_gap", questionKey: "why_now", outcome: "answered", worth: 5000 };
    expect((await app.inject({ method: "POST", url: "/moves/outcome", headers: await as("rep2"), payload })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/moves/outcome", headers: await as("rep1"), payload })).statusCode).toBe(201);
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const ev = (await admin.query("SELECT status, created_by FROM evidence WHERE deal_id = $1 AND question_key = 'why_now' ORDER BY created_at DESC LIMIT 1", [s.deals.rep1])).rows[0];
    await admin.end();
    expect(ev).toEqual({ status: "claimed", created_by: "user" });
    expect((await app.inject({ url: "/today", headers: await as("rep1") })).json().momentum.movedToday).toBe(5000);
  });

  it("a meeting gets one debrief, from its owner", async () => {
    const payload = { outcome: "yes", questionKey: "decider" };
    expect((await app.inject({ method: "POST", url: `/meetings/${meetingId}/debrief`, headers: await as("rep2"), payload })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/meetings/${meetingId}/debrief`, headers: await as("rep1"), payload })).statusCode).toBe(201);
    expect((await app.inject({ method: "POST", url: `/meetings/${meetingId}/debrief`, headers: await as("rep1"), payload })).statusCode).toBe(409);
  });

  it("one note after a call is sorted, checked, and saved together", async () => {
    const id = s.deals.rep1, post = async (who: string, path: string, payload: object) => app.inject({ method: "POST", url: `/deals/${id}/${path}`, headers: await as(who), payload });
    expect((await post("rep2", "sort", { note: "Marcus said legal takes a month" })).statusCode).toBe(404);
    const r = (await post("rep1", "sort", { note: "Marcus Webb said legal takes about a month, so January 29 is the real date. I'll send the security answers by Friday.", today: "2027-01-06" })).json();
    expect(r).toMatchObject({ closeDate: "2027-01-29", promises: [{ text: "Send the security answers", buyer: null, due: "2027-01-08" }] });
    expect(r.points[0]).toMatchObject({ who: "Marcus Webb", questionKey: "process" });

    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const second = (await admin.query("INSERT INTO activities (tenant_id, owner_id, deal_id, kind, subject, occurred_at) VALUES ($1,$2,$3,'meeting','Legal call','2027-01-05T17:00:00Z') RETURNING id", [s.tenantA, s.users.rep1, id])).rows[0].id;
    const was = (await admin.query("SELECT close_date::text AS d, next_step FROM deals WHERE id = $1", [id])).rows[0];
    const body = { meetingId: second, points: [{ questionKey: "process", summary: "Legal takes about a month", who: "Marcus Webb" }], closeDate: "2027-01-29", nextStep: "Send the security answers, by Jan 8", promises: [{ text: "Send the security answers", due: "2027-01-08" }] };
    // A leader can see the deal, but its date and next step are the owner's. Nothing else is saved either.
    expect((await post("mgr1", "after", body)).statusCode).toBe(403);
    expect((await admin.query("SELECT 1 FROM promises WHERE deal_id = $1 AND text = 'Send the security answers'", [id])).rowCount).toBe(0);
    expect((await post("rep1", "after", { ...body, promises: [{ text: "Send the security answers", due: "2026-01-08" }] })).statusCode).toBe(400);
    expect((await post("rep1", "after", body)).json()).toMatchObject({ saved: { points: 1, promises: 1, people: 0, changed: ["next_step", "close_date"] }, heardFrom: "Marcus Webb" });
    expect((await admin.query("SELECT close_date::text AS d, next_step FROM deals WHERE id = $1", [id])).rows[0]).toEqual({ d: "2027-01-29", next_step: "Send the security answers, by Jan 8" });
    expect((await admin.query("SELECT status, speaker FROM evidence WHERE deal_id = $1 AND summary = 'Legal takes about a month'", [id])).rows).toEqual([{ status: "claimed", speaker: "Marcus Webb" }]);
    expect((await admin.query("SELECT 1 FROM meeting_debriefs WHERE activity_id = $1", [second])).rowCount).toBe(1);
    expect((await app.inject({ url: `/meetings/${second}/brief`, headers: await as("rep1") })).json().meeting.done).toBeTruthy();
    await admin.query("DELETE FROM meeting_debriefs WHERE activity_id = $1", [second]); await admin.query("DELETE FROM activities WHERE id = $1", [second]);
    await admin.query("DELETE FROM promises WHERE deal_id = $1 AND text = 'Send the security answers'", [id]); await admin.query("DELETE FROM evidence WHERE deal_id = $1 AND summary = 'Legal takes about a month'", [id]);
    await admin.query("DELETE FROM crm_update_proposals WHERE deal_id = $1 AND proposed_value = ANY($2)", [id, ["2027-01-29", "Send the security answers, by Jan 8"]]);
    await admin.query("UPDATE deals SET close_date = $2, next_step = $3 WHERE id = $1", [id, was.d, was.next_step]);
    await admin.end();
  });

  it("Claude's sort is kept to what the note says, and a photo becomes text to check", async () => {
    const id = s.deals.rep1, headers = await as("rep1");
    const r = (await app.inject({ method: "POST", url: `/deals/${id}/sort`, headers, payload: { note: "Helen Park, CFO, joined. Helen signs off." } })).json();
    expect(r).toMatchObject({ by: "claude", points: [{ questionKey: "decider", summary: "Helen signs off", who: "Helen Park" }] });
    expect(JSON.stringify(r)).not.toContain("900K");
    const photo = { type: "image/jpeg", data: "A".repeat(200) };
    expect((await app.inject({ method: "POST", url: `/deals/${id}/read-photo`, headers, payload: photo })).json()).toEqual({ text: "Legal needs a month" });
    expect((await app.inject({ method: "POST", url: `/deals/${id}/read-photo`, headers: await as("rep2"), payload: photo })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/deals/${id}/read-photo`, headers, payload: { ...photo, type: "image/svg+xml" } })).statusCode).toBe(400);
  });

  it("the build block lists the rep's own prospects with a reason to talk, and drops one once it's worked", async () => {
    const b = (await app.inject({ url: "/build-block", headers: await as("rep1") })).json();
    expect(b.accounts.map((a: { name: string }) => a.name)).toContain("Larkspur Logistics");
    expect((await app.inject({ url: "/build-block", headers: await as("rep2") })).json().accounts).toHaveLength(0);
    const signalId = b.accounts.find((a: { name: string }) => a.name === "Larkspur Logistics").signalId;
    expect((await app.inject({ method: "POST", url: "/build-block/outcome", headers: await as("rep2"), payload: { accountId: prospect, signalId, outcome: "booked" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/build-block/outcome", headers: await as("rep1"), payload: { accountId: prospect, signalId, outcome: "booked" } })).statusCode).toBe(201);
    expect((await app.inject({ url: "/build-block", headers: await as("rep1") })).json().accounts).toHaveLength(0);
  });

  it("the build block opened from an account starts with that account, only for its owner", async () => {
    const f = (await app.inject({ url: `/build-block?account=${prospect}`, headers: await as("rep1") })).json();
    expect(f.focus.accountId).toBe(prospect);
    // The test above already worked this account today, so it is shown as done and not offered again.
    expect(f.accounts.map((a: { accountId: string }) => a.accountId)).not.toContain(prospect);
    const other = (await app.inject({ url: `/build-block?account=${prospect}`, headers: await as("rep2") })).json();
    expect(other.focus).toBeNull();
    expect((await app.inject({ url: "/build-block?account=not-a-uuid", headers: await as("rep1") })).json().focus).toBeNull();
  });

  it("team pace is for managers, and each manager sees only their own reps", async () => {
    expect((await app.inject({ url: "/team-pace", headers: await as("rep1") })).statusCode).toBe(403);
    const t = (await app.inject({ url: "/team-pace", headers: await as("mgr1") })).json();
    const names = t.reps.map((r: { name: string }) => r.name).sort();
    expect(names).toEqual(["rep1", "rep2"]);
    expect(t.reps[0]).toHaveProperty("label");
    expect(t.team.reps).toBe(2);
    // The VP sees across managers; rep3 (mgr2's team) was deactivated earlier, so drops off.
    expect((await app.inject({ url: "/team-pace", headers: await as("vp") })).json().reps.map((r: { name: string }) => r.name).sort()).toEqual(["rep1", "rep2"]);
    expect((await app.inject({ url: "/team-pace", headers: await as("mgr2") })).json().reps).toHaveLength(0);
  });
});

describe("account cockpit, mutual plan, SE Workbench and customers", () => {
  let acct = "", step = "", init = "", seUser = "", csmUser = "", req = "", item = "";
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    acct = (await admin.query("INSERT INTO accounts (tenant_id, name, owner_id) VALUES ($1,'Cockpit Co',$2) RETURNING id", [s.tenantA, s.users.rep1])).rows[0].id;
    await admin.query("UPDATE deals SET account_id = $1 WHERE id = $2", [acct, s.deals.rep1]);
    const plan = (await admin.query("INSERT INTO account_plans (tenant_id, account_id, priority_text, priority_source, snapshot) VALUES ($1,$2,'Cut re-routing time','call','[{\"label\":\"Fleet\",\"value\":\"2,300 trucks\"}]') RETURNING id", [s.tenantA, acct])).rows[0].id;
    await admin.query("INSERT INTO plan_stakeholders (tenant_id, plan_id, name, title, source, confirmed_role) VALUES ($1,$2,'Marcus Lee','CFO','rep','economic_buyer'), ($1,$2,'Kevin Wu','CIO, joined Oct','rep',NULL)", [s.tenantA, plan]);
    init = (await admin.query("INSERT INTO account_initiatives (tenant_id, account_id, title, outside_quote, outside_source, status) VALUES ($1,$2,'One data platform','One platform in 2027.','CIO · LinkedIn','ask') RETURNING id", [s.tenantA, acct])).rows[0].id;
    step = (await admin.query("INSERT INTO mutual_plan_steps (tenant_id, account_id, text, due_date) VALUES ($1,$2,'Proposal review','2027-01-20') RETURNING id", [s.tenantA, acct])).rows[0].id;
    await admin.query("INSERT INTO white_space (tenant_id, account_id, business_unit, product, status, amount) VALUES ($1,$2,'Regional','Routing','open',120000)", [s.tenantA, acct]);
    seUser = (await admin.query("INSERT INTO users (tenant_id, email, name, role, manager_id, sso_subject) VALUES ($1,'se@example.com','se1','se',$2,'x') RETURNING id", [s.tenantA, s.users.vp])).rows[0].id;
    csmUser = (await admin.query("INSERT INTO users (tenant_id, email, name, role, manager_id, sso_subject) VALUES ($1,'csm@example.com','csm1','csm',$2,'y') RETURNING id", [s.tenantA, s.users.vp])).rows[0].id;
    await admin.query("UPDATE users SET sso_subject = 'sso-' || id::text WHERE id IN ($1, $2)", [seUser, csmUser]);
    await admin.query("INSERT INTO deal_team (tenant_id, deal_id, user_id, role) VALUES ($1,$2,$3,'se')", [s.tenantA, s.deals.rep1, seUser]);
    req = (await admin.query("INSERT INTO se_requests (tenant_id, deal_id, kind, ask) VALUES ($1,$2,'security','Security answers') RETURNING id", [s.tenantA, s.deals.rep1])).rows[0].id;
    item = (await admin.query("INSERT INTO tech_win_items (tenant_id, deal_id, key, label, status) VALUES ($1,$2,'criteria','Success criteria agreed','claimed') RETURNING id", [s.tenantA, s.deals.rep1])).rows[0].id;
    await admin.query("INSERT INTO customer_profiles (tenant_id, account_id, arr, csm_id, renewal_call) VALUES ($1,$2,240000,$3,240000)", [s.tenantA, acct, csmUser]);
    await admin.query("INSERT INTO customer_promises (tenant_id, account_id, promise, source, status, amount_at_risk) VALUES ($1,$2,'EMEA live','Kickoff','at_risk',60000)", [s.tenantA, acct]);
    await admin.query("INSERT INTO account_team (tenant_id, account_id, user_id, role) VALUES ($1,$2,$3,'csm')", [s.tenantA, acct, csmUser]);
    await admin.end();
  });
  const asId = async (id: string) => ({ authorization: `Bearer ${await token(`sso-${id}`)}` });

  it("the CSM Workbench shows the CSM's own book with each customer's pulse; reps can't open it", async () => {
    const w = (await app.inject({ url: "/csm/workbench", headers: await asId(csmUser) })).json();
    const c = w.customers.find((x: { id: string }) => x.id === acct);
    expect(c.pulse).toBeGreaterThanOrEqual(0);
    expect(c.parts.map((p: { key: string }) => p.key)).toEqual(["value", "sponsor", "usage", "sentiment", "support", "outside"]);
    expect(c.gates.find((g: { key: string }) => g.key === "value").state).toBe("no");   // the one promise is at risk
    expect(w.book.nrrEvidence).toBeLessThan(100);
    expect((await app.inject({ url: "/csm/workbench", headers: await as("rep1") })).statusCode).toBe(403);
    expect((await app.inject({ url: "/csm/workbench", headers: await as("vp") })).json().canPick).toBe(true);
  });

  it("only the CSM and leaders move a renewal on", async () => {
    expect((await app.inject({ method: "POST", url: `/customers/${acct}/renewal-stage`, headers: await as("rep1"), payload: { stage: "discussed" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: `/customers/${acct}/renewal-stage`, headers: await asId(csmUser), payload: { stage: "nonsense" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: `/customers/${acct}/renewal-stage`, headers: await asId(csmUser), payload: { stage: "discussed" } })).json()).toEqual({ ok: true });
    const w = (await app.inject({ url: "/csm/workbench", headers: await asId(csmUser) })).json();
    expect(w.customers.find((x: { id: string }) => x.id === acct).stage).toBe("discussed");
  });

  it("a CRO sees the whole company and a Chief Customer Officer sees every customer", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const cro = (await admin.query("INSERT INTO users (tenant_id, email, name, role, sso_subject) VALUES ($1,'cro@example.com','cro1','cro','c1') RETURNING id", [s.tenantA])).rows[0].id;
    const cco = (await admin.query("INSERT INTO users (tenant_id, email, name, role, sso_subject) VALUES ($1,'cco@example.com','cco1','cco','c2') RETURNING id", [s.tenantA])).rows[0].id;
    await admin.query("UPDATE users SET sso_subject = 'sso-' || id::text WHERE id IN ($1, $2)", [cro, cco]);
    await admin.end();
    const t = (await app.inject({ url: "/home/org", headers: await asId(cro) })).json();
    expect(t.scope).toBe("company");
    expect((await app.inject({ url: "/deals", headers: await asId(cro) })).json().length)
      .toBe((await app.inject({ url: "/deals", headers: await as("vp") })).json().length);
    const w = (await app.inject({ url: "/csm/workbench", headers: await asId(cco) })).json();
    expect(w.canPick).toBe(true);
    expect(w.customers.some((x: { id: string }) => x.id === acct)).toBe(true);
    expect((await app.inject({ method: "POST", url: `/customers/${acct}/renewal-stage`, headers: await asId(cco), payload: { stage: "terms_agreed" } })).statusCode).toBe(200);
    const home = (await app.inject({ url: "/home/customers", headers: await asId(cco) })).json();
    expect(home.book.customers).toBeGreaterThan(0);
    expect(home.team.some((t: { id: string }) => t.id === csmUser)).toBe(true);
    expect(home.book.promisesAtRisk.n).toBeGreaterThanOrEqual(1);
    expect((await app.inject({ url: "/home/customers", headers: await as("rep1") })).statusCode).toBe(403);
    expect((await app.inject({ url: "/home/customers", headers: await asId(csmUser) })).statusCode).toBe(403);
  });

  it("Today for leaders: a manager sees the team, a VP sees the company, a rep gets neither", async () => {
    const t = (await app.inject({ url: "/home/org", headers: await as("mgr1") })).json();
    expect(t.scope).toBe("team");
    expect(t.number.backed).toBeLessThanOrEqual(t.number.call + t.number.won);
    expect(t.gates).toHaveLength(6);
    const c = (await app.inject({ url: "/home/org?period=next", headers: await as("vp") })).json();
    expect(c.scope).toBe("company");
    expect(c.period).toBe("next");
    expect(Array.isArray(c.teams)).toBe(true);
    expect((await app.inject({ url: "/home/org", headers: await as("rep1") })).statusCode).toBe(403);
  });

  it("a leader asks a rep from Today, and the rep's answer comes back", async () => {
    const mgr = await as("mgr1"), rep = await as("rep1"), deal = s.deals.rep1, due = "2027-01-08";
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const was = (await admin.query("SELECT rep_category, close_date::text AS close_date, amount FROM deals WHERE id = $1", [deal])).rows[0];
    await admin.query("UPDATE deals SET rep_category = 'commit', close_date = $2, amount = 990000 WHERE id = $1", [deal, "2027-01-20"]);
    const org = async () => (await app.inject({ url: "/home/org", headers: mgr })).json();
    const mine = async () => (await org()).coach.find((c: { dealId: string }) => c.dealId === deal);
    const c = await mine();
    expect(c).toMatchObject({ repId: s.users.rep1, asked: null });
    expect((await org()).gates.flatMap((g: { deals: { id: string }[] }) => g.deals.map((d) => d.id))).toContain(deal);
    const id = (await app.inject({ method: "POST", url: "/promises", headers: mgr, payload: { ownerId: c.repId, dealId: deal, withId: s.users.mgr1, text: c.task, due } })).json().id;
    expect((await mine()).asked).toEqual({ due, kept: false, answer: null });
    const theirs = (await app.inject({ url: "/promises/mine", headers: rep })).json().find((p: { id: string }) => p.id === id);
    expect(theirs).toMatchObject({ mine: true, askedBy: "mgr1", answer: null });
    const change = (payload: object) => app.inject({ method: "POST", url: `/promises/${id}`, headers: rep, payload });
    expect((await change({ answer: "Marcus signs" })).statusCode).toBe(400);                // an answer closes it
    expect((await change({ kept: true, answer: "Marcus signs, then legal" })).statusCode).toBe(200);
    expect((await mine()).asked).toEqual({ due, kept: true, answer: "Marcus signs, then legal" });
    await admin.query("DELETE FROM promises WHERE id = $1", [id]);
    await admin.query("UPDATE deals SET rep_category = $2, close_date = $3, amount = $4 WHERE id = $1", [deal, was.rep_category, was.close_date, was.amount]);
    await admin.end();
  });

  it("the forecast opens on the call and what buyers back, and coaching counts the buyer's own answers", async () => {
    const mgr = await as("mgr1"), rep = await as("rep1"), get = async (url: string, headers: Record<string, string>) => app.inject({ url, headers });
    const t = (await get("/forecast/open?scope=team", mgr)).json(), n = (await get("/home/org", mgr)).json().number;
    expect([t.call, t.backed, t.won, t.quota]).toEqual([n.call, n.backed, n.won, n.quota]);                                   // the same figures as Today
    const mine = (await get("/forecast/open", rep)).json();
    expect(mine.scope).toBe("mine");
    expect([...mine.ourWord, ...mine.uncalled, ...mine.could].every((d: { mine: boolean }) => d.mine)).toBe(true);
    expect((await get("/forecast/open?scope=team", rep)).statusCode).toBe(403);
    expect((await get(`/forecast/open?scope=team&managerId=${s.users.mgr2}`, mgr)).statusCode).toBe(404);                      // not on this manager's team
    expect((await get("/coaching/grid", rep)).statusCode).toBe(403);

    const grid = async () => (await get("/coaching/grid", mgr)).json().reps;
    const r = (await grid()).find((x: { id: string }) => x.id === s.users.rep1);
    expect((await grid()).some((x: { id: string }) => x.id === s.users.rep3)).toBe(false);
    expect(r.cells).toHaveLength(6);
    expect(r.cells.every((c: { answered: number; of: number }) => c.answered <= c.of && c.of <= r.deals)).toBe(true);
    expect(r.one.asked).toBeNull();
    const due = "2027-01-08", id = (await app.inject({ method: "POST", url: "/promises", headers: mgr, payload: { ownerId: r.id, dealId: r.one.deal.id, withId: s.users.mgr1, text: r.one.task, due } })).json().id;
    expect((await grid()).find((x: { id: string }) => x.id === r.id).one.asked).toEqual({ due, kept: false, answer: null });
    expect((await get("/promises/team", mgr)).json().some((p: { id: string }) => p.id === id)).toBe(true);                    // and it's on the Monday review
    await app.inject({ method: "POST", url: `/promises/${id}`, headers: mgr, payload: { dropped: true } });
  });

  it("the cockpit shows account truth, the thesis, gaps and white space, only to people who can see the account", async () => {
    const c = (await app.inject({ url: `/accounts/${acct}/cockpit`, headers: await as("rep1") })).json();
    expect(c.cockpit.truth).toBeGreaterThanOrEqual(0);
    expect(c.cockpit.thesis.map((t: { id: string }) => t.id)).toEqual(["date", "goal", "cost", "champ", "signs", "expand"]);
    expect(c.cockpit.gaps.some((g: { title: string }) => g.title.startsWith("Kevin Wu"))).toBe(true);
    expect(c.whiteSpace.cells[0]).toMatchObject({ unit: "Regional", amount: 120000 });
    expect((await app.inject({ url: `/accounts/${acct}/cockpit`, headers: await as("rep2") })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/accounts/${acct}/initiatives/${init}/ask`, headers: await as("rep2") })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/accounts/${acct}/initiatives/${init}/ask`, headers: await as("rep1") })).statusCode).toBe(200);
  });

  it("every account opens on the cockpit, with or without a plan, and the list shows account truth", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const bare = (await admin.query("INSERT INTO accounts (tenant_id, name, owner_id) VALUES ($1,'No Plan Inc',$2) RETURNING id", [s.tenantA, s.users.rep1])).rows[0].id;
    await admin.end();
    const c = (await app.inject({ url: `/accounts/${bare}/cockpit`, headers: await as("rep1") })).json();
    expect(c.plan).toBeNull();
    expect(c.cockpit.truth).toBe(0);
    const list = (await app.inject({ url: "/accounts/overview", headers: await as("rep1") })).json();
    expect(list.map((a: { name: string }) => a.name)).toEqual(expect.arrayContaining(["No Plan Inc", "Cockpit Co"]));
    expect(list.find((a: { name: string }) => a.name === "No Plan Inc")).toMatchObject({ planStatus: "none", truth: 0 });
    expect((await app.inject({ url: "/accounts/overview", headers: await as("rep2") })).json().map((a: { name: string }) => a.name)).not.toContain("No Plan Inc");
  });

  it("a buyer's change to the mutual plan is recorded as theirs, and only the account's people can edit it", async () => {
    const payload = { dueDate: "2027-01-27", changedBy: "Dana Ortiz" };
    expect((await app.inject({ method: "PATCH", url: `/accounts/${acct}/mutual-plan/steps/${step}`, headers: await as("rep2"), payload })).statusCode).toBe(404);
    expect((await app.inject({ method: "PATCH", url: `/accounts/${acct}/mutual-plan/steps/${step}`, headers: await as("rep1"), payload })).statusCode).toBe(200);
    const m = (await app.inject({ url: `/accounts/${acct}/mutual-plan`, headers: await as("rep1") })).json();
    expect(m.steps[0]).toMatchObject({ due_date: "2027-01-27", previous_due_date: "2027-01-20", changed_by: "Dana Ortiz", buyer_agreed: true });
  });

  it("an SE sees only the deals they're on, takes requests, and can verify a technical item only with the buyer's words", async () => {
    const h = await asId(seUser);
    expect((await app.inject({ url: "/deals", headers: h })).json().map((d: { id: string }) => d.id)).toEqual([s.deals.rep1]);
    expect((await app.inject({ url: `/deals/${s.deals.rep2}`, headers: h })).statusCode).toBe(404);
    const w = (await app.inject({ url: "/se/workbench", headers: h })).json();
    expect(w.requests.map((r: { id: string }) => r.id)).toContain(req);
    expect((await app.inject({ url: "/se/workbench", headers: await as("rep1") })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: `/se/requests/${req}/take`, headers: await as("rep1") })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: `/se/requests/${req}/take`, headers: h })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/se/requests/${req}/take`, headers: h })).statusCode).toBe(409);
    expect((await app.inject({ method: "PATCH", url: `/se/tech-win/${item}`, headers: h, payload: { status: "verified" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: `/se/tech-win/${item}`, headers: h, payload: { status: "verified", detail: "\"We agree\" (Priya, email)" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "PATCH", url: `/se/tech-win/${item}`, headers: await as("rep2"), payload: { status: "missing" } })).statusCode).toBe(404);
  });

  it("the SE closes their request, the rep asks for SE help from the deal room, and both see the technical win", async () => {
    const h = await asId(seUser);
    expect((await app.inject({ method: "POST", url: `/se/requests/${req}/done`, headers: await as("rep1"), payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/se/requests/${req}/done`, headers: h, payload: { outcome: "Answers sent" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/se/requests", headers: await as("rep2"), payload: { dealId: s.deals.rep1, kind: "demo", ask: "Demo please" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/se/requests", headers: await as("rep1"), payload: { dealId: s.deals.rep1, kind: "demo", ask: "Demo for their IT lead" } })).statusCode).toBe(201);
    expect((await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/tech-win`, headers: await as("rep1") })).statusCode).toBe(201);
    const room = (await app.inject({ url: `/deals/${s.deals.rep1}`, headers: await as("rep1") })).json();
    expect(room.connected.technical.team).toEqual(["se1"]);
    expect(room.connected.technical.items.length).toBe(5); // the standard checklist, keeping the item already verified
    expect(room.connected.technical.requests.map((r: { ask: string }) => r.ask)).toEqual(["Demo for their IT lead"]);
    const w = (await app.inject({ url: "/se/workbench", headers: h })).json();
    expect(w.requests.map((r: { ask: string }) => r.ask)).toEqual(["Demo for their IT lead"]);
    expect(w.focus).not.toBeUndefined();
    expect(w.viewing).toMatchObject({ id: seUser, name: "se1" });
    expect(w.canAct).toBe(true);
    expect(w.ses).toBeNull();
    // An SE can't look at another SE's workbench by changing the address.
    expect((await app.inject({ url: `/se/workbench?se=${seUser}`, headers: h })).json().viewing.id).toBe(seUser);
    const team = (await app.inject({ url: "/se/workbench", headers: await as("mgr1") })).json();
    expect(team).toMatchObject({ isLead: true, viewing: null, canAct: false });
    expect(team.ses.map((x: { id: string }) => x.id)).toContain(seUser);
    const one = (await app.inject({ url: `/se/workbench?se=${seUser}`, headers: await as("mgr1") })).json();
    expect(one).toMatchObject({ viewing: { id: seUser }, canAct: false });
    expect(one.requests.map((r: { ask: string }) => r.ask)).toEqual(["Demo for their IT lead"]);
    expect((await app.inject({ url: "/se/workbench?se=not-a-user", headers: await as("mgr1") })).json().viewing).toBeNull();
  });

  it("the database stops an SE from changing a deal they can see", async () => {
    await withContext(pool, { tenantId: s.tenantA, userId: seUser }, async (db) => {
      const r = await db.query("UPDATE deals SET amount = 1 WHERE id = $1", [s.deals.rep1]);
      expect(r.rowCount).toBe(0);
    });
  });

  it("a CSM sees their customers' renewal three ways; reps outside the account don't see it", async () => {
    const h = await asId(csmUser);
    expect((await app.inject({ url: "/customers", headers: h })).json().map((c: { name: string }) => c.name)).toEqual(["Cockpit Co"]);
    const c = (await app.inject({ url: `/customers/${acct}`, headers: h })).json();
    expect(c.renewal).toMatchObject({ csmCall: 240000, evidence: 180000, atRisk: 60000 });
    expect((await app.inject({ url: `/customers/${acct}`, headers: await as("rep2") })).statusCode).toBe(404);
    expect((await app.inject({ method: "PUT", url: `/customers/${acct}/expansion-owner`, headers: await as("rep1"), payload: { owner: "csm" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: `/customers/${acct}/expansion-owner`, headers: h, payload: { owner: "csm" } })).statusCode).toBe(200);
  });
});

describe("proposals", () => {
  let pid = "";
  it("the deal owner starts one proposal per deal, priced from the deal; nobody else can", async () => {
    expect((await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/proposal`, headers: await as("rep2") })).statusCode).toBe(404);
    const r = await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/proposal`, headers: await as("rep1") });
    expect(r.statusCode).toBe(201);
    pid = r.json().id;
    expect((await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/proposal`, headers: await as("rep1") })).json().id).toBe(pid);
    const v = (await app.inject({ url: `/proposals/${pid}`, headers: await as("rep1") })).json();
    expect(v.canEdit).toBe(true);
    expect(v.forecast.inSync).toBe(true);
    expect(v.draft.sections.find((x: { key: string }) => x.key === "investment").title).toBe("Your investment");
    expect((await app.inject({ url: `/proposals/${pid}`, headers: await as("rep2") })).statusCode).toBe(404);
    expect((await app.inject({ url: "/proposals", headers: await as("rep1") })).json().proposals.map((p: { id: string }) => p.id)).toContain(pid);
  });

  it("a phased start is a choice that needs a price and a length, and uses buyer words, not internal ones", async () => {
    const h = await as("rep1");
    expect((await app.inject({ method: "PATCH", url: `/proposals/${pid}`, headers: h, payload: { phased: true } })).statusCode).toBe(400);
    const v = (await app.inject({ method: "PATCH", url: `/proposals/${pid}`, headers: h, payload: { phased: true, povPrice: 20000, povDays: 45, povScope: "One region" } })).json();
    const inv = v.draft.sections.find((x: { key: string }) => x.key === "investment");
    expect(inv.phases.map((p: { step: string }) => p.step)).toEqual(["Step 1 · Prove the value", "Step 2 · Realize the value"]);
    expect((await app.inject({ method: "PATCH", url: `/proposals/${pid}`, headers: await as("rep2"), payload: { phased: false } })).statusCode).toBe(404);
  });

  it("a discount over the limit needs a manager, with a reason, before it can go out; the quote can update the forecast", async () => {
    const h = await as("rep1");
    const v = (await app.inject({ method: "PUT", url: `/proposals/${pid}/lines`, headers: h, payload: [{ product: "Platform", qty: 1, listPrice: 100000, discountPct: 20, recurring: true }] })).json();
    expect(v.gates.discount).toMatch(/20% is over the 15% limit/);
    expect(v.forecast.inSync).toBe(false);
    expect((await app.inject({ method: "POST", url: `/proposals/${pid}/send`, headers: h, payload: { recipients: [{ name: "Pat Buyer" }] } })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/proposals/${pid}/discount-approval`, headers: h, payload: { reason: "Two-year deal" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: `/proposals/${pid}/discount-approval`, headers: await as("mgr1"), payload: {} })).statusCode).toBe(400);
    const ok = (await app.inject({ method: "POST", url: `/proposals/${pid}/discount-approval`, headers: await as("mgr1"), payload: { reason: "Two-year deal" } })).json();
    expect(ok.gates.discount).toBeNull();
    const synced = (await app.inject({ method: "POST", url: `/proposals/${pid}/sync-forecast`, headers: h })).json();
    expect(synced.forecast).toMatchObject({ dealAmount: 80000, inSync: true });
  });

  it("below the truth line a manager must OK sending; then each person gets their own link", async () => {
    const h = await as("rep1");
    let v = (await app.inject({ url: `/proposals/${pid}`, headers: h })).json();
    if (v.gates.send) {
      expect((await app.inject({ method: "POST", url: `/proposals/${pid}/send`, headers: h, payload: { recipients: [{ name: "Pat Buyer" }] } })).statusCode).toBe(409);
      expect((await app.inject({ method: "POST", url: `/proposals/${pid}/send-approval`, headers: h })).statusCode).toBe(403);
      v = (await app.inject({ method: "POST", url: `/proposals/${pid}/send-approval`, headers: await as("mgr1") })).json();
      expect(v.gates.send).toBeNull();
    }
    const r = await app.inject({ method: "POST", url: `/proposals/${pid}/send`, headers: h, payload: { recipients: [{ name: "Pat Buyer", title: "CFO" }, { name: "Sam Champion" }] } });
    expect(r.statusCode).toBe(201);
    expect(r.json().version).toBe(1);
    expect(r.json().links.map((l: { token: string }) => l.token.length)).toEqual([64, 64]);
  });

  it("the buyer's link works without signing in, records what they read, and only reaches its own proposal", async () => {
    const v = (await app.inject({ url: `/proposals/${pid}`, headers: await as("rep1") })).json();
    const tokenA = v.activity.recipients[0].token;
    const page = await app.inject({ url: `/p/${tokenA}` });
    expect(page.statusCode).toBe(200);
    expect(page.json().recipient.name).toBe("Pat Buyer");
    expect(JSON.stringify(page.json().content)).not.toMatch(/"kind"|"source"|Our estimate|Proposed, not yet agreed/);
    expect((await app.inject({ url: `/p/${"0".repeat(64)}` })).statusCode).toBe(404);
    expect((await app.inject({ url: "/p/not-a-token" })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/p/${tokenA}/events`, payload: { kind: "open" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/p/${tokenA}/events`, payload: { kind: "section", section: "pricing" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/p/${tokenA}/events`, payload: { kind: "section", section: "drop table" } })).statusCode).toBe(400);
    expect(page.json().format).toBe("full");
    expect(page.json().content.facts.pricing.annual).toBe(80000);
    expect((await app.inject({ method: "POST", url: `/p/${tokenA}/events`, payload: { kind: "question", note: "Can we start in March?" } })).statusCode).toBe(200);
    const shared = (await app.inject({ method: "POST", url: `/p/${tokenA}/events`, payload: { kind: "share", name: "Chris CIO", title: "CIO" } })).json();
    expect(shared.token).toHaveLength(64);
    await app.inject({ method: "POST", url: `/p/${shared.token}/events`, payload: { kind: "section", section: "pricing" } });
    const after = (await app.inject({ url: `/proposals/${pid}`, headers: await as("rep1") })).json();
    expect(after.activity.heat.find((x: { key: string }) => x.key === "pricing").reads).toBe(2);
    expect(after.activity.feed.map((f: { kind: string }) => f.kind)).toEqual(expect.arrayContaining(["open", "question", "share"]));
    expect(after.activity.moves.map((m: { text: string }) => m.text).join(" ")).toMatch(/Chris CIO \(CIO\) read the pricing .*Ask Pat for an intro.*Answer Pat's question/s);
    expect((await app.inject({ url: "/proposals/moves", headers: await as("rep1") })).json().length).toBeGreaterThan(0);
    // The buyer's events are only readable through the deal, by people who can see it.
    expect((await app.inject({ url: `/proposals/${pid}`, headers: await as("rep2") })).statusCode).toBe(404);
  });
});

describe("buyer moments", () => {
  it("turns buyer actions into moments for the deal owner, and sends them once to the channels they turned on", async () => {
    const rep = await as("rep1");
    const m = (await app.inject({ url: "/moments", headers: rep })).json();
    const titles = m.items.map((x: { title: string }) => x.title).join(" | ");
    expect(titles).toMatch(/Pat Buyer \(CFO\) opened the .* proposal/);
    expect(titles).toMatch(/Pat Buyer \(CFO\) asked a question/);
    expect(titles).toMatch(/forwarded the .* proposal to Chris CIO/);
    expect(m.unread).toBeGreaterThanOrEqual(3);
    expect((await app.inject({ url: "/moments", headers: await as("rep2") })).json().items.some((x: { title: string }) => x.title.includes("Pat Buyer"))).toBe(false);

    // A contradiction from the buyer reaches the rep straight away.
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    await db.query(`INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
      VALUES ($1, $2, 'process', 'contradicted', 'call', 'call:test', 'Dana', 'Legal takes a month', 'Legal is slow', now(), 'ai')`, [s.tenantA, s.deals.rep1]);
    await db.end();
    const after = (await app.inject({ url: "/moments", headers: rep })).json();
    expect(after.items[0]).toMatchObject({ kind: "contradiction", detail: '"Legal takes a month"' });

    // Settings: only Slack's and Microsoft's own webhook addresses, shown back masked.
    const prefs = { live: true, digest: true, digestHour: 0, timeZone: "America/New_York", email: false };
    expect((await app.inject({ method: "PUT", url: "/me/notifications", headers: rep, payload: { ...prefs, slackWebhook: "https://evil.example.com/hook" } })).statusCode).toBe(400);
    const saved = (await app.inject({ method: "PUT", url: "/me/notifications", headers: rep, payload: { ...prefs, slackWebhook: "https://hooks.slack.com/services/T0/B0/abcd1234" } })).json();
    expect(saved.slackWebhook).toBe("hooks.slack.com/…1234");
    // Leaving the address out keeps it.
    expect((await app.inject({ method: "PUT", url: "/me/notifications", headers: rep, payload: prefs })).json().slackWebhook).toBe("hooks.slack.com/…1234");

    // The sender posts fresh moments and the digest to Slack, once.
    const posts: { url: string; body: { text: string } }[] = [];
    const fake = (async (url: string, init: { body: string }) => { posts.push({ url, body: JSON.parse(init.body) }); return new Response("ok"); }) as unknown as typeof fetch;
    const deps = { publicUrl: "https://verity.test", fetch: fake };
    const first = await notifyTick(pool, deps, buildDigest);
    expect(first.moments).toBeGreaterThanOrEqual(4);
    expect(first.digests).toBe(1);
    expect(posts.every((p) => p.url === "https://hooks.slack.com/services/T0/B0/abcd1234")).toBe(true);
    expect(posts.some((p) => p.body.text.includes("Contradiction on") && p.body.text.includes("<https://verity.test/deals/"))).toBe(true);
    expect(posts.some((p) => /^\*Morning, /.test(p.body.text))).toBe(true);
    const again = await notifyTick(pool, deps, buildDigest);
    expect(again).toEqual({ moments: 0, digests: 0 });

    // Reading clears the bell.
    await app.inject({ method: "POST", url: "/moments/read", headers: rep, payload: {} });
    expect((await app.inject({ url: "/moments", headers: rep })).json().unread).toBe(0);
  });
});

describe("team momentum", () => {
  it("shows peers' buyer confirmations and wins without their deal names; their manager sees the deals", async () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    await db.query(`INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
      VALUES ($1, $2, 'decider', 'verified', 'call', 'call:team', 'Dana', 'The COO signs', 'COO signs', '2027-01-05T15:00:00Z', 'ai')`, [s.tenantA, s.deals.rep2]);
    // Typed notes don't count, same as the truth streak.
    await db.query(`INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, summary, occurred_at, created_by)
      VALUES ($1, $2, 'worth', 'verified', 'rep_entry', 'note', 'I think 2M', '2027-01-05T16:00:00Z', 'user')`, [s.tenantA, s.deals.rep2]);
    const won = (await db.query(`INSERT INTO deals (tenant_id, owner_id, name, amount, stage, is_closed, is_won) VALUES ($1, $2, 'Rep2 big win', 250000, 'closed_won', true, true) RETURNING id`,
      [s.tenantA, s.users.rep2])).rows[0].id;
    await db.query("UPDATE deal_stage_history SET entered_at = '2027-01-06T10:00:00Z' WHERE deal_id = $1", [won]);
    await db.end();

    const rep = (await app.inject({ url: "/team/momentum?tz=UTC", headers: await as("rep1") })).json();
    expect(rep.scope).toBe("peers");
    expect(rep.board.map((b: { name: string }) => b.name)).toEqual(expect.arrayContaining(["rep1", "rep2"]));
    expect(rep.board.some((b: { name: string }) => b.name === "rep3")).toBe(false);
    const peerLine = rep.feed.find((f: { text: string }) => f.text.startsWith("rep2's buyer named who decides and pays"));
    expect(peerLine).toMatchObject({ text: "rep2's buyer named who decides and pays on a $100K deal", dealId: null, mine: false });
    expect(rep.feed).toContainEqual(expect.objectContaining({ kind: "won", text: "rep2 won a $250K deal", dealId: null }));
    expect(JSON.stringify(rep)).not.toMatch(/Rep2 deal|Rep2 big win/);
    expect(rep.feed.some((f: { text: string }) => f.text.includes("what it's worth"))).toBe(false);
    expect(rep.board.find((b: { name: string }) => b.name === "rep2").confirmed).toBeGreaterThanOrEqual(1);

    const mgr = (await app.inject({ url: "/team/momentum?tz=UTC", headers: await as("mgr1") })).json();
    expect(mgr.scope).toBe("org");
    expect(mgr.feed.find((f: { text: string }) => f.text.startsWith("rep2's buyer named who decides"))).toMatchObject({ text: "rep2's buyer named who decides and pays on Rep2 deal", dealId: s.deals.rep2 });
    expect(mgr.feed).toContainEqual(expect.objectContaining({ kind: "won", text: "rep2 won Rep2 big win, $250K", dealId: won }));
    expect(mgr.board.find((b: { name: string }) => b.name === "rep2")).toMatchObject({ won: 1, wonAmount: 250000 });
    expect(mgr.totals.won).toBe(1);

    // Tenant B sees none of it.
    const other = (await app.inject({ url: "/team/momentum?tz=UTC", headers: { authorization: `Bearer ${await token(`sso-${s.users.otherRep}`, `org_${s.tenantB}`)}` } })).json();
    expect(JSON.stringify(other)).not.toContain("rep2");

    // The morning digest carries what the team moved.
    const digest = await withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, (c) => buildDigest(c, s.users.rep1, new Date("2027-01-06T08:00:00Z"), "UTC"));
    expect(digest?.lines.join(" ")).toContain("Team since yesterday: rep2's buyer named who decides and pays on a $100K deal");
  });
});

describe("weekly evidence review", () => {
  it("lists the deals whose evidence and call don't match, and records the manager's decision for the rep to see", async () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    await db.query("UPDATE deals SET rep_category = 'commit' WHERE id = $1", [s.deals.rep2]);
    await db.query(`INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
      VALUES ($1, $2, 'process', 'contradicted', 'call', 'call:review', 'Dana', 'Procurement needs a full RFP now', 'RFP', '2027-01-05T10:00:00Z', 'ai')`, [s.tenantA, s.deals.rep2]);
    await db.end();

    expect((await app.inject({ url: "/review/week", headers: await as("rep1") })).statusCode).toBe(403);
    const mgr = await as("mgr1");
    const w = (await app.inject({ url: "/review/week", headers: mgr })).json();
    expect(w.week.start).toBe("2027-01-04");
    expect(w.totals.contradicted).toBeGreaterThanOrEqual(1);
    const item = w.list.find((x: { dealId: string }) => x.dealId === s.deals.rep2);
    expect(item.reasons.map((r: { kind: string }) => r.kind)).toEqual(expect.arrayContaining(["contradiction", "commit_gap"]));
    expect(item.reasons[0].text).toBe("Dana said otherwise this week: \u201cProcurement needs a full RFP now\u201d");
    expect(w.reps.map((r: { name: string }) => r.name)).toEqual(expect.arrayContaining(["rep1", "rep2"]));
    expect(w.reps.some((r: { name: string }) => r.name === "rep3")).toBe(false);   // another manager's team

    // The manager records a decision; saving again replaces it. Reps can't review.
    expect((await app.inject({ method: "POST", url: `/review/deals/${s.deals.rep2}`, headers: await as("rep1"), payload: { week: "2027-01-04", outcome: "holds" } })).statusCode).toBe(403);
    await app.inject({ method: "POST", url: `/review/deals/${s.deals.rep2}`, headers: mgr, payload: { week: "2027-01-04", outcome: "holds" } });
    await app.inject({ method: "POST", url: `/review/deals/${s.deals.rep2}`, headers: mgr, payload: { week: "2027-01-04", outcome: "coach", note: "Get the RFP timeline from Dana" } });
    const again = (await app.inject({ url: "/review/week", headers: mgr })).json();
    expect(again.list.find((x: { dealId: string }) => x.dealId === s.deals.rep2).reviews).toEqual([{ outcome: "coach", note: "Get the RFP timeline from Dana", reviewer: "mgr1", mine: true }]);
    expect(again.totals.reviewed).toBeGreaterThanOrEqual(1);
    const seen = (await app.inject({ url: `/deals/${s.deals.rep2}/reviews`, headers: await as("rep2") })).json();
    expect(seen[0]).toMatchObject({ outcome: "coach", note: "Get the RFP timeline from Dana", reviewer: "mgr1", week: "2027-01-04" });
    expect((await app.inject({ url: `/deals/${s.deals.rep2}/reviews`, headers: await as("rep1") })).json()).toEqual([]);   // can't see a peer's deal
  });
});

describe("buyer confirm", () => {
  /** An app whose emails land here instead of at Resend. */
  const outbox: { from: string; to: string[]; reply_to?: string; subject: string; text: string }[] = [];
  const mailApp = () => buildApp({ pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool), now: () => new Date(),
    notify: { publicUrl: "https://app.test", email: { apiKey: "k", from: "Selverity <hello@mail.test>" }, fetch: (async (_u: string, o: { body: string }) => { outbox.push(JSON.parse(o.body)); return new Response("{}"); }) as unknown as typeof fetch } });

  it("says why an email was refused, and never repeats the account's own address", async () => {
    const why = (status: number, message: string, from: string) => refusal(new Response(JSON.stringify({ message }), { status }), from);
    const testing = "You can only send testing emails to your own email address (owner@private.test). To send emails to other recipients, please verify a domain";
    expect(await why(403, testing, "onboarding@resend.dev")).toContain("Resend's test address");
    expect(await why(403, testing, "hello@seller.test")).toContain("verify seller.test in Resend");
    expect(await why(403, testing, "onboarding@resend.dev")).not.toContain("private.test");
    expect(await why(403, "The seller.test domain is not verified. Please, add and verify your domain", "hello@seller.test")).toContain("seller.test, which Selverity sends from, isn't verified");
    expect(await why(401, "API key is invalid", "hello@seller.test")).toContain("RESEND_API_KEY");
    expect(await refusal(new Response("<html>", { status: 403 }), "a@b.test")).toBe("the email service answered 403");
  });

  it("still takes a buyer's answers when the code can't be emailed, but never as confirmed", async () => {
    const rep = await as("rep1");
    const app = buildApp({ pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool), now: () => new Date(),
      notify: { publicUrl: "https://app.test", email: { apiKey: "k", from: "onboarding@resend.dev" },
        fetch: (async () => new Response(JSON.stringify({ message: "You can only send testing emails to your own email address (x@y.test)." }), { status: 403 })) as unknown as typeof fetch } });
    const sent = (await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/confirm`, headers: rep, payload: { buyerName: "Dana", buyerEmail: "dana@buyer-co.test", emailIt: true, items: [{ questionKey: "process", statement: "Refused mail check" }] } })).json();
    expect(sent).toMatchObject({ emailed: false, emailProblem: expect.stringContaining("Resend's test address") });
    expect((await app.inject({ method: "POST", url: `${sent.link}/code` })).statusCode).toBe(502);
    const item = (await app.inject({ url: sent.link })).json().items[0].id;
    expect((await app.inject({ method: "POST", url: sent.link, payload: { answers: [{ id: item, answer: "confirmed", correction: null }], note: null, key: null } })).json()).toMatchObject({ confirmed: 1, checked: false });
    const ev = (await app.inject({ url: `/deals/${s.deals.rep1}`, headers: rep })).json().evidence.filter((e: { source_ref: string }) => e.source_ref === `confirm:${item}:unchecked`);
    expect(ev).toHaveLength(1);
    expect(ev[0].status).toBe("claimed");
    await app.close();
  });

  it("turns the buyer's confirmations and corrections into buyer evidence, through a no-login link", async () => {
    const rep = await as("rep1"), app = mailApp();
    // A claim the buyer hasn't verified shows up in the draft.
    await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/entries`, headers: rep, payload: { questionKey: "why_now", summary: "They must be live before the April peak" } });
    const before = (await app.inject({ url: `/deals/${s.deals.rep1}/confirm`, headers: rep })).json();
    expect(before.canSend).toBe(true);
    expect(before.draft).toContainEqual({ questionKey: "why_now", askId: null, statement: "You must be live before the April peak" });

    // Only the owner sends; a peer can't, and can't see the deal's requests.
    const items = [{ questionKey: "why_now", statement: "You need to be live before the April peak" }, { questionKey: "decider", statement: "The COO signs off" }];
    expect((await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/confirm`, headers: await as("rep2"), payload: { buyerName: "Dana", items } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/confirm`, headers: rep, payload: { buyerName: "", items } })).statusCode).toBe(400);
    const sent = (await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/confirm`, headers: rep, payload: { buyerName: "Dana Ortiz", buyerTitle: "VP Ops", buyerEmail: "dana@buyer-co.test", emailIt: true, items } })).json();
    const token = sent.link.replace("/c/", "");
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    // Selverity emailed it: replies go to the rep, and the link carries the key. The rep's own copy doesn't.
    expect(sent).toMatchObject({ emailed: true, emailProblem: null });
    expect(outbox[0]).toMatchObject({ to: ["dana@buyer-co.test"], reply_to: expect.stringContaining("@") });
    expect(outbox[0]!.from).toContain("<hello@mail.test>");
    const key = outbox[0]!.text.match(new RegExp(`/c/${token}#k=([0-9a-f]{64})`))![1];
    expect(JSON.stringify([sent, (await app.inject({ url: `/deals/${s.deals.rep1}/confirm`, headers: rep })).json()])).not.toContain(key);

    // The buyer's page: no sign-in, only this request.
    const page = (await app.inject({ url: `/c/${token}` })).json();
    expect(page.buyer).toEqual({ name: "Dana Ortiz", title: "VP Ops" });
    expect(page.items.map((i: { statement: string }) => i.statement)).toEqual(items.map((i) => i.statement));
    expect((await app.inject({ url: `/c/${"0".repeat(64)}` })).statusCode).toBe(404);

    const [a, b] = page.items;
    const r = (await app.inject({ method: "POST", url: `/c/${token}`, payload: {
      answers: [{ id: a.id, answer: "confirmed" }, { id: b.id, answer: "corrected", correction: "The CFO signs anything over $200K" }], note: "Call me Thursday", key } })).json();
    expect(r).toMatchObject({ ok: true, confirmed: 1, corrected: 1, open: 0, checked: true });
    // A replay changes nothing.
    expect((await app.inject({ method: "POST", url: `/c/${token}`, payload: { answers: [{ id: a.id, answer: "corrected", correction: "no" }] } })).json()).toMatchObject({ confirmed: 0, corrected: 0 });

    const room = (await app.inject({ url: `/deals/${s.deals.rep1}`, headers: rep })).json();
    const fromBuyer = room.evidence.filter((e: { source_type: string }) => e.source_type === "buyer_action");
    expect(fromBuyer).toContainEqual(expect.objectContaining({ question_key: "why_now", status: "verified", speaker: "Dana Ortiz (VP Ops)", quote: "You need to be live before the April peak", created_by: "buyer" }));
    expect(fromBuyer).toContainEqual(expect.objectContaining({ question_key: "decider", status: "verified", quote: "The CFO signs anything over $200K" }));
    expect(room.truth.questions.find((q: { key: string }) => q.key === "why_now").status).toBe("verified");

    // The rep sees the answers and gets a moment; the answered claim leaves the draft.
    const after = (await app.inject({ url: `/deals/${s.deals.rep1}/confirm`, headers: rep })).json();
    expect(after.requests[0]).toMatchObject({ buyerName: "Dana Ortiz", note: "Call me Thursday" });
    expect(after.requests[0].completedAt).toBeTruthy();
    expect(after.requests[0].items[1]).toMatchObject({ answer: "corrected", correction: "The CFO signs anything over $200K" });
    expect(after.draft.some((d: { questionKey: string }) => d.questionKey === "why_now")).toBe(false);
    const bell = (await app.inject({ url: "/moments", headers: rep })).json();
    expect(bell.items[0]).toMatchObject({ kind: "corrected", title: "Dana Ortiz (VP Ops) corrected 1 and confirmed 1 of 2 things you heard", detail: "Call me Thursday" });

    // Withdrawn links stop working.
    const second = (await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/confirm`, headers: rep, payload: { buyerName: "Sam", buyerEmail: "sam@buyer-co.test", items: [items[0]] } })).json();
    expect((await app.inject({ method: "POST", url: `/confirm/${second.id}/withdraw`, headers: await as("rep2") })).statusCode).toBe(404);
    await app.inject({ method: "POST", url: `/confirm/${second.id}/withdraw`, headers: rep, payload: {} });
    const t2 = second.link.replace("/c/", "");
    const p2 = (await app.inject({ url: `/c/${t2}` })).json();
    expect(p2.expired).toBe(true);
    expect((await app.inject({ method: "POST", url: `/c/${t2}`, payload: { answers: [{ id: p2.items[0].id, answer: "confirmed" }] } })).statusCode).toBe(404);
    await app.close();
  });

  it("only counts an answer that came from the buyer's mailbox, so a rep holding the link can't answer for them", async () => {
    const rep = await as("rep1"), app = mailApp(), deal = s.deals.rep1;
    outbox.length = 0;
    const items = [{ questionKey: "champion", statement: "You'll walk the CFO through this" }, { questionKey: "why_change", statement: "Dispatchers re-route by hand" }];
    const send = (payload: object) => app.inject({ method: "POST", url: `/deals/${deal}/confirm`, headers: rep, payload: { buyerName: "Dana Ortiz", items, ...payload } });
    // The address has to be the buyer's.
    expect((await send({})).json().error).toContain("work email");
    expect((await send({ buyerEmail: "dana@gmail.com" })).json().error).toContain("personal mailbox");
    const ours = (await withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, async (db) => (await db.query("SELECT email FROM users WHERE id = app_user_id()")).rows[0])).email as string;
    expect((await send({ buyerEmail: ours })).json().error).toContain("your own company");

    const { link } = (await send({ buyerEmail: "dana@buyer-co.test" })).json();
    expect(outbox).toHaveLength(0);
    const page = (await app.inject({ url: link })).json();
    expect(page).toMatchObject({ needsCode: true, sentTo: "d***@buyer-co.test" });
    // The rep answers on their own link: saved, but still to confirm, with no buyer named as the source.
    const proof = async () => (await app.inject({ url: `/deals/${deal}`, headers: rep })).json();
    const sneaky = (await app.inject({ method: "POST", url: link, payload: { answers: [{ id: page.items[0].id, answer: "confirmed" }], key: "0".repeat(64) } })).json();
    expect(sneaky).toMatchObject({ confirmed: 1, checked: false });
    const saved = (await proof()).evidence.find((e: { source_ref: string }) => e.source_ref === `confirm:${page.items[0].id}:unchecked`);
    expect(saved).toMatchObject({ status: "claimed", source_type: "rep_entry", speaker: null });
    expect((await app.inject({ url: "/moments", headers: rep })).json().items[0]).toMatchObject({ kind: "answered" });

    // The buyer gets a code by email; a wrong one does nothing, and a second isn't sent straight away.
    expect((await app.inject({ method: "POST", url: `${link}/code` })).json()).toEqual({ ok: true });
    expect(outbox[0]!.to).toEqual(["dana@buyer-co.test"]);
    const code = outbox[0]!.subject.slice(0, 6);
    expect((await app.inject({ method: "POST", url: `${link}/code` })).statusCode).toBe(429);
    const wrong = code === "000000" ? "111111" : "000000";
    expect((await app.inject({ method: "POST", url: `${link}/check`, payload: { code: wrong } })).statusCode).toBe(400);
    const { key } = (await app.inject({ method: "POST", url: `${link}/check`, payload: { code } })).json();
    expect((await app.inject({ method: "POST", url: `${link}/check`, payload: { code } })).statusCode).toBe(400);   // used once
    expect((await app.inject({ method: "POST", url: link, payload: { answers: [{ id: page.items[1].id, answer: "confirmed" }], key } })).json()).toMatchObject({ checked: true });
    expect((await proof()).evidence).toContainEqual(expect.objectContaining({ status: "verified", created_by: "buyer", quote: "Dispatchers re-route by hand" }));

    // Five wrong tries end a code.
    const two = (await send({ buyerEmail: "dana@buyer-co.test" })).json().link;
    await app.inject({ method: "POST", url: `${two}/code` });
    const c2 = outbox.at(-1)!.subject.slice(0, 6), bad = c2 === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await app.inject({ method: "POST", url: `${two}/check`, payload: { code: bad } });
    expect((await app.inject({ method: "POST", url: `${two}/check`, payload: { code: c2 } })).statusCode).toBe(400);
    await app.close();
  });

  it("shows the deal from the buyer's chair, and what a rep heard matters most waits for the buyer to say it", async () => {
    const rep = await as("rep1"), app = mailApp(), deal = s.deals.rep1;
    const room = async () => (await app.inject({ url: `/deals/${deal}`, headers: rep })).json();
    expect((await room()).path.steps).toHaveLength(7);
    const before = (await room()).truth.questions.find((q: { key: string }) => q.key === "criteria").status;
    await app.inject({ method: "POST", url: `/deals/${deal}/note`, headers: rep, payload: { heardFrom: "Nia Brooks", points: [{ questionKey: "criteria", summary: "Drivers home on time" }] } });
    const after = await room();
    expect(after.people.find((p: { name: string }) => p.name === "Nia Brooks")).toMatchObject({ matters: { text: "Drivers home on time", confirmed: false }, heard: false });
    if (before !== "verified") expect(after.truth.questions.find((q: { key: string }) => q.key === "criteria").status).not.toBe("verified");
    // Today says who to help and what they're asking themselves, on every move with a question.
    const moves = (await app.inject({ url: "/today?tz=America/New_York", headers: rep })).json().actions.filter((a: { questionKey: string | null; dealId: string | null }) => a.questionKey && a.questionKey !== "competition");
    for (const m of moves) expect(m.buyer.question).toMatch(/\?$/);
    // Ask and Deals agree with the deal itself on where the buyer is, and a rep only sees their own buyers.
    const mine = (await app.inject({ url: "/home/buyers", headers: rep })).json(), home = (await app.inject({ url: "/home/deals", headers: rep })).json();
    expect(mine.team).toBe(false);
    for (const b of mine.buyers) { expect(b.mine).toBe(true); expect(home.deals.find((d: { id: string }) => d.id === b.dealId).buyer.step).toBe(b.step); }
    expect(home.deals.find((d: { id: string }) => d.id === deal).buyer.step).toBe(after.path.current);
    expect((await app.inject({ url: "/home/buyers", headers: await as("mgr1") })).json().team).toBe(true);
    const org = (await app.inject({ url: "/home/org", headers: await as("mgr1") })).json();
    expect(org.buyerSteps.reduce((n: number, x: { count: number }) => n + x.count, 0)).toBe(org.number.openCount);
    // Both sides hold every open deal, and the deal, Deals and Ask say the same thing about where the two disagree.
    expect(org.stageSteps.reduce((n: number, x: { count: number }) => n + x.count, 0)).toBe(org.number.openCount);
    expect(home.deals.find((d: { id: string }) => d.id === deal).apart).toEqual(after.apart);
    for (const b of mine.buyers) expect(b.apart).toEqual(home.deals.find((d: { id: string }) => d.id === b.dealId).apart);
    expect(after.ours.stages.length).toBeGreaterThan(2);
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query("DELETE FROM evidence WHERE speaker = 'Nia Brooks'");
    await admin.end();
  });

  it("shows what was agreed, takes answers to open questions, and lets the buyer pass it to a colleague", async () => {
    const rep = await as("rep1"), app = mailApp(), deal = s.deals.rep1;
    outbox.length = 0;
    const offered = (await app.inject({ url: `/deals/${deal}/confirm`, headers: rep })).json();
    expect(offered.agreed.length).toBeGreaterThan(0);
    // Who is on our side and who else they're looking at never go in by themselves.
    expect([...offered.agreed, ...offered.open].some((x: { questionKey: string }) => ["champion", "competition"].includes(x.questionKey))).toBe(false);
    const items = [{ kind: "agreed", questionKey: "why_change", statement: "Dispatchers re-route by hand" }, { questionKey: "worth", statement: "Late loads cost you $1.2M a year" },
      { kind: "question", questionKey: "criteria", statement: "What will you judge this on?" }];
    const send = (x: object[]) => app.inject({ method: "POST", url: `/deals/${deal}/confirm`, headers: rep, payload: { buyerName: "Dana Ortiz", buyerEmail: "dana@buyer-co.test", emailIt: true, items: x } });
    expect((await send([items[0]!])).statusCode).toBe(400);   // nothing to answer
    const { link } = (await send(items)).json();
    // Answering from the email opens the page on that answer; opening it sends nothing.
    expect(outbox[0]!.text).toMatch(/That's right: https:\/\/app\.test\/c\/[0-9a-f]{64}\?i=[0-9a-f-]+&a=yes#k=/);
    const key = outbox[0]!.text.match(/#k=([0-9a-f]{64})/)![1];
    const page = (await app.inject({ url: link })).json();
    expect(page.items.map((i: { kind: string }) => i.kind)).toEqual(["agreed", "claim", "question"]);

    const pass = (payload: object, to = link) => app.inject({ method: "POST", url: `${to}/pass`, payload });
    const sam = { name: "Sam Reed", title: "CFO", email: "sam@buyer-co.test" };
    expect((await pass({ ...sam, key: "0".repeat(64) })).statusCode).toBe(400);   // holding the link isn't enough
    expect((await pass({ ...sam, email: "sam@elsewhere.test", key })).json().error).toContain("your own company");

    // A visit counts once from the mailbox and never from the link alone.
    for (const k of ["0".repeat(64), key, key]) await app.inject({ method: "POST", url: `${link}/seen`, payload: { key: k } });
    const room = async () => (await app.inject({ url: `/deals/${deal}`, headers: rep })).json();
    expect((await room()).intent.actions).toContainEqual(expect.objectContaining({ kind: "opened", text: "Dana Ortiz opened what you agreed" }));

    const [, claim, question] = page.items;
    // A bare yes to a question isn't an answer.
    expect((await app.inject({ method: "POST", url: link, payload: { answers: [{ id: question.id, answer: "confirmed" }], key } })).json()).toMatchObject({ confirmed: 0, answered: 0 });
    expect((await app.inject({ method: "POST", url: link, payload: { answers: [{ id: claim.id, answer: "corrected", correction: "Closer to $1.1M a year" }, { id: question.id, answer: "corrected", correction: "Time to go live" }], key } })).json())
      .toMatchObject({ corrected: 1, answered: 1, open: 0, checked: true });
    expect((await room()).evidence).toContainEqual(expect.objectContaining({ question_key: "criteria", status: "verified", quote: "Time to go live", summary: "Answered by the buyer. We asked: What will you judge this on?" }));

    // The colleague gets their own link and answers for themselves, starting from Dana's version.
    expect((await pass({ ...sam, key })).json()).toEqual({ ok: true, name: "Sam Reed" });
    expect((await pass({ ...sam, key })).json().error).toContain("already have it");
    const mail = outbox.at(-1)!;
    expect(mail).toMatchObject({ to: ["sam@buyer-co.test"], subject: "Dana Ortiz would like you to check this" });
    const [, samLink, samKey] = mail.text.match(/(\/c\/[0-9a-f]{64})#k=([0-9a-f]{64})/)!;
    const theirs = (await app.inject({ url: samLink })).json();
    expect(theirs).toMatchObject({ passedBy: "Dana Ortiz", buyer: { name: "Sam Reed", title: "CFO" } });
    expect(theirs.items[1]).toMatchObject({ kind: "claim", statement: "Closer to $1.1M a year", agreedBy: "Dana Ortiz", answer: null });
    expect((await app.inject({ url: "/moments", headers: rep })).json().items[0]).toMatchObject({ kind: "forwarded" });
    // The rep sees it was passed on, without a link to answer it with.
    const listed = (await app.inject({ url: `/deals/${deal}/confirm`, headers: rep })).json().requests[0];
    expect(listed).toMatchObject({ buyerName: "Sam Reed", passedFrom: "Dana Ortiz", link: null });
    expect((await app.inject({ method: "POST", url: samLink, payload: { answers: [{ id: theirs.items[1].id, answer: "confirmed" }], key: samKey } })).json()).toMatchObject({ confirmed: 1, checked: true });
    expect((await room()).evidence).toContainEqual(expect.objectContaining({ question_key: "worth", status: "verified", speaker: "Sam Reed (CFO)" }));
    expect((await room()).intent).toMatchObject({ state: "working" });
    await app.close();
  });

  it("gives one Confirmed Revenue figure: the deals whose buyer confirmed the problem, the worth and who signs", async () => {
    const get = async (who: "rep1" | "mgr1", scope: string) => (await app.inject({ url: `/home/confirmed?scope=${scope}`, headers: await as(who) })).json();
    const r = await get("rep1", "team");
    expect(r.scope).toBe("mine");   // a rep never gets the team's
    const room = (await app.inject({ url: `/deals/${s.deals.rep1}`, headers: await as("rep1") })).json();
    const all3 = ["why_change", "worth", "decider"].every((k) => room.truth.questions.find((q: { key: string }) => q.key === k).status === "verified");
    expect(r.confirmed).toBe(all3 ? Number(room.deal.amount) : 0);
    const team = await get("mgr1", "team");
    expect(team.scope).toBe("team");
    expect(team.confirmed).toBeGreaterThanOrEqual(r.confirmed);
    expect(team.openDeals).toBeGreaterThan(r.openDeals);
    // What the rep types when a buyer answers is kept in their words, to confirm.
    await app.inject({ method: "POST", url: "/moves/outcome", headers: await as("rep1"), payload: { dealId: s.deals.rep1, actionKind: "close_gap", questionKey: "competition", outcome: "answered", note: "Only looking at doing nothing" } });
    expect((await app.inject({ url: `/deals/${s.deals.rep1}`, headers: await as("rep1") })).json().evidence).toContainEqual(expect.objectContaining({ question_key: "competition", status: "claimed", summary: "Only looking at doing nothing" }));
  });

  it("opens on Ask for everyone until a person chooses the menu for themselves", async () => {
    const start = async (who: string) => (await app.inject({ url: "/me", headers: await as(who) })).json().start_with;
    const put = async (startWith: string) => (await app.inject({ method: "PUT", url: "/me/start", headers: await as("rep1"), payload: { startWith } })).statusCode;
    expect(await start("rep1")).toBe("ask");
    expect(await put("dashboard")).toBe(400);
    expect(await put("menu")).toBe(200);
    expect([await start("rep1"), await start("rep2")]).toEqual(["menu", "ask"]);
    expect(await put("ask")).toBe(200);
  });

  it("opens on our side until a person flips to the buyer's, and remembers it for them alone", async () => {
    const side = async (who: string) => (await app.inject({ url: "/me", headers: await as(who) })).json().side;
    const put = async (v: string) => (await app.inject({ method: "PUT", url: "/me/side", headers: await as("rep1"), payload: { side: v } })).statusCode;
    expect(await side("rep1")).toBe("ours");
    expect(await put("theirs")).toBe(400);
    expect(await put("buyer")).toBe(200);
    expect([await side("rep1"), await side("rep2")]).toEqual(["buyer", "ours"]);
    expect(await put("ours")).toBe(200);
  });

  it("says when to stop, takes the deal out of the moves, and notices when the buyer comes back", async () => {
    const rep = await as("rep1"), admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const quiet = (await admin.query("INSERT INTO deals (tenant_id, owner_id, name, amount, stage, close_date, rep_category) VALUES ($1,$2,'Quiet Co',70000,'proposal',current_date + 1,'commit') RETURNING id", [s.tenantA, s.users.rep1])).rows[0].id;
    const act = (days: number, fromBuyer: boolean, who: string) => admin.query("INSERT INTO activities (tenant_id, owner_id, deal_id, kind, occurred_at, from_buyer, buyer) VALUES ($1,$2,$3,'email',now() - $4 * interval '1 day',$5,$6)", [s.tenantA, s.users.rep1, quiet, days, fromBuyer, who]);
    for (const [i, d] of [40, 33, 25, 12, 4].entries()) await act(d, false, i % 2 ? "ann@quiet.test" : "bo@quiet.test");
    const get = async (url: string, headers = rep) => (await app.inject({ url, headers })).json();
    const stop = (what: string, headers = rep) => app.inject({ method: "POST", url: `/deals/${quiet}/stop`, headers, payload: { do: what } });
    const inMoves = async () => (await get("/today")).actions.some((a: { dealId?: string }) => a.dealId === quiet);
    expect((await get("/stops")).ask).toEqual([expect.objectContaining({ id: quiet, advice: "let_go", tries: 5, people: 2 })]);
    expect((await get(`/deals/${quiet}`)).stop.advice).toBe("let_go");
    expect(await inMoves()).toBe(false);
    expect((await stop("let_go", await as("mgr1"))).statusCode).toBe(404);     // the owner's call
    expect((await stop("keep")).statusCode).toBe(200);
    expect((await get("/stops")).ask).toEqual([]);
    expect((await stop("let_go")).statusCode).toBe(200);
    expect((await stop("let_go")).statusCode).toBe(404);
    expect(await get("/stops?scope=team", await as("mgr1"))).toMatchObject({ stopped: [expect.objectContaining({ id: quiet })], back: [] });
    expect((await admin.query("SELECT rep_category, is_closed FROM deals WHERE id = $1", [quiet])).rows[0]).toEqual({ rep_category: "omit", is_closed: false });
    await admin.query("UPDATE deals SET let_go_at = now() - interval '1 day' WHERE id = $1", [quiet]);
    await act(0, true, "ann@quiet.test");
    expect((await get("/stops")).back).toEqual([expect.objectContaining({ id: quiet, what: "ann@quiet.test wrote to you" })]);
    expect((await stop("pick_up")).statusCode).toBe(200);
    expect((await get("/stops")).ask).toEqual([]);

    // Closing is recorded once, follows the CRM, and is taken back if the deal reopens.
    const outcome = async () => (await admin.query("SELECT won, amount::int FROM deal_outcomes WHERE deal_id = $1", [quiet])).rows;
    await admin.query("UPDATE deals SET is_closed = true, is_won = true WHERE id = $1", [quiet]);
    expect(await outcome()).toEqual([{ won: true, amount: 70000 }]);
    await admin.query("UPDATE deals SET amount = 65000 WHERE id = $1", [quiet]);
    expect(await outcome()).toEqual([{ won: true, amount: 65000 }]);
    await admin.query("UPDATE deals SET is_closed = false, is_won = false WHERE id = $1", [quiet]);
    expect(await outcome()).toEqual([]);
    await admin.query("DELETE FROM deals WHERE id = $1", [quiet]);
    await admin.end();
  });

  it("checks how much of the forecast a buyer has confirmed, for leaders", async () => {
    expect((await app.inject({ url: "/forecast-check", headers: await as("rep1") })).statusCode).toBe(403);
    const r = (await app.inject({ url: "/forecast-check", headers: await as("mgr1") })).json();
    const sum = (k: string) => r.list.filter((d: { group: string }) => d.group === k).reduce((a: number, d: { amount: number }) => a + d.amount, 0);
    for (const k of ["confirmed", "some", "none"]) expect(r.groups[k].amount).toBe(sum(k));
    expect(r.groups.confirmed.amount + r.groups.some.amount + r.groups.none.amount).toBe(r.total);
    expect(r.list.every((d: { category: string }) => ["commit", "best_case"].includes(d.category))).toBe(true);
    expect(r.wins).toMatchObject({ ready: false, needed: 20 });
  });

  it("keeps promises both ways, and lets the buyer mark their own done from their mailbox", async () => {
    const rep = await as("rep1"), mgr = await as("mgr1"), app = mailApp(), deal = s.deals.rep1, due = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    outbox.length = 0;
    const add = (headers: Record<string, string>, payload: object) => app.inject({ method: "POST", url: "/promises", headers, payload: { due, text: "Send the security form", ...payload } });
    expect((await add(rep, { due: "2020-01-01" })).json().error).toContain("hasn't passed");
    expect((await add(rep, { buyerName: "Dana Ortiz" })).statusCode).toBe(400);              // a buyer's promise belongs to a deal
    expect((await add(rep, { ownerId: s.users.rep2 })).statusCode).toBe(404);                // nobody promises for a peer
    expect((await add(await as("rep2"), { dealId: deal })).statusCode).toBe(404);
    const theirs = (await add(rep, { dealId: deal, buyerName: "Dana Ortiz", onPage: true })).json().id;
    const mine = (await add(rep, { dealId: deal, text: "Send the rollout plan" })).json().id;
    expect((await add(mgr, { ownerId: s.users.rep1, text: "Call the CFO" })).statusCode).toBe(201);
    expect((await add(mgr, { withId: s.users.rep1, text: "Join your CFO call" })).statusCode).toBe(201);
    const list = (await app.inject({ url: "/promises/mine", headers: rep })).json();
    expect(list.map((p: { text: string }) => p.text).sort()).toEqual(["Call the CFO", "Join your CFO call", "Send the rollout plan", "Send the security form"]);
    expect((await app.inject({ url: "/promises/team", headers: rep })).statusCode).toBe(403);
    expect((await app.inject({ url: "/promises/team", headers: mgr })).json().length).toBeGreaterThanOrEqual(4);
    expect((await app.inject({ url: "/promises/mine", headers: await as("rep2") })).json()).toEqual([]);

    // A moved date keeps the first one.
    const later = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
    await app.inject({ method: "POST", url: `/promises/${mine}`, headers: rep, payload: { due: later } });
    expect((await app.inject({ url: `/deals/${deal}/promises`, headers: rep })).json()).toContainEqual(expect.objectContaining({ id: mine, due: later, firstDue: due, keptOn: null }));
    expect((await app.inject({ method: "POST", url: `/promises/${mine}`, headers: await as("rep2"), payload: { kept: true } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/promises/${mine}`, headers: rep, payload: { kept: true } })).statusCode).toBe(200);

    // On the Monday call the manager closes what the rep promised, but not what the buyer did, and a rep can't close their manager's or a peer's.
    const reps = (await add(rep, { text: "Ask who signs" })).json().id, mgrs = (await add(mgr, { text: "Call their CFO" })).json().id;
    const keep = async (who: Record<string, string>, id: string) => (await app.inject({ method: "POST", url: `/promises/${id}`, headers: who, payload: { kept: true } })).statusCode;
    const team = (await app.inject({ url: "/promises/team", headers: mgr })).json();
    expect(team).toContainEqual(expect.objectContaining({ id: reps, canChange: true }));
    expect(team).toContainEqual(expect.objectContaining({ id: theirs, canChange: false }));
    expect([await keep(await as("rep2"), reps), await keep(mgr, reps), await keep(mgr, theirs), await keep(rep, mgrs)]).toEqual([404, 200, 404, 404]);

    // The buyer sees only what's on their page, and only their mailbox can change theirs.
    const { link } = (await app.inject({ method: "POST", url: `/deals/${deal}/confirm`, headers: rep, payload: { buyerName: "Dana Ortiz", buyerEmail: "dana@buyer-co.test", emailIt: true, items: [{ questionKey: "why_now", statement: "You need this by April" }] } })).json();
    const key = outbox[0]!.text.match(/#k=([0-9a-f]{64})/)![1];
    expect((await app.inject({ url: link })).json().promises).toEqual([expect.objectContaining({ id: theirs, who: "Dana Ortiz", side: "buyer", yours: true, kept: false })]);
    const done = (k: string, id = theirs) => app.inject({ method: "POST", url: `${link}/promise`, payload: { key: k, id } });
    expect((await done("0".repeat(64))).statusCode).toBe(404);
    expect((await done(key!, mine)).statusCode).toBe(404);
    expect((await done(key!)).statusCode).toBe(200);
    expect((await app.inject({ url: `/deals/${deal}/promises`, headers: rep })).json()).toContainEqual(expect.objectContaining({ id: theirs, keptBy: "buyer" }));
    expect((await app.inject({ url: `/deals/${deal}`, headers: rep })).json().intent.actions).toContainEqual(expect.objectContaining({ kind: "kept_promise" }));
    await app.close();
  });

  it("confirms what the rep read back when the buyer said yes on the call", async () => {
    const rep = await as("rep2"), deal = s.deals.rep2;
    await app.inject({ method: "POST", url: `/deals/${deal}/entries`, headers: rep, payload: { questionKey: "process", summary: "Security review takes 3 weeks before signature" } });
    const say = (yes: string) => app.inject({ method: "POST", url: `/deals/${deal}/calls`, headers: rep, payload: { source: "zoom", title: "Check-in", occurredAt: new Date().toISOString(),
      vtt: `WEBVTT\n\n00:00:03.500 --> 00:00:07.000\n<v rep2>Let me make sure I have this right: security review takes three weeks before signature. Is that right?</v>\n\n00:00:08.000 --> 00:00:10.000\n<v Marcus Lee>${yes}</v>\n` } });
    expect((await say("I'd need to check with legal.")).json().readBack).toEqual([]);
    expect((await say("Yes, that's right.")).json().readBack).toHaveLength(1);
    const ev = (await app.inject({ url: `/deals/${deal}`, headers: rep })).json().evidence;
    expect(ev).toContainEqual(expect.objectContaining({ question_key: "process", status: "verified", source_type: "call", speaker: "Marcus Lee", quote: "Yes, that's right.", summary: expect.stringContaining("Security review takes 3 weeks") }));
  });
});

describe("capture: calendar, email and recorder", () => {
  const KEY = Buffer.alloc(32, 7).toString("base64");
  const now = new Date("2027-01-06T15:00:00Z");
  const b64 = (t: string) => Buffer.from(t).toString("base64url");
  const calls: string[] = [];
  const fake = (async (url: string, init?: { method?: string; body?: string }) => {
    calls.push(`${init?.method ?? "GET"} ${url.split("?")[0]}`);
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("https://oauth2.googleapis.com/token")) return ok({ access_token: "at-2", refresh_token: "rt", expires_in: 3600, scope: "openid email calendar.readonly gmail.readonly" });
    if (url.includes("userinfo")) return ok({ email: "rep1@work.example" });
    if (url.includes("/calendar/v3/")) return ok({ items: [
      { id: "ev1", summary: "Ridge pricing review", start: { dateTime: "2027-01-07T16:00:00Z" }, end: { dateTime: "2027-01-07T16:30:00Z" },
        attendees: [{ email: "dana@ridge.test" }, { email: `rep1-x@example.com` }] },
      { id: "ev2", summary: "Team standup", start: { dateTime: "2027-01-07T09:00:00Z" }, attendees: [{ email: "someone@example.com" }] },
      { id: "ev3", summary: "Lunch", start: { dateTime: "2027-01-07T12:00:00Z" }, attendees: [{ email: "pal@gmail.com" }] },
      { id: "ev4", summary: "All day", start: { date: "2027-01-08" }, attendees: [{ email: "dana@ridge.test" }] },
    ] });
    if (url.includes("/gmail/v1/users/me/messages?")) return ok({ messages: [{ id: "m1" }, { id: "m2" }, ...replies.map((_, i) => ({ id: `r${i}` }))] });
    const reply = url.match(/messages\/r(\d+)/);
    if (reply) { const m = replies[Number(reply[1])]!; return ok({ internalDate: String(Date.parse(m.at)), payload: { mimeType: "text/plain",
      headers: [{ name: "From", value: m.from }, { name: "To", value: "rep1@example.com" }, { name: "Subject", value: "Re: Did I get this right?" }], body: { data: b64(m.text) } } }); }
    if (url.includes("/gmail/v1/users/me/messages/m1")) return ok({ internalDate: String(Date.parse("2027-01-05T10:00:00Z")), payload: {
      mimeType: "multipart/alternative", headers: [{ name: "From", value: "Dana Ortiz <dana@ridge.test>" }, { name: "To", value: "rep1@example.com" }, { name: "Subject", value: "Re: next steps" }],
      parts: [{ mimeType: "text/plain", body: { data: b64("Hi,\n\nThe CFO signs anything over $200K.\n\nOn Mon, Rep wrote:\n> Who signs?") } }] } });
    if (url.includes("/gmail/v1/users/me/messages/m2")) return ok({ internalDate: String(Date.parse("2027-01-05T11:00:00Z")), payload: {
      mimeType: "text/plain", headers: [{ name: "From", value: "rep1@example.com" }, { name: "To", value: "dana@ridge.test" }, { name: "Subject", value: "Thanks" }],
      body: { data: b64("Thanks Dana, the CFO signs anything over $200K, got it.") } } });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  const deps = { tokenKey: KEY, publicUrl: "https://verity.test", providers: { google: { clientId: "cid", clientSecret: "cs" } }, fetch: fake };
  let ridgeDeal = "";
  const replies: { from: string; at: string; text: string }[] = [];

  it("puts calendar meetings and buyer emails on the right deal, and reads the buyer's own words for evidence", async () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    const acct = (await db.query("INSERT INTO accounts (tenant_id, name, owner_id, website) VALUES ($1, 'Ridge Test', $2, 'https://www.ridge.test') RETURNING id", [s.tenantA, s.users.rep1])).rows[0].id;
    ridgeDeal = (await db.query("INSERT INTO deals (tenant_id, account_id, owner_id, name, amount, stage, close_date) VALUES ($1,$2,$3,'Ridge Test expansion',150000,'proposal','2027-03-01') RETURNING id",
      [s.tenantA, acct, s.users.rep1])).rows[0].id;
    // Connected earlier; the token is about to expire, so the sync refreshes it first.
    await db.query(`INSERT INTO capture_connections (tenant_id, user_id, provider, encrypted_tokens, token_expires_at) VALUES ($1,$2,'google',$3,$4)`,
      [s.tenantA, s.users.rep1, encryptTokens({ accessToken: "at-1", refreshToken: "rt", expiresAt: new Date(Date.now() + 30_000).toISOString() }, KEY), new Date()]);
    await db.end();

    const stats = await runCaptureSync(pool, deps, gw, { tenantId: s.tenantA, userId: s.users.rep1, provider: "google" }, now);
    expect(stats).toEqual({ meetings: 1, emails: 2, recordings: 0, evidence: 1 });
    expect(calls).toContain("POST https://oauth2.googleapis.com/token");

    const check = new pg.Client({ connectionString: ADMIN_URL });
    await check.connect();
    const acts = (await check.query("SELECT kind, subject, deal_id, evidence_read FROM activities WHERE crm_id LIKE $1 ORDER BY kind", [`%:${s.users.rep1}:%`])).rows;
    expect(acts).toEqual([
      { kind: "email", subject: "Re: next steps", deal_id: ridgeDeal, evidence_read: true },
      { kind: "email", subject: "Thanks", deal_id: ridgeDeal, evidence_read: false },   // our own email is never buyer evidence
      { kind: "meeting", subject: "Ridge pricing review", deal_id: ridgeDeal, evidence_read: false },
    ]);
    const ev = (await check.query("SELECT source_type, speaker, quote, status FROM evidence WHERE deal_id = $1", [ridgeDeal])).rows;
    expect(ev).toEqual([{ source_type: "email", speaker: "dana@ridge.test", quote: "The CFO signs anything over $200K.", status: "verified" }]);
    const conn = (await check.query("SELECT status, stats, encrypted_tokens FROM capture_connections WHERE user_id = $1", [s.users.rep1])).rows[0];
    expect(conn.status).toBe("connected");
    expect(conn.encrypted_tokens).not.toContain("at-2");
    await check.end();

    // A second sync adds nothing and reads nothing twice.
    expect(await runCaptureSync(pool, deps, gw, { tenantId: s.tenantA, userId: s.users.rep1, provider: "google" }, now)).toEqual({ meetings: 0, emails: 0, recordings: 0, evidence: 0 });

    // The settings page shows the connection to its owner only, and says when a provider isn't set up.
    const page = (await app.inject({ url: "/capture", headers: await as("rep1") })).json();
    expect(page.providers.find((p: { provider: string }) => p.provider === "google").connection).toMatchObject({ status: "connected", stats: { meetings: 0 } });
    expect((await app.inject({ url: "/capture", headers: await as("rep2") })).json().providers.every((p: { connection: unknown }) => p.connection === null)).toBe(true);
    expect((await app.inject({ method: "POST", url: "/capture/google/connect", headers: await as("rep1") })).statusCode).toBe(409);
  });

  it("says whose evidence can be acted on: the owner of an open deal", async () => {
    const of = async (who: string) => (await app.inject({ url: `/deals/${ridgeDeal}`, headers: await as(who) })).json().canAct;
    expect(await of("rep1")).toBe(true);
    expect(await of("mgr1")).toBe(false);
  });

  it("saves an after-call note as points to confirm, and counts the buyer's emailed yes", async () => {
    const rep = await as("rep1"), url = `/deals/${ridgeDeal}`;
    const points = [{ questionKey: "process", summary: "Dana said legal starts Monday" }, { questionKey: "process", summary: "They need a PO first" }, { questionKey: "why_now", summary: "They must be live by April" }];
    expect((await app.inject({ method: "POST", url: `${url}/note`, headers: await as("rep2"), payload: { points } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `${url}/note`, headers: rep, payload: { points: [] } })).statusCode).toBe(400);
    // A clock that moves between points, as a real one does.
    let tick = Date.parse("2027-01-05T11:00:00Z");
    const live = buildApp({ pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool), now: () => new Date(tick++) });
    expect((await live.inject({ method: "POST", url: `${url}/note`, headers: rep, payload: { points, heardFrom: "Dana Ortiz" } })).json()).toEqual({ saved: 3, status: "claimed", atRisk: [] });
    const times = await withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, async (db) => (await db.query("SELECT DISTINCT occurred_at FROM evidence WHERE deal_id = $1 AND status = 'claimed'", [ridgeDeal])).rowCount);
    expect(times).toBe(1);     // one conversation, one time
    // A note never clears what the buyer said: it's saved, and the reply names the buyer's words that still stand.
    const said = await withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, async (db) => (await db.query(
      `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
       VALUES ($1,$2,'competition','contradicted','call','call:x','Dana Ortiz','We are still talking to Haulmark.','Still talking to Haulmark','2027-01-02T10:00:00Z','ai') RETURNING id`, [s.tenantA, ridgeDeal])).rows[0].id);
    const again = (await live.inject({ method: "POST", url: `${url}/note`, headers: rep, payload: { points: [{ questionKey: "competition", summary: "Dana said Haulmark is out" }, { questionKey: "champion", summary: "Marcus is pushing for us" }] } })).json();
    expect(again).toEqual({ saved: 2, status: "claimed", atRisk: [{ questionKey: "competition", speaker: "Dana Ortiz", said: "We are still talking to Haulmark." }] });
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query("DELETE FROM evidence WHERE id = $1 OR (deal_id = $2 AND summary IN ('Dana said Haulmark is out', 'Marcus is pushing for us'))", [said, ridgeDeal]);
    await admin.end();
    await live.close();

    // Both points on one question are offered, worded for the buyer. The next meeting brings them up too.
    const mail: { text: string }[] = [];
    const at = new Date("2027-01-05T12:00:00Z");
    const mailApp = buildApp({ pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool), now: () => at,
      notify: { publicUrl: "https://app.test", email: { apiKey: "k", from: "hello@mail.test" }, fetch: (async (_u: string, o: { body: string }) => { mail.push(JSON.parse(o.body)); return new Response("{}"); }) as unknown as typeof fetch } });
    const draft = (await mailApp.inject({ url: `${url}/confirm`, headers: rep })).json().draft as { questionKey: string; statement: string }[];
    expect(draft.map((d) => d.statement)).toEqual(["Legal starts Monday", "You need a PO first", "You must be live by April"]);
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    const meeting = (await db.query("SELECT id FROM activities WHERE deal_id = $1 AND kind = 'meeting'", [ridgeDeal])).rows[0].id;
    const brief = async () => (await mailApp.inject({ url: `/meetings/${meeting}/brief`, headers: rep })).json().brief.toConfirm;
    expect(await brief()).toHaveLength(3);

    // The database stamps answers with the real time, so the claims have to be older than that.
    await db.query("UPDATE evidence SET occurred_at = '2026-01-05T11:00:00Z' WHERE deal_id = $1 AND status = 'claimed'", [ridgeDeal]);
    expect((await mailApp.inject({ method: "POST", url: `${url}/confirm`, headers: rep, payload: { buyerName: "Dana Ortiz", buyerEmail: "Dana@ridge.test", emailIt: true, items: draft } })).json().emailed).toBe(true);
    expect(mail[0]!.text).toContain('reply "yes"');
    // Sent, so it isn't offered again, and the brief says it's waiting.
    expect((await mailApp.inject({ url: `${url}/confirm`, headers: rep })).json().draft).toEqual([]);
    expect((await brief())[0].sentAt).toBeTruthy();
    const sync = (n: string) => runCaptureSync(pool, deps, undefined, { tenantId: s.tenantA, userId: s.users.rep1, provider: "google" }, new Date(n));
    const won = async () => (await db.query("SELECT quote, created_by FROM evidence WHERE deal_id = $1 AND status = 'verified' AND created_by = 'buyer'", [ridgeDeal])).rows;

    // A yes from someone else, or a yes with a condition, confirms nothing.
    replies.push({ from: "other@ridge.test", at: "2027-01-05T13:00:00Z", text: "Yes" }, { from: "dana@ridge.test", at: "2027-01-05T13:05:00Z", text: "Yes, but legal starts Tuesday" });
    await sync("2027-01-05T14:00:00Z");
    expect(await won()).toEqual([]);
    replies.push({ from: "Dana Ortiz <dana@ridge.test>", at: "2027-01-05T15:00:00Z", text: "Yes, that's right.\n\nDana\n\nOn Tue, Rep wrote:\n> - Legal starts Monday, but..." });
    expect((await sync("2027-01-05T16:00:00Z"))!.evidence).toBe(3);
    expect((await won()).map((e) => e.quote).sort()).toEqual(["Legal starts Monday", "You must be live by April", "You need a PO first"]);
    expect(await brief()).toEqual([]);
    await db.end();
    await mailApp.close();
  });

  it("takes transcripts from a recorder webhook, matched to the deal by the attendees", async () => {
    // Every customer has a system user that background work runs as.
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    await db.query("INSERT INTO users (tenant_id, email, name, role, is_system) VALUES ($1, 'system-a@verity.test', 'Selverity system', 'admin', true) ON CONFLICT DO NOTHING", [s.tenantA]);
    await db.end();
    expect((await app.inject({ method: "POST", url: "/capture/hooks", headers: await as("rep1"), payload: { label: "Fireflies" } })).statusCode).toBe(403);
    const hook = (await app.inject({ method: "POST", url: "/capture/hooks", headers: await as("admin"), payload: { label: "Fireflies" } })).json();
    const path = hook.path.replace("/api", "");
    const payload = { title: "Ridge call", occurredAt: "2027-01-05T15:00:00Z", externalId: "ff-1", attendees: ["dana@ridge.test", "pal@gmail.com"],
      lines: [{ speaker: "Marcus Lee", text: "If the numbers hold, I sign it.", at: 3 }, { speaker: "rep1", text: "Great.", at: 8 }] };
    const r = await app.inject({ method: "POST", url: path, payload });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ dealId: ridgeDeal, lines: 2 });
    expect((await app.inject({ method: "POST", url: path, payload })).json()).toEqual({ ok: true, duplicate: true });
    expect((await app.inject({ method: "POST", url: path, payload: { ...payload, externalId: "ff-2", attendees: ["x@nowhere.test"] } })).statusCode).toBe(422);
    expect((await app.inject({ method: "POST", url: `/hooks/recorder/${"a".repeat(64)}`, payload })).statusCode).toBe(404);
    const list = (await app.inject({ url: "/capture", headers: await as("admin") })).json();
    expect(list.hooks).toEqual([expect.objectContaining({ id: hook.id, label: "Fireflies" })]);
    expect(JSON.stringify(list)).not.toContain(path.split("/").pop());   // the address is shown once
    await app.inject({ method: "POST", url: `/capture/hooks/${hook.id}/revoke`, headers: await as("admin"), payload: {} });
    expect((await app.inject({ method: "POST", url: path, payload: { ...payload, externalId: "ff-3" } })).statusCode).toBe(404);
  });
});

describe("proposal builder: branding, sections, forecast", () => {
  let pid = "";
  const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  it("only an admin sets the brand and the section library; everyone sees them", async () => {
    pid = (await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/proposal`, headers: await as("rep1") })).json().id;
    expect((await app.inject({ method: "PUT", url: "/admin/branding", headers: await as("rep1"), payload: { mainColor: "#0F6E6E" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: "/admin/branding", headers: await as("admin"), payload: { logo: "data:text/html;base64,PHNjcmlwdD4=" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/admin/branding", headers: await as("admin"), payload: { mainColor: "red" } })).statusCode).toBe(400);
    const b = (await app.inject({ method: "PUT", url: "/admin/branding", headers: await as("admin"), payload: { companyName: "Acme Routing", mainColor: "#0F6E6E", logo, coverStyle: "brand", sendLine: 40 } })).json();
    expect(b).toMatchObject({ companyName: "Acme Routing", mainColor: "#0F6E6E", coverStyle: "brand", sendLine: 40, discountLimit: 15 });
    expect((await app.inject({ method: "POST", url: "/admin/proposal-library", headers: await as("rep1"), payload: { kind: "security", title: "Security", body: "SOC 2" } })).statusCode).toBe(403);
    const lib = (await app.inject({ method: "POST", url: "/admin/proposal-library", headers: await as("admin"), payload: { kind: "security", title: "Security", body: "SOC 2 Type II", required: true } })).json();
    expect(lib.library).toHaveLength(1);
    const v = (await app.inject({ url: `/proposals/${pid}`, headers: await as("rep1") })).json();
    expect(v.brand).toMatchObject({ companyName: "Acme Routing", logo });
    expect(v.sendLine).toBe(40);
    expect(v.formats.full.sections.map((x: { key: string }) => x.key)).toContain(`lib:${lib.library[0].id}`);
    expect(v.formats.one.sections.map((x: { key: string }) => x.key)).toEqual(["waiting", "today_after", "solution", "value", "next"]);
    expect(v.formats.one.fill).toBeGreaterThan(0);
  });

  it("the rep reorders, hides, edits and adds sections; required ones stay", async () => {
    const h = await as("rep1");
    const v = (await app.inject({ url: `/proposals/${pid}`, headers: h })).json();
    const libKey = v.formats.full.sections.find((x: { key: string }) => x.key.startsWith("lib:")).key;
    expect((await app.inject({ method: "PUT", url: `/proposals/${pid}/layout`, headers: h, payload: { format: "full", items: [{ key: "cover" }, { key: libKey, hidden: true }] } })).statusCode).toBe(409);
    expect((await app.inject({ method: "PUT", url: `/proposals/${pid}/layout`, headers: h, payload: { format: "full", items: [{ key: "nonsense" }] } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: `/proposals/${pid}/layout`, headers: await as("rep2"), payload: { format: "one", items: [] } })).statusCode).toBe(404);
    const r = (await app.inject({ method: "PUT", url: `/proposals/${pid}/layout`, headers: h, payload: { format: "one", items: [
      { key: "value", heading: "What it's worth", layout: "chart" }, { key: "waiting", hidden: true }, { key: "custom:abc", title: "A word from our CEO", text: "We'd love to work with you." },
    ] } })).json();
    expect(r.formats.one.sections.map((x: { key: string; hidden: boolean }) => [x.key, x.hidden])).toEqual([["value", false], ["waiting", true], ["custom:abc", false]]);
    expect(r.formats.one.sections[0]).toMatchObject({ heading: "What it's worth", layout: "chart", source: "edited" });
    expect(r.formats.one.sections[2]).toMatchObject({ name: "A word from our CEO", text: "We'd love to work with you.", source: "custom" });
  });

  it("Selverity changes a section on request, without AI where a rule will do", async () => {
    const h = await as("rep1");
    const a = (await app.inject({ method: "POST", url: `/proposals/${pid}/assist`, headers: h, payload: { format: "full", key: "roi", action: "chart" } })).json();
    expect(a.proposal.formats.full.sections.find((x: { key: string }) => x.key === "roi").layout).toBe("chart");
    expect((await app.inject({ method: "POST", url: `/proposals/${pid}/assist`, headers: h, payload: { format: "full", key: "pricing", action: "chart" } })).statusCode).toBe(409);
    const rw = (await app.inject({ method: "POST", url: `/proposals/${pid}/assist`, headers: h, payload: { format: "full", key: "roi", action: "rewrite", instruction: "Punchier" } })).json();
    expect(rw.proposal.formats.full.sections.find((x: { key: string }) => x.key === "roi")).toMatchObject({ text: "Every week you wait costs real money.", layout: "text" });
    expect((await app.inject({ method: "POST", url: `/proposals/${pid}/assist`, headers: h, payload: { format: "full", key: "roi", action: "rewrite" } })).statusCode).toBe(400);
  });

  it("the forecast uses the one-pager's initial number, then the full proposal's priced actual", async () => {
    const h = await as("rep1");
    expect((await app.inject({ method: "PATCH", url: `/proposals/${pid}`, headers: h, payload: { initialAmount: 70000 } })).json().forecastNumbers.initial).toBe(70000);
    let v = (await app.inject({ method: "POST", url: `/proposals/${pid}/forecast`, headers: h, payload: { basis: "initial" } })).json();
    expect(v.forecastNumbers).toMatchObject({ basis: "initial", dealAmount: 70000 });
    expect(v.formats.one.facts.value === null || v.formats.one.facts.value.investmentIsInitial).toBe(true);
    v = (await app.inject({ method: "POST", url: `/proposals/${pid}/forecast`, headers: h, payload: { basis: "actual" } })).json();
    expect(v.forecastNumbers).toMatchObject({ basis: "actual", dealAmount: 80000, actual: 80000 });
    expect((await app.inject({ method: "POST", url: `/proposals/${pid}/forecast`, headers: await as("rep2"), payload: { basis: "initial" } })).statusCode).toBe(404);
  });
});

describe("accounts and deals landing pages", () => {
  it("the accounts home sorts accounts by what to do and only shows what the user can see", async () => {
    const r = (await app.inject({ url: "/home/accounts", headers: await as("rep1") })).json();
    expect(r.scope).toBe("mine");
    expect(r.stats.accounts).toBe(r.accounts.length);
    for (const a of r.accounts) expect(["press", "build", "protect", "park"]).toContain(a.zone);
    const rep2 = (await app.inject({ url: "/home/accounts?scope=all", headers: await as("rep2") })).json();
    expect(rep2.scope).toBe("mine"); // reps only get their own territory
    const mine = new Set(r.accounts.map((a: { id: string }) => a.id));
    expect(rep2.accounts.some((a: { id: string; name: string }) => mine.has(a.id) && a.name === "Cockpit Co")).toBe(false);
  });

  it("the deals home compares the call with the evidence, by category", async () => {
    const r = (await app.inject({ url: "/home/deals", headers: await as("rep1") })).json();
    expect(r.cats.map((c: { key: string }) => c.key)).toEqual(["commit", "best_case", "pipeline"]);
    for (const c of r.cats) expect(c.backed).toBeLessThanOrEqual(c.call);
    expect(r.deals.every((d: { mine: boolean }) => d.mine)).toBe(true);
    expect((await app.inject({ url: "/home/deals?scope=team", headers: await as("rep1") })).json().scope).toBe("mine"); // the team view is for managers
    const team = (await app.inject({ url: "/home/deals?scope=team", headers: await as("mgr1") })).json();
    expect(team.isLead).toBe(true);
    expect(team.deals.length).toBeGreaterThanOrEqual(r.deals.length);
  });
});

describe("one page per company", () => {
  const get = async (who: string, url: string) => app.inject({ url, headers: await as(who) });
  it("opens the same company from the account or any of its deals", async () => {
    const mine = (await get("rep1", "/deals")).json() as { id: string; name: string; account_id: string | null }[];
    const deal = mine.find((d) => d.account_id)!;
    const byDeal = await get("rep1", `/deals/${deal.id}/company`), byAccount = await get("rep1", `/accounts/${deal.account_id}/company`);
    expect(byDeal.statusCode).toBe(200);
    expect(byDeal.json()).toEqual(byAccount.json());
    const h = byDeal.json();
    expect(h.canLink).toBe(false);
    const row = h.deals.find((d: { id: string }) => d.id === deal.id);
    expect(row.mine).toBe(true);
    if (!row.isClosed) expect(row.question).toBeTruthy();
    // Someone who can't see the deal can't see its page either, and a made-up address is simply not found.
    expect((await get("rep1", "/accounts/nope/company")).statusCode).toBe(404);
    expect((await get("rep1", "/deals/00000000-0000-4000-8000-000000000000/company")).statusCode).toBe(404);
  });
  it("shows only what the person may see", async () => {
    const mine = (await get("rep1", "/deals")).json() as { id: string }[], theirs = (await get("rep2", "/deals")).json() as { id: string }[];
    const hidden = theirs.find((d) => !mine.some((m) => m.id === d.id))!;
    expect((await get("rep1", `/deals/${hidden.id}/company`)).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/deals/${hidden.id}/account`, headers: await as("rep1"), payload: { website: "example.com" } })).statusCode).toBe(404);
  });
  it("gives a deal its company, using one that's already there, and only for the deal's owner", async () => {
    const me = (await get("rep1", "/me")).json().id as string;
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const tenant = (await admin.query("SELECT tenant_id FROM users WHERE id = $1", [me])).rows[0].tenant_id;
    const ids: string[] = [];
    for (const n of ["Loose One", "Loose Two"]) ids.push((await admin.query("INSERT INTO deals (tenant_id, name, owner_id, amount, stage, close_date, crm_id) VALUES ($1,$2,$3,5000,'discovery','2030-01-15',$2) RETURNING id", [tenant, n, me])).rows[0].id);
    try {
      expect((await get("rep1", `/deals/${ids[0]}/company`)).json()).toMatchObject({ account: null, name: "Loose One", canLink: true });
      const link = async (who: string, id: string, website: string) => app.inject({ method: "POST", url: `/deals/${id}/account`, headers: await as(who), payload: { website } });
      expect((await link("mgr1", ids[0]!, "looseco.com")).statusCode).toBe(404);
      expect((await link("rep1", ids[0]!, "gmail.com")).statusCode).toBe(400);
      const one = await link("rep1", ids[0]!, "https://www.looseco.com/about"), two = await link("rep1", ids[1]!, "looseco.com");
      expect([one.statusCode, two.statusCode]).toEqual([201, 200]);
      expect(two.json().id).toBe(one.json().id);
      const h = (await get("rep1", `/accounts/${one.json().id}/company`)).json();
      expect(h.deals.map((d: { name: string }) => d.name)).toEqual(["Loose One", "Loose Two"]);
      expect(h.account.website).toBe("looseco.com");
      const steps = (await get("rep1", "/home/steps")).json(), sum = (xs: { amount: number }[]) => xs.reduce((a, x) => a + x.amount, 0);
      expect(steps.open).toBe(sum(steps.stageSteps));
      expect(steps.open).toBe(sum(steps.buyerSteps));
      await admin.query("UPDATE deals SET account_id = NULL WHERE id = ANY($1::uuid[])", [ids]);
      await admin.query("DELETE FROM accounts WHERE id = $1", [one.json().id]);
    } finally { await admin.query("DELETE FROM deals WHERE id = ANY($1::uuid[])", [ids]); await admin.end(); }
  });
});

describe("account personality: moves, asks and Vertical Studio", () => {
  let acc = "", other = "", deal = "", trucking = "", itTrait = "";
  /** A recorded call where the buyer says it. */
  const buyerSaid = async (dealId: string, who: string, text: string) => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    const call = (await db.query("INSERT INTO calls (tenant_id, deal_id, source, title, occurred_at, uploaded_by, external_ref) VALUES ($1,$2,'zoom','Sign-off','2026-11-19T15:00:00Z',$3,'t:said') RETURNING id", [s.tenantA, dealId, s.users.rep1])).rows[0].id;
    await db.query("INSERT INTO transcript_lines (tenant_id, call_id, seq, at_seconds, at_label, speaker, side, text) VALUES ($1,$2,1,3,'0:03',$3,'buyer',$4)", [s.tenantA, call, who, text]);
    await db.end();
  };
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await installVerticalLibrary(admin, s.tenantA);
    acc = (await admin.query("INSERT INTO accounts (tenant_id, name, owner_id, industry, size_value) VALUES ($1,'Haulright Freight',$2,'Regional truckload carrier',800) RETURNING id", [s.tenantA, s.users.rep1])).rows[0].id;
    other = (await admin.query("INSERT INTO accounts (tenant_id, name, owner_id, industry, size_value) VALUES ($1,'Smallhaul Trucking',$2,'Trucking',60) RETURNING id", [s.tenantA, s.users.rep2])).rows[0].id;
    deal = (await admin.query("INSERT INTO deals (tenant_id, owner_id, name, amount, stage, close_date, account_id) VALUES ($1,$2,'Haulright Freight',90000,'proposal','2027-11-20',$3) RETURNING id", [s.tenantA, s.users.rep1, acc])).rows[0].id;
    const plan = (await admin.query("INSERT INTO account_plans (tenant_id, account_id, priority_text, priority_source) VALUES ($1,$2,'Cut empty miles','call') RETURNING id", [s.tenantA, acc])).rows[0].id;
    for (const [name, title, role] of [["Pat Lane", "VP Operations", "champion"], ["Sam Cole", "CFO", "economic_buyer"], ["Jo Park", "CIO", null]] as const) {
      await admin.query("INSERT INTO plan_stakeholders (tenant_id, plan_id, name, title, source, confirmed_role, email) VALUES ($1,$2,$3,$4,'crm',$5,$6)", [s.tenantA, plan, name, title, role, `${name.split(" ")[0]!.toLowerCase()}@haulright.example`]);
    }
    await admin.query(`INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
      VALUES ($1,$2,'why_change','verified','call','call:1','Pat Lane','We run too many empty miles.','Empty miles','2026-12-01','sync')`, [s.tenantA, deal]);
    trucking = (await admin.query("SELECT id FROM vertical_nodes WHERE tenant_id = $1 AND key = 'trucking'", [s.tenantA])).rows[0].id;
    itTrait = (await admin.query("SELECT id FROM vertical_traits WHERE node_id = $1 AND key = 'role.it'", [trucking])).rows[0].id;
    await admin.end();
  });

  it("places the account in its vertical and turns the profile into moves and warnings", async () => {
    const r = (await app.inject({ url: `/accounts/${acc}/moves`, headers: await as("rep1") })).json();
    expect(r.personality.node).toBe("Regional carrier");
    expect(r.personality.label).toMatch(/^Regional carrier/);
    expect(r.personality.warnings.some((w: { kind: string }) => w.kind === "timing")).toBe(true);   // Nov 20 is peak season
    expect(r.moves.map((m: { key: string }) => m.key)).toContain("date");
    const jo = r.moves.find((m: { source: string; title: string }) => m.source === "trait" && m.title.includes("Jo Park"));
    expect(jo.person).toBe("Pat Lane");                   // ask the champion for the introduction
    expect(r.personality.traits.find((t: { text: string }) => /Director of Operations/.test(t.text)).state).toBe("confirmed");
    expect((await app.inject({ url: `/accounts/${acc}/moves`, headers: await as("rep2") })).statusCode).toBe(404);
  });

  it("an ask is recorded, and only counts once the buyer's own words are confirmed", async () => {
    const h = await as("rep1");
    const sent = await app.inject({ method: "POST", url: `/accounts/${acc}/asks`, headers: h, payload: { moveKey: "date", personName: "Pat Lane", channel: "email", askText: "Pat, who signs and in what order?" } });
    expect(sent.statusCode).toBe(201);
    const id = sent.json().id;
    expect(sent.json().moves.moves.find((m: { key: string }) => m.key === "date").state).toBe("asked");
    expect((await app.inject({ method: "POST", url: `/asks/${id}/verify`, headers: h })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/asks/${id}/answer`, headers: await as("rep2"), payload: { text: "Ops, then Sam.", from: "Pat Lane" } })).statusCode).toBe(404);
    const ans = (await app.inject({ method: "POST", url: `/asks/${id}/answer`, headers: h, payload: { text: "Ops signs first, then Sam. Legal takes two weeks.", from: "Pat Lane" } })).json();
    expect(ans.moves.find((m: { key: string }) => m.key === "date").state).toBe("answered");
    // Typed by the rep, and no call or email has it: saved on the deal as something to confirm, once.
    const held = (await app.inject({ method: "POST", url: `/asks/${id}/verify`, headers: h })).json();
    expect(held.toConfirm).toMatchObject({ dealId: deal, from: "Pat Lane" });
    expect(held.moves.find((m: { key: string }) => m.key === "date")).toMatchObject({ state: "answered", lastAsk: { toConfirm: true } });
    await app.inject({ method: "POST", url: `/asks/${id}/verify`, headers: h });
    const mine = async () => (await app.inject({ url: `/deals/${deal}`, headers: h })).json().evidence.filter((e: { source_ref: string }) => e.source_ref === `ask:${id}`);
    expect(await mine()).toMatchObject([{ status: "claimed", source_type: "rep_entry" }]);
    // The buyer is then asked to confirm it, and the reply is linked.
    expect((await app.inject({ url: `/deals/${deal}/confirm`, headers: h })).json().draft).toContainEqual({ questionKey: "process", askId: id, statement: "Ops signs first, then Sam. Legal takes two weeks." });
    // Once a call has the buyer saying it, it counts.
    await buyerSaid(deal, "Pat Lane", "So, ops signs first, then Sam. Legal takes two weeks, usually.");
    const after = (await app.inject({ method: "POST", url: `/asks/${id}/verify`, headers: h })).json();
    expect(after.toConfirm).toBeUndefined();
    expect(after.moves.some((m: { key: string }) => m.key === "date")).toBe(false);
    expect(await mine()).toContainEqual(expect.objectContaining({ status: "verified" }));
    const task = (await app.inject({ method: "POST", url: `/accounts/${acc}/asks`, headers: h, payload: { moveKey: "signs", personName: "Sam Cole", channel: "task", askText: "Sam, who signs?" } })).json();
    expect(task.crmTask.ok).toBe(false);                 // no HubSpot here: saved as a Selverity task
  });

  it("a rep can mark a trait as not true at their account, and take it back", async () => {
    const h = await as("rep1");
    const t = (await app.inject({ url: `/accounts/${acc}/moves`, headers: h })).json().personality.traits.find((x: { kind: string }) => x.kind === "calendar");
    const diff = (await app.inject({ method: "POST", url: `/accounts/${acc}/traits/${t.id}`, headers: h, payload: { state: "different" } })).json();
    expect(diff.personality.traits.find((x: { id: string }) => x.id === t.id).state).toBe("different");
    expect((await app.inject({ method: "POST", url: `/accounts/${acc}/traits/${t.id}`, headers: await as("rep2"), payload: { state: "different" } })).statusCode).toBe(404);
    const back = (await app.inject({ method: "POST", url: `/accounts/${acc}/traits/${t.id}`, headers: h, payload: { state: "clear" } })).json();
    expect(back.personality.traits.find((x: { id: string }) => x.id === t.id).state).not.toBe("different");
  });

  it("Vertical Studio is for admins and RevOps; the engine view is for leaders", async () => {
    expect((await app.inject({ url: "/admin/verticals", headers: await as("rep1") })).statusCode).toBe(403);
    expect((await app.inject({ url: "/admin/verticals", headers: await as("mgr1") })).statusCode).toBe(403);
    expect((await app.inject({ url: `/admin/personality/${acc}`, headers: await as("rep1") })).statusCode).toBe(403);
    const eng = (await app.inject({ url: `/admin/personality/${acc}`, headers: await as("admin") })).json();
    expect(eng.node.name).toBe("Regional carrier");
    expect(eng.benchmarks.source).toBe("research");
    const v = (await app.inject({ url: "/admin/verticals", headers: await as("admin") })).json();
    expect(v.stats.verticals).toBeGreaterThan(20);
  });

  it("adding a vertical: Selverity drafts, an admin reviews every trait, then publishes", async () => {
    const h = await as("admin");
    const made = await app.inject({ method: "POST", url: "/admin/verticals", headers: h, payload: { parentId: trucking, name: "Tanker carrier", synonyms: ["tanker", "hazmat carrier"], sizeUnit: "trucks" } });
    expect(made.statusCode).toBe(201);
    expect(made.json().drafted.count).toBe(3);
    const id = made.json().id;
    const d = (await app.inject({ url: `/admin/verticals/${id}`, headers: h })).json();
    expect(d.traits.every((t: { status: string }) => t.status === "draft")).toBe(true);
    expect(d.traits.some((t: { termProposed: boolean }) => t.termProposed)).toBe(true);   // "Safety director" is new to this library
    expect((await app.inject({ method: "POST", url: `/admin/verticals/${id}/publish`, headers: h })).statusCode).toBe(409);
    for (const t of d.traits) await app.inject({ method: "PATCH", url: `/admin/traits/${t.id}`, headers: h, payload: { status: t.kind === "measure" ? "dropped" : "accepted" } });
    const pub = await app.inject({ method: "POST", url: `/admin/verticals/${id}/publish`, headers: h });
    expect(pub.json()).toMatchObject({ ok: true, version: 1 });
    expect((await app.inject({ method: "POST", url: "/admin/verticals", headers: h, payload: { parentId: trucking, name: "Tanker carrier" } })).statusCode).toBe(409);
  });

  it("when two reps mark the same trait not true, the Studio suggests a change; nothing changes until an admin approves", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query("INSERT INTO account_trait_states (tenant_id, account_id, trait_id, state, set_by) VALUES ($1,$2,$3,'different',$4),($1,$5,$3,'different',$6)", [s.tenantA, acc, itTrait, s.users.rep1, other, s.users.rep2]);
    await admin.end();
    const h = await as("admin");
    const v = (await app.inject({ url: "/admin/verticals", headers: h })).json();
    const sug = v.suggestions.find((x: { traitId: string }) => x.traitId === itTrait);
    expect(sug.head).toMatch(/^2 reps/);
    expect((await app.inject({ method: "POST", url: `/admin/vertical-suggestions/${itTrait}`, headers: await as("rep1"), payload: { decision: "accepted" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: `/admin/vertical-suggestions/${itTrait}`, headers: h, payload: { decision: "accepted" } })).statusCode).toBe(200);
    const again = (await app.inject({ url: "/admin/verticals", headers: h })).json();
    expect(again.suggestions.some((x: { traitId: string }) => x.traitId === itTrait)).toBe(false);
  });

  it("a Signals check item becomes a move, and the buyer's answer moves it into their words", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const iid = (await admin.query("INSERT INTO account_initiatives (tenant_id, account_id, title, outside_quote, outside_source, status) VALUES ($1,$2,'One data platform by 2027','We are moving to one data platform.','Jo Park, CIO · LinkedIn','ask') RETURNING id", [s.tenantA, acc])).rows[0].id;
    await admin.end();
    const h = await as("rep1");
    const m = (await app.inject({ url: `/accounts/${acc}/moves`, headers: h })).json().moves.find((x: { key: string }) => x.key === `init:${iid}`);
    expect(m.source).toBe("signal");
    expect(m.ask).toContain("Jo Park");
    const id = (await app.inject({ method: "POST", url: `/accounts/${acc}/asks`, headers: h, payload: { moveKey: m.key, personName: "Pat Lane", channel: "call", askText: m.ask } })).json().id;
    await app.inject({ method: "POST", url: `/asks/${id}/answer`, headers: h, payload: { text: "Yes, routing has to feed that platform.", from: "Pat Lane" } });
    const held = (await app.inject({ method: "POST", url: `/asks/${id}/verify`, headers: h })).json();
    expect(held.moves.some((x: { key: string }) => x.key === m.key)).toBe(true);     // typed by the rep: not yet
    // The buyer confirms it from their inbox. It isn't one of the deal's questions, so it changes the account only.
    const sent: { text: string }[] = [];
    const mail = buildApp({ pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool), now: () => new Date("2026-11-20T12:00:00Z"),
      notify: { publicUrl: "https://app.test", email: { apiKey: "k", from: "hello@mail.test" }, fetch: (async (_u: string, o: { body: string }) => { sent.push(JSON.parse(o.body)); return new Response("{}"); }) as unknown as typeof fetch } });
    const draft = (await mail.inject({ url: `/deals/${deal}/confirm`, headers: h })).json().draft.find((x: { askId: string | null }) => x.askId === id);
    const site = (await mail.inject({ url: `/accounts/${acc}`, headers: h })).json().account?.website ?? "buyer-co.test";
    const { link } = (await mail.inject({ method: "POST", url: `/deals/${deal}/confirm`, headers: h, payload: { buyerName: "Pat Lane", buyerEmail: `pat@${site}`, emailIt: true, items: [draft] } })).json();
    const page = (await mail.inject({ url: link })).json();
    expect((await mail.inject({ method: "POST", url: link, payload: { answers: [{ id: page.items[0].id, answer: "confirmed" }], key: sent[0]!.text.match(/#k=([0-9a-f]{64})/)![1] } })).json().checked).toBe(true);
    await mail.close();
    const after = (await app.inject({ url: `/accounts/${acc}/moves`, headers: h })).json();
    expect(after.moves.some((x: { key: string }) => x.key === m.key)).toBe(false);
    const cockpit = (await app.inject({ url: `/accounts/${acc}/cockpit`, headers: h })).json();
    expect(JSON.stringify(cockpit)).toContain("routing has to feed that platform");
  });

  it("the starter library only adds what is missing, so a customer's edits are kept", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const again = await installVerticalLibrary(admin, s.tenantA);
    expect(again).toEqual({ nodes: 0, traits: 0 });
    expect((await admin.query("SELECT strength FROM vertical_traits WHERE id = $1", [itTrait])).rows[0].strength).toBe("sometimes");
    await admin.end();
  });
});

describe("the customer's own buyer journey", () => {
  it("everyone reads it; only admins and RevOps change it, within the core rules, after a preview of which deals move", async () => {
    const rep = await as("rep1"), admin = await as("admin");
    const j = (await app.inject({ url: "/journey", headers: rep })).json();
    expect(j).toMatchObject({ canEdit: false, journey: { kind: "default" } });
    expect(j.templates.map((t: { key: string }) => t.key)).toEqual(["default", "transactional", "enterprise"]);
    expect(j.coreRules.length).toBeGreaterThan(5);
    const transactional = j.templates[1].gates;
    expect((await app.inject({ method: "POST", url: "/journey/preview", headers: rep, payload: { gates: transactional } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: "/journey", headers: rep, payload: { gates: transactional } })).statusCode).toBe(403);

    // A gate a rep's claim could clear breaks the core rules: previewed with the reason, refused on save.
    const bad = structuredClone(transactional);
    bad[1].requires = { kind: "verified_or_claimed", question: "why_change" };
    const p = (await app.inject({ method: "POST", url: "/journey/preview", headers: admin, payload: { gates: bad } })).json();
    expect(p.problems).toEqual(['Gate "Qualify": it must need something the buyer verified. A rep\'s claim alone can\'t clear it.']);
    expect(p.impact).toBeNull();
    expect((await app.inject({ method: "PUT", url: "/journey", headers: admin, payload: { gates: bad } })).statusCode).toBe(422);

    // A renamed transactional journey is fine: preview, save, and the deal's gates follow it.
    transactional[1].label = "First real conversation";
    const ok = (await app.inject({ method: "POST", url: "/journey/preview", headers: admin, payload: { gates: transactional, basedOn: "transactional" } })).json();
    expect(ok.problems).toEqual([]);
    expect(ok.impact.back + ok.impact.forward + ok.impact.unchanged).toBeGreaterThan(0);
    const saved = await app.inject({ method: "PUT", url: "/journey", headers: admin, payload: { gates: transactional, basedOn: "transactional", note: "Shorter cycle" } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().version).toBe(1);
    const after = (await app.inject({ url: "/journey", headers: rep })).json();
    expect(after.journey).toMatchObject({ kind: "custom", version: 1, basedOn: "transactional" });
    expect(after.history[0]).toMatchObject({ version: 1, note: "Shorter cycle", gates: 4 });
    const g = (await app.inject({ url: `/deals/${s.deals.rep1}/gates`, headers: rep })).json();
    expect(g.gates.map((x: { label: string }) => x.label)).toEqual(["Target", "First real conversation", "Agree terms", "Close"]);

    // The database itself refuses a rep's write and any edit of a saved version.
    await expect(withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, (db) =>
      db.query("INSERT INTO tenant_journey_versions (tenant_id, version, gates, based_on) VALUES ($1, 99, '[]', 'x')", [s.tenantA]))).rejects.toThrow(/row-level security/);
    await expect(withContext(pool, { tenantId: s.tenantA, userId: s.users.admin }, (db) =>
      db.query("UPDATE tenant_journey_versions SET note = 'changed'"))).rejects.toThrow(/permission denied|permanent/);

    // Back to the standard journey for the tests that follow.
    expect((await app.inject({ method: "PUT", url: "/journey", headers: admin, payload: { gates: j.templates[0].gates, basedOn: "default" } })).json().version).toBe(2);
  });
});

describe("Ask", () => {
  type Answer = { by: string; headline: string | null; notice: string | null; lines: { text: string; kind: string; cites: string[] }[]; sources: { id: string; ref: string; quote: string }[];
    panels: { panel: string; id: string; name: string }[]; choices: unknown[]; context: { dealId: string | null; panel: string } };
  const ask = async (who: Parameters<typeof as>[0], payload: object, on = app) => (await on.inject({ method: "POST", url: "/ask", headers: await as(who), payload }));

  it("opens the panel Claude picks and shows only the lines the evidence supports", async () => {
    askCalls = [];
    const a = (await ask("rep1", { message: "Who signs, and are they ready?" })).json() as Answer;
    // The prompt named no deal, so Claude chose one first and answered once Selverity had looked it up.
    expect(askCalls.length).toBe(2);
    expect(askCalls[0]).toContain("none looked up yet");
    expect(askCalls[1]).toContain("If the numbers hold, I sign it.");
    expect(a.by).toBe("claude");
    expect(a.panels).toMatchObject([{ panel: "evidence", id: s.deals.rep1, name: "Rep1 deal" }]);
    expect(a.lines.map((l) => l.text)).toEqual(['Marcus Lee said "If the numbers hold, I sign it."', "No buyer has said why now yet."]);
    expect(a.sources).toHaveLength(1);
    expect(a.sources[0]!.quote).toContain("I sign it");
    expect(a.headline).toMatch(/^Rep1 deal: the buyer has confirmed \d of 8 questions/);
    expect(a.context).toMatchObject({ dealId: s.deals.rep1, panel: "evidence" });
  });

  it("never tells Claude about, or opens, a deal the person can't see", async () => {
    askCalls = [];
    const a = (await ask("rep1", { message: "Tell me about someone else", context: { dealId: s.deals.rep2 } })).json() as Answer;
    expect(askCalls.join()).not.toContain("Rep2 deal");
    expect(askCalls.join()).not.toContain("Other customer deal");
    expect(a.panels).toEqual([]);
    expect(a.choices).toEqual([]);
    const b = (await ask("rep1", { message: "Tell me about the evidence for Rep2" })).json() as Answer;
    expect(JSON.stringify(b)).not.toContain("Rep2 deal");
  });

  it("answers from the records when Claude's reply can't be read, and says so", async () => {
    const a = (await ask("rep1", { message: "garbled evidence for Rep1" })).json() as Answer;
    expect(a).toMatchObject({ by: "app", panels: [{ panel: "evidence", id: s.deals.rep1 }] });
    expect(a.notice).toContain("Claude didn't answer");
    expect(a.lines.some((l) => l.kind === "buyer" && l.cites.length === 1)).toBe(true);
  });

  it("works without Claude, keeps the subject of a follow-up, and saves nothing", async () => {
    const plain = buildApp({ pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool), now: () => new Date("2027-01-10T12:00:00Z") });
    const one = (await ask("rep1", { message: "Tell me about the evidence for Rep1" }, plain)).json() as Answer;
    expect(one).toMatchObject({ by: "app", notice: null, panels: [{ panel: "evidence", id: s.deals.rep1 }] });
    const two = (await ask("rep1", { message: "What gate is it at?", context: one.context }, plain)).json() as Answer;
    expect(two.panels).toMatchObject([{ panel: "journey", id: s.deals.rep1 }]);
    const change = (await ask("rep1", { message: "Delete the Rep1 amount" }, plain)).json() as Answer;
    expect(change.lines[0]!.text).toContain("amount and stage come from your CRM");
    const lead = (await ask("mgr1", { message: "How is the team forecast?" }, plain)).json() as Answer;
    expect(lead.panels).toMatchObject([{ panel: "team_forecast" }]);
    expect((await ask("rep1", { message: " " }, plain)).statusCode).toBe(400);
    const st = (await plain.inject({ url: "/ask/starters", headers: await as("rep1") })).json();
    expect(st).toMatchObject({ claude: false });
    expect(st.starters[0]).toMatch(/^Tell me about the evidence for /);
    expect(JSON.stringify(st)).not.toContain("Rep2 deal");
    await plain.close();
  });

  it("opens forms filled in from the prompt, and saves nothing until the person does", async () => {
    const evidence = async () => (await app.inject({ url: `/deals/${s.deals.rep1}`, headers: await as("rep1") })).json().evidence.length;
    const before = await evidence();
    const told = (await ask("rep1", { message: "Let me tell you about Rep1: they save money" })).json();
    // Claude made up an amount, so the person's own words are used instead, and its "Saved it." never shows.
    expect(told).toMatchObject({ by: "claude", panels: [{ panel: "log", id: s.deals.rep1, fill: { questionKey: "worth", summary: "Let me tell you about Rep1: they save money" } }] });
    expect(JSON.stringify(told)).not.toMatch(/700,000|Saved it/);
    expect(await evidence()).toBe(before);

    const plain = buildApp({ pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool), now: () => new Date("2027-01-10T12:00:00Z") });
    // A buyer's name finds their deals. Marcus is on more than one, so it asks which, then goes with the one being discussed.
    const many = (await ask("rep1", { message: "Marcus said legal starts Monday" }, plain)).json();
    expect(many.panels).toEqual([]);
    expect(many.choices.map((c: { dealId: string }) => c.dealId)).toContain(s.deals.rep1);
    const byName = (await ask("rep1", { message: "Marcus said legal starts Monday", context: { dealId: s.deals.rep1 } }, plain)).json();
    expect(byName.panels).toMatchObject([{ panel: "log", id: s.deals.rep1, fill: { questionKey: "process" } }]);
    // A manager can see the deal but doesn't own it.
    const boss = (await ask("mgr1", { message: "Change the Rep1 close date to 2027-02-01" }, plain)).json();
    expect(boss.panels).toMatchObject([{ panel: "evidence" }]);
    expect(boss.lines[0].text).toBe("Only the deal's owner, rep1, can do that.");
    // rep2 already submitted week 1.
    const sent = (await ask("rep2", { message: "Submit my forecast at 80k" }, plain)).json();
    expect(sent.panels).toMatchObject([{ panel: "forecast" }]);
    expect(sent.lines[0].text).toContain("already in and locked");
    await plain.close();
  });

  it("opens a card for any change in the app, saves it only when told to, and through that route's own checks", async () => {
    const plain = buildApp({ pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool), now: () => new Date("2027-01-10T12:00:00Z") });
    const doIt = async (who: Parameters<typeof as>[0], payload: object) => plain.inject({ method: "POST", url: "/ask/do", headers: await as(who), payload });
    const q = (sql: string, args: unknown[] = []) => withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, async (db) => (await db.query(sql, args)).rows);
    const [crm] = await q("INSERT INTO crm_update_proposals (tenant_id, deal_id, field, current_value, proposed_value, reason, source_ref, quote) VALUES ($1, $2, 'next_step', NULL, 'Send the order form', 'Heard on a call', 'call:x', 'Send it over') RETURNING id", [s.tenantA, s.deals.rep1]);

    // Asking opens the card. Nothing changes until it's confirmed.
    const a = (await ask("rep1", { message: "Approve the CRM updates" }, plain)).json();
    expect(a.panels).toMatchObject([{ panel: "change", id: "approve_crm", change: { chosen: expect.arrayContaining([crm.id]) } }]);
    expect((await q("SELECT status FROM crm_update_proposals WHERE id = $1", [crm.id]))[0].status).toBe("pending");
    // Someone else's update can't be approved by knowing its id, and a second save finds it already decided.
    expect((await doIt("rep2", { action: "approve_crm", targetIds: [crm.id] })).statusCode).toBe(409);
    const ok = await doIt("rep1", { action: "approve_crm", targetIds: [crm.id] });
    expect(ok.json().saved).toContain("Send the order form");
    expect((await q("SELECT next_step FROM deals WHERE id = $1", [s.deals.rep1]))[0].next_step).toBe("Send the order form");
    expect((await doIt("rep1", { action: "approve_crm", targetIds: [crm.id] })).statusCode).toBe(409);

    // Admin changes stay with admins, whether asked for or sent straight to the route.
    const rep = (await ask("rep1", { message: "Give rep2 Vibe access" }, plain)).json();
    expect(rep.panels).toEqual([]);
    expect(rep.lines[0].text).toBe("Only an admin can do that.");
    expect((await doIt("rep1", { action: "user_edit", targetIds: [s.users.rep1], values: { vibeAccess: "yes" } })).statusCode).toBe(403);
    const admin = (await ask("admin", { message: "Give rep2 Vibe access" }, plain)).json();
    expect(admin.panels[0].change).toMatchObject({ action: "user_edit", chosen: [s.users.rep2], values: { vibeAccess: "yes" } });
    expect((await doIt("admin", { action: "user_edit", targetIds: [s.users.rep2], values: { vibeAccess: "yes" } })).statusCode).toBe(200);
    expect((await doIt("admin", { action: "user_edit", targetIds: [s.users.rep2], values: { vibeAccess: "yes" } })).json().error).toContain("nothing to save");
    expect((await doIt("admin", { action: "user_edit", targetIds: [s.users.rep2], values: { vibeAccess: "no" } })).statusCode).toBe(200);
    expect((await doIt("admin", { action: "user_edit", targetIds: [s.users.rep2], values: { role: "owner" } })).statusCode).toBe(400);
    expect((await doIt("rep2", { action: "vibe_decide", targetIds: ["x"], values: { act: "publish" } })).statusCode).toBe(403);
    expect((await doIt("admin", { action: "drop_tables" })).statusCode).toBe(404);
    await plain.close();
  });

  it("treats a typed \"confirm\" on evidence as a question for the buyer, and confirms only their own words", async () => {
    const plain = buildApp({ pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool), now: () => new Date("2027-01-10T12:00:00Z") });
    const none = (await ask("rep1", { message: "confirm", context: { dealId: s.deals.rep1 } }, plain)).json();
    expect(none.panels).toMatchObject([{ panel: "confirm", id: s.deals.rep1 }]);
    expect(none.lines[0].text).toContain("Only the buyer's own words can confirm evidence");
    const lost = (await ask("rep1", { message: "yes" }, plain)).json();
    expect(lost.panels).toEqual([]);
    expect(lost.lines[0].text).toContain("Nothing is waiting to be saved");
    await plain.close();
  });

  it("lets only the owner change a deal's next step, close date and category, and queues the CRM write-back", async () => {
    const put = async (who: Parameters<typeof as>[0], payload: object) => app.inject({ method: "PUT", url: `/deals/${s.deals.rep1}/basics`, headers: await as(who), payload });
    expect((await put("mgr1", { nextStep: "Take over" })).statusCode).toBe(404);
    expect((await put("rep2", { nextStep: "Take over" })).statusCode).toBe(404);
    expect((await put("rep1", {})).statusCode).toBe(400);
    expect((await put("rep1", { closeDate: "2027-02-31" })).statusCode).toBe(400);
    const r = await put("rep1", { nextStep: "Send the redlines", closeDate: "2027-02-01", category: "best_case" });
    expect(r.json()).toEqual({ changed: ["next_step", "close_date", "category"] });
    expect((await put("rep1", { nextStep: "Send the redlines" })).json()).toEqual({ changed: [] });
    const rows = await withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, async (db) => (await db.query(
      "SELECT field, proposed_value, status FROM crm_update_proposals WHERE deal_id = $1 AND source_ref LIKE 'user:%' ORDER BY field", [s.deals.rep1])).rows);
    expect(rows).toEqual([{ field: "close_date", proposed_value: "2027-02-01", status: "approved" }, { field: "next_step", proposed_value: "Send the redlines", status: "approved" }]);
  });
});

describe("the Claude builder", () => {
  it("turns a request into a checked, previewed proposal, fixes one that breaks a core rule, and never saves on its own", async () => {
    const admin = await as("admin"), rep = await as("rep1");
    expect((await app.inject({ method: "POST", url: "/builder/journey", headers: rep, payload: { message: "rename gate 2" } })).statusCode).toBe(403);
    const before = (await app.inject({ url: "/journey", headers: admin })).json();

    const r1 = (await app.inject({ method: "POST", url: "/builder/journey", headers: admin, payload: { message: "Please rename gate 2 to Discovery call" } })).json();
    expect(r1.reply).toContain("Discovery call");
    expect(r1.proposal.problems).toEqual([]);
    expect(r1.proposal.gates[1].label).toBe("Discovery call");
    expect(r1.proposal.impact.moves.length).toBeGreaterThan(0);
    expect(r1.proposal.impact.moves.every((m: { direction: string; to: string }) => m.direction === "renamed" && m.to === "Discovery call")).toBe(true);

    // Claude's first try lets a sent proposal alone clear a gate; Selverity sends the broken rule back and Claude fixes it.
    const r2 = (await app.inject({ method: "POST", url: "/builder/journey", headers: admin,
      payload: { message: "add a legal review before close", history: [{ role: "user", text: "Please rename gate 2" }, { role: "assistant", text: r1.reply }],
        working: { gates: r1.proposal.gates, stageGates: r1.proposal.stageGates, fields: r1.proposal.fields } } })).json();
    expect(r2.proposal.attempts).toBe(2);
    expect(r2.proposal.problems).toEqual([]);
    expect(r2.proposal.gates.map((g: { label: string }) => g.label)).toEqual(expect.arrayContaining(["Discovery call", "Legal review"]));
    expect(r2.reply).toContain("paper process");

    // A question gets an answer and no proposal.
    const r3 = (await app.inject({ method: "POST", url: "/builder/journey", headers: admin, payload: { message: "Why can't deals skip a gate?" } })).json();
    expect(r3.proposal).toBeNull();

    // Nothing was saved, and every Claude call is logged.
    expect((await app.inject({ url: "/journey", headers: admin })).json().history.length).toBe(before.history.length);
    const calls = await withContext(pool, { tenantId: s.tenantA, userId: s.users.admin }, async (db) =>
      (await db.query("SELECT count(*)::int AS n FROM ai_calls WHERE prompt_id = 'build_journey'")).rows[0].n);
    expect(calls).toBe(4);
  });

  it("proposes custom fields and a stage map, and fixes a stage map that breaks a core rule", async () => {
    const admin = await as("admin");
    const f = (await app.inject({ method: "POST", url: "/builder/journey", headers: admin, payload: { message: "Add a budget field the buyer has to confirm" } })).json();
    expect(f.proposal).toMatchObject({ problems: [], attempts: 1, changed: { gates: false, stageGates: false, fields: true } });
    expect(f.proposal.fields).toEqual([expect.objectContaining({ key: "budget", concept: "deal", type: "number", needsProof: true })]);
    expect(f.proposal.impact.fields.added).toEqual(["Confirmed budget"]);

    const m = (await app.inject({ method: "POST", url: "/builder/journey", headers: admin,
      payload: { message: "Negotiation stage should mean they agreed the plan", working: { gates: f.proposal.gates, stageGates: {}, fields: f.proposal.fields } } })).json();
    expect(m.proposal).toMatchObject({ attempts: 2, problems: [], stageGates: { negotiation: "agree_plan" } });
    expect(m.proposal.fields).toHaveLength(1); // carried over from what was being discussed
    expect(m.proposal.impact.stageGaps).toHaveProperty("count");
  });
});

describe("custom fields and the stage map", () => {
  it("checks the layer against core rules, keeps typed values claimed, and flags a stage ahead of evidence", async () => {
    const admin = await as("admin"), rep = await as("rep1");
    const j = (await app.inject({ url: "/journey", headers: admin })).json();
    expect(j.stages.map((x: { key: string }) => x.key)).toContain("negotiation");
    expect(j.coreRules.some((r: string) => r.includes("never clears a gate"))).toBe(true);
    const fields = [
      { key: "budget", label: "Confirmed budget", concept: "deal", type: "number", needsProof: true },
      { key: "segment", label: "Segment", concept: "account", type: "choice", options: ["SMB", "Enterprise"] },
    ];
    const layer = { gates: j.gates, stageGates: { negotiation: "agree_plan", closed_won: "close" }, fields };

    // Rule breakers: a built-in name, a later stage expecting an earlier gate, an open stage expecting the won gate.
    const bad = (await app.inject({ method: "POST", url: "/journey/preview", headers: admin, payload: {
      ...layer, fields: [...fields, { key: "amount", label: "Amount", concept: "deal", type: "number" }],
      stageGates: { proposal: "agree_plan", negotiation: "discover", qualification: "close" } } })).json();
    expect(bad.problems).toEqual(expect.arrayContaining([
      'Stage "Qualification": only the closed won stage can expect the won gate.',
      'Stage "Negotiation" comes after "Qualification" but expects an earlier gate. Later stages must expect the same gate or a later one.',
      'Field "Amount": "amount" is already a built-in deal field.',
    ]));

    const pre = (await app.inject({ method: "POST", url: "/journey/preview", headers: admin, payload: layer })).json();
    expect(pre.problems).toEqual([]);
    expect(pre.impact.fields.added).toEqual(["Confirmed budget", "Segment"]);
    const saved = (await app.inject({ method: "PUT", url: "/journey", headers: admin, payload: { ...layer, note: "Fields and stages" } })).json();
    expect(saved.version).toBeGreaterThan(0);

    // A deal in Negotiation that hasn't cleared Agree the plan is flagged; the stage clears nothing.
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    const was = (await db.query("SELECT stage FROM deals WHERE id = $1", [s.deals.rep1])).rows[0].stage;
    await db.query("UPDATE deals SET stage = 'negotiation' WHERE id = $1", [s.deals.rep1]);
    const g = (await app.inject({ url: `/deals/${s.deals.rep1}/gates`, headers: rep })).json();
    const planAt = g.gates.findIndex((x: { key: string }) => x.key === "agree_plan") + 1;
    if (g.current <= planAt) expect(g.stageGap).toMatch(/^The CRM says Negotiation, which expects Agree the plan cleared/);
    else expect(g.stageGap).toBeNull();
    await db.query("UPDATE deals SET stage = $1 WHERE id = $2", [was, s.deals.rep1]);
    await db.end();

    // Values: typed in is claimed; pointing at verified buyer evidence makes it verified; bad values are refused.
    const url = `/records/deal/${s.deals.rep1}/fields`;
    const read = (await app.inject({ url, headers: rep })).json();
    expect(read.fields.map((x: { key: string }) => x.key)).toEqual(["budget"]);
    expect(read.evidence.some((e: { id: string }) => e.id === draftEvidenceId)).toBe(true);
    expect((await app.inject({ method: "PUT", url: `${url}/budget`, headers: rep, payload: { value: "lots" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: `${url}/budget`, headers: rep, payload: { value: 250000 } })).json()).toEqual({ value: 250000, status: "claimed" });
    expect((await app.inject({ method: "PUT", url: `${url}/budget`, headers: rep, payload: { value: 250000, evidenceId: draftEvidenceId } })).json().status).toBe("verified");
    expect((await app.inject({ url, headers: rep })).json().fields[0]).toMatchObject({ value: 250000, status: "verified", evidence: { id: draftEvidenceId } });
    expect((await app.inject({ method: "PUT", url: `/records/deal/${s.deals.rep2}/fields/budget`, headers: rep, payload: { value: 1 } })).statusCode).toBe(404);
    expect((await app.inject({ method: "PUT", url: `${url}/nope`, headers: rep, payload: { value: 1 } })).statusCode).toBe(404);

    // A field with values can't change type.
    const retype = (await app.inject({ method: "POST", url: "/journey/preview", headers: admin, payload: { ...layer, fields: [{ ...fields[0], type: "text" }, fields[1]] } })).json();
    expect(retype.problems).toEqual(['Field "Confirmed budget": 1 deal has a value, so its type can\'t change. Add a new field instead.']);

    // Back to no fields and no stage map for the tests that follow.
    expect((await app.inject({ method: "PUT", url: "/journey", headers: admin, payload: { gates: j.gates } })).statusCode).toBe(200);
  });
});

describe("Selverity Vibe", () => {
  const req = async (who: keyof Seed["users"], method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url, headers: await as(who), ...(payload ? { payload } : {}) });
  const propose = async (who: keyof Seed["users"], message: string) => (await req(who, "POST", "/builder/journey", { message })).json();
  const draft = (r: { baseVersion: number; proposal: { summary: string; gates: unknown; stageGates: unknown; fields: unknown } }, more: object = {}) =>
    ({ title: r.proposal.summary, gates: r.proposal.gates, stageGates: r.proposal.stageGates, fields: r.proposal.fields, baseVersion: r.baseVersion, ...more });

  const grant = async (who: keyof Seed["users"], vibeAccess: boolean, by: keyof Seed["users"] = "admin") =>
    app.inject({ method: "PATCH", url: `/admin/users/${s.users[who]}`, headers: await as(by), payload: { vibeAccess } });

  it("is only for people an admin has given Vibe access; no role includes it", async () => {
    // Not a VP or a manager, and nobody but an admin can grant it.
    for (const who of ["vp", "mgr1", "rep1"] as const) {
      expect((await req(who, "GET", "/vibe")).statusCode).toBe(403);
      expect((await req(who, "POST", "/builder/journey", { message: "Please rename gate 2" })).statusCode).toBe(403);
      expect((await grant(who, true, who)).statusCode).toBe(403);
    }
    // Not an admin either: without it they can't use Vibe or change the journey by hand, but can still read it.
    expect((await grant("admin", false)).statusCode).toBe(200);
    const j = (await req("admin", "GET", "/journey")).json();
    expect(j.canEdit).toBe(false);
    for (const [m, url] of [["GET", "/vibe"], ["POST", "/journey/preview"], ["PUT", "/journey"]] as const)
      expect((await app.inject({ method: m, url, headers: await as("admin"), ...(m === "GET" ? {} : { payload: { gates: j.gates } }) })).json().error, url).toMatch(/^You need Vibe access/);
    expect((await req("admin", "GET", "/vibe/waiting")).json().count).toBe(0);
    // The database agrees.
    await expect(withContext(pool, { tenantId: s.tenantA, userId: s.users.admin }, (db) => db.query(
      "INSERT INTO tenant_journey_versions (tenant_id, version, gates, based_on, created_by) VALUES ($1, 999, '[]', 'x', $2)", [s.tenantA, s.users.admin]))).rejects.toThrow(/row-level security/);
    expect((await grant("admin", true)).statusCode).toBe(200);

    // Granting works at once, whatever the role, and is recorded.
    expect((await grant("mgr1", true)).statusCode).toBe(200);
    expect((await req("mgr1", "GET", "/me")).json().vibe_access).toBe(true);
    expect((await req("mgr1", "GET", "/vibe")).statusCode).toBe(200);
    const log = await withContext(pool, { tenantId: s.tenantA, userId: s.users.admin }, (db) => db.query("SELECT details FROM audit_log WHERE action = 'user.update' AND entity_id = $1", [s.users.mgr1]));
    expect(log.rows.map((r) => r.details)).toContainEqual({ vibeAccess: true });
  });

  it("keeps a draft from changing anything until someone with access publishes it", async () => {
    const v0 = (await req("mgr1", "GET", "/vibe")).json();
    const p = await propose("mgr1", "Please rename gate 2 to Discovery call");
    expect(p.proposal.changes).toEqual([expect.stringMatching(/^Renames the gate ".+" to "Discovery call"\.$/)]);
    expect((await req("rep1", "POST", "/vibe/changes", draft(p))).statusCode).toBe(403);
    const { id } = (await req("mgr1", "POST", "/vibe/changes", draft(p, { reason: "It's what we call it" }))).json();
    expect((await req("mgr1", "GET", "/vibe")).json().version).toBe(v0.version);
    expect((await req("admin", "GET", "/vibe/waiting")).json().count).toBe(1);
    expect((await req("vp", "POST", `/vibe/changes/${id}/publish`, {})).statusCode).toBe(403);
    const c = (await req("admin", "GET", "/vibe")).json().changes[0];
    expect(c).toMatchObject({ id, status: "waiting", author: "mgr1", mine: false, reason: "It's what we call it", problems: [] });
    expect(c.impact.back + c.impact.forward).toBe(0);
    expect((await req("admin", "POST", `/vibe/changes/${id}/publish`, {})).json()).toEqual({ id, status: "published", version: v0.version + 1 });
    expect((await req("rep1", "GET", "/journey")).json().live[1].label).toBe("Discovery call");
    expect((await req("admin", "POST", `/vibe/changes/${id}/decline`, { note: "late" })).statusCode).toBe(409);
  });

  it("keeps changes to different parts, and refuses to undo someone else's change to the same part", async () => {
    const legal = await propose("mgr1", "add a legal review before close"), budget = await propose("mgr1", "Add a budget field the buyer has to confirm");
    const a = (await req("mgr1", "POST", "/vibe/changes", draft(legal))).json().id, b = (await req("mgr1", "POST", "/vibe/changes", draft(budget))).json().id;
    // An admin publishes a rename of their own in between.
    const mine = await propose("admin", "Please rename gate 2 to Discovery call");
    mine.proposal.gates[1].label = "First meeting"; mine.proposal.summary = "First meeting";
    expect((await req("admin", "POST", "/vibe/changes", draft(mine, { publish: true }))).json().status).toBe("published");
    expect((await req("mgr1", "POST", "/vibe/changes", draft(legal))).statusCode).toBe(409); // drafted from an old version

    const blocked = await req("admin", "POST", `/vibe/changes/${a}/publish`, {});
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().problems[0]).toMatch(/^Someone changed the buyer journey after this was drafted/);
    expect((await req("admin", "POST", `/vibe/changes/${b}/publish`, {})).statusCode).toBe(200);
    const j = (await req("rep1", "GET", "/journey")).json();
    expect([j.live[1].label, j.running.fields.map((f: { key: string }) => f.key)]).toEqual(["First meeting", ["budget"]]);
    expect((await req("admin", "POST", `/vibe/changes/${a}/withdraw`, {})).statusCode).toBe(403); // not theirs to take back
    expect((await req("mgr1", "POST", `/vibe/changes/${a}/withdraw`, {})).json().status).toBe("withdrawn");
  });

  it("checks the core rules on the server, whatever the browser sends, and offers earlier versions back", async () => {
    const p = await propose("admin", "Please rename gate 2 to Discovery call");
    const gates = structuredClone(p.proposal.gates); gates[2].requires = { kind: "fact", fact: "proposalSent" };
    const bad = await req("admin", "POST", "/vibe/changes", draft(p, { gates, publish: true }));
    expect(bad.statusCode).toBe(422);
    expect(bad.json().problems[0]).toContain("A rep's claim alone can't clear it");

    const now = (await req("admin", "GET", "/vibe")).json();
    const old = (await req("admin", "GET", `/vibe/versions/${now.versions[1].version}`)).json();
    expect(old.changes).toEqual(['Removes the deal field "Confirmed budget".']);
    expect((await req("admin", "GET", "/vibe/versions/9999")).statusCode).toBe(404);
    const declined = (await req("mgr1", "POST", "/vibe/changes", draft({ ...old, proposal: old }))).json().id;
    expect((await req("admin", "POST", `/vibe/changes/${declined}/decline`, { note: "We need it" })).json().status).toBe("declined");
    expect((await req("mgr1", "GET", "/vibe")).json().changes.find((c: { id: string }) => c.id === declined)).toMatchObject({ status: "declined", reviewNote: "We need it", reviewer: "admin" });
  });

  it("holds the same rules in the database: no access, no drafts, and a draft can't be edited", async () => {
    const p = await propose("mgr1", "Please rename gate 2 to Discovery call");
    const { id } = (await req("mgr1", "POST", "/vibe/changes", draft(p))).json();
    const run = (who: "mgr1" | "vp" | "mgr2" | "rep1" | "admin", sql: string) => withContext(pool, { tenantId: s.tenantA, userId: s.users[who] }, (db) => db.query(sql, [id]));
await grant("mgr1", false);
    expect((await run("mgr1", "UPDATE vibe_changes SET status = 'published' WHERE id = $1")).rowCount).toBe(0); // taking access away works at once, even on their own draft
    await grant("mgr1", true);
    await expect(run("admin", "UPDATE vibe_changes SET layer = '{}' WHERE id = $1")).rejects.toThrow(/permission denied/);
    expect((await run("vp", "UPDATE vibe_changes SET status = 'withdrawn' WHERE id = $1")).rowCount).toBe(0);
    expect((await run("rep1", "SELECT 1 FROM vibe_changes WHERE id = $1")).rowCount).toBe(0);
    expect((await withContext(pool, { tenantId: s.tenantB, userId: s.users.otherRep }, (db) => db.query("SELECT 1 FROM vibe_changes"))).rowCount).toBe(0);
    await run("mgr1", "UPDATE vibe_changes SET status = 'withdrawn' WHERE id = $1");
  });

  it("reads common changes from the words when Claude can't answer, and is off without the plan feature", async () => {
    const real = gw.run; gw.run = async () => { throw new OutputError("no"); };
    try {
      const r = await propose("mgr1", "add a segment field to accounts");
      expect(r).toMatchObject({ by: "app", proposal: { problems: [], changes: ['Adds an account field "Segment" (text).'] } });
      expect(r.notice).toContain("Claude couldn't answer");
      expect((await propose("mgr1", "let reps clear a gate without the buyer"))).toMatchObject({ proposal: null, rule: expect.stringContaining("the buyer verified") });
    } finally { gw.run = real; }
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    await db.query("INSERT INTO tenant_feature_overrides (tenant_id, feature, enabled) VALUES ($1, 'claude_builder', false) ON CONFLICT (tenant_id, feature) DO UPDATE SET enabled = false", [s.tenantA]);
    try { expect((await req("admin", "GET", "/vibe")).statusCode).toBe(403); }
    finally { await db.query("DELETE FROM tenant_feature_overrides WHERE tenant_id = $1 AND feature = 'claude_builder'", [s.tenantA]); await db.end(); }
  });
});

describe("plays from signals", () => {
  it("builds a play from a signal, lets the rep edit and rewrite it, and counts how it went", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL }); await admin.connect();
    const acc = (await admin.query("INSERT INTO accounts (tenant_id, name, owner_id) VALUES ($1,'Plover Freight',$2) RETURNING id", [s.tenantA, s.users.rep1])).rows[0].id;
    const sig = (await admin.query("INSERT INTO account_signals (tenant_id, account_id, source, kind, headline, suggested_opener, occurred_at, person_name, person_title) VALUES ($1,$2,'linkedin','person_move','Dana Ruiz joined as VP of Sales','Congrats on the move.','2027-01-05T12:00:00Z','Dana Ruiz','VP of Sales') RETURNING id",
      [s.tenantA, acc])).rows[0].id;
    await admin.end();
    const rep = await as("rep1");

    const p = await app.inject({ method: "POST", url: "/plays", headers: rep, payload: { accountId: acc, signalId: sig } });
    expect(p.statusCode).toBe(201);
    const play = p.json();
    expect(play).toMatchObject({ account: "Plover Freight", status: "draft", canRewrite: true });
    expect(play.contact.name).toBe("Dana Ruiz");
    expect(play.body).toMatch(/^Dana,/);
    expect(play.followUps).toHaveLength(2);
    expect(play.whyNow.length).toBeGreaterThan(0);
    // Same signal again opens the same play.
    expect((await app.inject({ method: "POST", url: "/plays", headers: rep, payload: { accountId: acc, signalId: sig } })).json().id).toBe(play.id);
    // Another rep can't start a play on an account that isn't theirs, or touch this one.
    expect((await app.inject({ method: "POST", url: "/plays", headers: await as("rep2"), payload: { accountId: acc, signalId: sig } })).statusCode).toBe(404);
    expect((await app.inject({ method: "PATCH", url: `/plays/${play.id}`, headers: await as("rep2"), payload: { subject: "x" } })).statusCode).toBe(404);

    const edited = (await app.inject({ method: "PATCH", url: `/plays/${play.id}`, headers: rep, payload: { subject: "Congrats, Dana" } })).json();
    expect(edited.subject).toBe("Congrats, Dana");
    const rewritten = (await app.inject({ method: "POST", url: `/plays/${play.id}/rewrite`, headers: rep, payload: {} })).json();
    expect(rewritten.subject).toBe("Your new VP of Sales");

    const sent = (await app.inject({ method: "POST", url: `/plays/${play.id}/status`, headers: rep, payload: { status: "sent" } })).json();
    expect(sent.status).toBe("sent");
    expect(sent.results).toMatchObject({ sent: 1, booked: 0 });
    const booked = (await app.inject({ method: "POST", url: `/plays/${play.id}/status`, headers: rep, payload: { status: "booked" } })).json();
    expect(booked.results).toMatchObject({ sent: 1, booked: 1 });
    // Sent and booked count in the Signal Sprint too, so the account leaves the sprint.
    expect((await app.inject({ url: "/build-block", headers: rep })).json().accounts.find((x: { accountId: string }) => x.accountId === acc)).toBeUndefined();

    const list = (await app.inject({ url: "/plays", headers: rep })).json();
    expect(list.mine[0]).toMatchObject({ account: "Plover Freight", status: "booked" });
    expect(list.board.find((b: { play: string }) => b.play === play.play)).toMatchObject({ sent: 1, booked: 1 });
    // A peer sees the counts, never the account.
    const peer = (await app.inject({ url: "/plays", headers: await as("rep2") })).json();
    expect(peer.mine).toEqual([]);
    expect(JSON.stringify(peer.board)).not.toContain("Plover");
  });
});

describe("an account's website", () => {
  it("is changed only by a leader who isn't on the deal, and decides whose email can confirm", async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL }); await admin.connect();
    const acc = (await admin.query("INSERT INTO accounts (tenant_id, name, owner_id, website) VALUES ($1,'Webster Freight',$2,'webster.example') RETURNING id", [s.tenantA, s.users.rep1])).rows[0].id;
    const deal = (await admin.query("INSERT INTO deals (tenant_id, owner_id, name, amount, stage, close_date, account_id) VALUES ($1,$2,'Webster Freight',1000,'proposal','2027-11-20',$3) RETURNING id", [s.tenantA, s.users.rep1, acc])).rows[0].id;
    const set = async (who: string, website: string) => app.inject({ method: "PUT", url: `/accounts/${acc}/website`, headers: await as(who), payload: { website } });
    const ask = async (buyerEmail: string) => (await app.inject({ method: "POST", url: `/deals/${deal}/confirm`, headers: await as("rep1"), payload: { buyerName: "Pat", buyerEmail, items: [{ questionKey: "process", statement: "Legal takes 15 days" }] } }));
    try {
      expect((await ask("pat@newsite.test")).statusCode).toBe(400);
      expect((await ask("pat@webster.example")).statusCode).toBe(201);
      expect((await set("rep1", "newsite.test")).statusCode).toBe(403);
      expect((await set("rep2", "newsite.test")).statusCode).toBe(404);
      expect((await set("mgr1", "gmail.com")).json().error).toContain("personal mail");
      expect((await set("mgr1", "example.com")).json().error).toContain("your own company");
      expect((await set("mgr1", "https://www.newsite.test/about")).json()).toEqual({ website: "newsite.test", withdrawn: 1 });
      const left = async () => (await admin.query("SELECT buyer_email FROM confirm_requests WHERE deal_id = $1 AND expires_at > now()", [deal])).rows.map((r) => r.buyer_email);
      expect(await left()).toEqual([]);
      expect((await ask("pat@newsite.test")).statusCode).toBe(201);
      expect((await set("mgr1", "www.newsite.test")).json()).toEqual({ website: "newsite.test", withdrawn: 0 });
      expect((await ask("sam@eu.newsite.test")).statusCode).toBe(201);
      expect((await set("mgr1", "newsite.test")).json().withdrawn).toBe(0);
      expect((await left()).sort()).toEqual(["pat@newsite.test", "sam@eu.newsite.test"]);
      expect((await ask("pat@webster.example")).statusCode).toBe(400);
      const log = (await admin.query("SELECT actor_user_id, details FROM audit_log WHERE entity_id::text = $1::text AND action = 'account.website' ORDER BY id", [acc])).rows;
      expect(log[0]).toEqual({ actor_user_id: s.users.mgr1, details: { name: "Webster Freight", from: "webster.example", to: "newsite.test", withdrawn: 1 } });
      const can = async (who: string) => (await app.inject({ url: `/accounts/${acc}/cockpit`, headers: await as(who) })).json().canSetWebsite;
      expect([await can("rep1"), await can("mgr1"), await can("admin")]).toEqual([false, true, true]);
      // A manager can't choose whose email counts on a deal of their own.
      await admin.query("UPDATE deals SET owner_id = $2 WHERE id = $1", [deal, s.users.mgr1]);
      expect((await set("mgr1", "friend.test")).statusCode).toBe(403);
      expect(await can("mgr1")).toBe(false);
      expect((await set("admin", "webster.example")).statusCode).toBe(200);
    } finally {
      await admin.query("UPDATE deals SET is_closed = true, owner_id = $2 WHERE id = $1", [deal, s.users.rep1]);
      await admin.end();
    }
  });
});

describe("screens a company builds", () => {
  const req = async (who: keyof Seed["users"], method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url, headers: await as(who), ...(payload ? { payload } : {}) });
  const valueScreen = { name: "Value to confirm", roles: ["rep"], def: { view: "list", filters: [{ field: "q.worth", op: "is_not", value: ["verified"] }], columns: ["account", "amount", "q.worth"], groupBy: null, sort: { field: "amount", dir: "desc" }, ask: "worth" } };
  const names = (r: { results: { records: { values: { name: string } }[] }[] }) => r.results[0]!.records.map((x) => x.values.name);
  let id = "";
  // An earlier test switches rep3 off.
  beforeAll(async () => { expect((await app.inject({ method: "PATCH", url: `/admin/users/${s.users.rep3}`, headers: await as("admin"), payload: { active: true } })).statusCode).toBe(200); });

  it("are built only with Vibe access, whatever the role, and the database agrees", async () => {
    for (const [m, url, body] of [["GET", "/screens/build"], ["POST", "/screens/propose", { message: "my deals" }], ["POST", "/screens/preview", valueScreen], ["POST", "/screens", { ...valueScreen, baseVersion: 0, publish: true }]] as const) {
      const r = await req("vp", m, url, body);
      expect([r.statusCode, r.json().error], url).toEqual([403, expect.stringMatching(/Vibe access/)]);
    }
    await expect(withContext(pool, { tenantId: s.tenantA, userId: s.users.rep1 }, (db) => db.query(
      "INSERT INTO custom_screens (tenant_id, name, def, created_by) VALUES ($1, 'x', '{}', $2)", [s.tenantA, s.users.rep1]))).rejects.toThrow(/row-level security/);
  });

  it("are drawn by Claude from field names, checked, and sent back once to fix", async () => {
    screenCalls = [];
    const r = (await req("admin", "POST", "/screens/propose", { message: "Deals where value isn't confirmed" })).json();
    expect(r).toMatchObject({ by: "claude", notice: null, screen: { name: "Value to confirm", roles: ["rep"], def: { blocks: [{ kind: "records", ...valueScreen.def }, { kind: "feature", feature: "forecast" }, { kind: "action", action: "log" }] } } });
    expect(screenCalls).toHaveLength(2);
    expect(screenCalls[1]).toContain("win_chance");
    expect(screenCalls.join()).not.toContain("Rep1 deal"); // Claude never gets the deals
  });

  it("are read from the words when Claude can't answer", async () => {
    const real = gw.run; gw.run = async () => { throw new OutputError("no"); };
    try {
      const r = (await req("admin", "POST", "/screens/propose", { message: "Deals over $50k where the buyer hasn't confirmed value" })).json();
      expect(r).toMatchObject({ by: "app", notice: expect.stringContaining("Claude couldn't answer"), screen: { def: { blocks: [{ ask: "worth" }] } } });
      expect((await req("admin", "POST", "/screens/preview", r.screen)).json()).toMatchObject({ problems: [], results: [{ count: expect.any(Number) }] });
    } finally { gw.run = real; }
  });

  it("stay out of sight as a draft, then go live for the roles chosen, on each person's own deals", async () => {
    expect((await req("admin", "POST", "/screens", { ...valueScreen, def: { ...valueScreen.def, columns: ["win_chance"] }, baseVersion: 0, publish: true })).statusCode).toBe(422);
    const saved = (await req("admin", "POST", "/screens", { ...valueScreen, baseVersion: 0, publish: false })).json();
    id = saved.id;
    expect(saved).toMatchObject({ version: 1, live: false });
    expect((await req("rep1", "GET", "/screens")).json()).toEqual([]);
    expect((await req("rep1", "GET", `/screens/${id}`)).statusCode).toBe(404);

    expect((await req("admin", "POST", "/screens", { ...valueScreen, screenId: id, baseVersion: 1, publish: true })).json()).toEqual({ id, version: 2, live: true });
    expect((await req("rep3", "GET", "/screens")).json()).toEqual([{ id, name: "Value to confirm" }]);
    const mine = (await req("rep3", "GET", `/screens/${id}`)).json();
    expect(mine.canBuild).toBe(false);
    expect(names(mine)).toEqual(["Rep3 deal"]);
    expect(names((await req("rep2", "GET", `/screens/${id}`)).json())).not.toContain("Rep3 deal");
    // Not for managers, nor another customer.
    expect((await req("mgr2", "GET", "/screens")).json()).toEqual([]);
    expect((await req("mgr2", "GET", `/screens/${id}`)).statusCode).toBe(404);
    const other = { authorization: `Bearer ${await token(`sso-${s.users.otherRep}`, `org_${s.tenantB}`)}` };
    expect((await app.inject({ url: "/screens", headers: other })).json()).toEqual([]);
    expect((await app.inject({ url: `/screens/${id}`, headers: other })).statusCode).toBe(404);
    // Someone else's version in between is never overwritten.
    expect((await req("admin", "POST", "/screens", { ...valueScreen, screenId: id, baseVersion: 1, publish: true })).statusCode).toBe(409);
  });

  it("let only the deal's owner ask its buyer, and show when they did", async () => {
    const row = async (who: keyof Seed["users"]) => (await req(who, "GET", `/screens/${id}`)).json().results[0].records.find((r: { id: string }) => r.id === s.deals.rep3);
    expect(await row("rep3")).toMatchObject({ canAsk: true, askedAt: null });
    expect(await row("admin")).toMatchObject({ canAsk: false });
    expect((await req("rep3", "POST", `/deals/${s.deals.rep3}/confirm`, { buyerName: "Lee", items: [{ questionKey: "worth", statement: "What is fixing this worth to you?", kind: "question" }] })).statusCode).toBe(201);
    expect((await row("rep3")).askedAt).toBeTruthy();
  });

  it("can go back to an earlier version or be taken down, and a saved version can't be edited", async () => {
    expect((await req("admin", "POST", "/screens", { ...valueScreen, name: "Prove the value", screenId: id, baseVersion: 2, publish: true })).statusCode).toBe(201);
    expect((await req("admin", "GET", `/screens/${id}/versions`)).json().map((v: { version: number }) => v.version)).toEqual([3, 2, 1]);
    expect((await req("rep3", "POST", `/screens/${id}/live`, { version: 1 })).statusCode).toBe(403);
    expect((await req("admin", "POST", `/screens/${id}/live`, { version: 2 })).statusCode).toBe(200);
    expect((await req("rep3", "GET", "/screens")).json()[0].name).toBe("Value to confirm");
    await expect(withContext(pool, { tenantId: s.tenantA, userId: s.users.admin }, (db) => db.query("UPDATE custom_screen_versions SET name = 'x' WHERE screen_id = $1", [id]))).rejects.toThrow(/permission denied/);
    expect((await req("admin", "POST", `/screens/${id}/live`, { version: null })).statusCode).toBe(200);
    expect((await req("rep3", "GET", "/screens")).json()).toEqual([]);
  });

  it("stop and say so when a field they filter on is gone, and only lose a column when it isn't", async () => {
    const db = new pg.Client({ connectionString: ADMIN_URL }); await db.connect();
    try {
      await db.query("UPDATE custom_screens SET live_version = 2, def = jsonb_set(def, '{blocks,0,columns}', '[\"amount\", \"deal.gone\"]') WHERE id = $1", [id]);
      expect((await req("rep3", "GET", `/screens/${id}`)).json()).toMatchObject({ problems: [], def: { blocks: [{ columns: ["amount"] }] }, results: [{ count: 1 }] });
      await db.query("UPDATE custom_screens SET def = jsonb_set(def, '{blocks,0,filters}', '[{\"field\": \"deal.gone\", \"op\": \"is\", \"value\": \"x\"}]') WHERE id = $1", [id]);
      const r = (await req("rep3", "GET", `/screens/${id}`)).json();
      expect([r.results, r.problems.length]).toEqual([null, 1]);
    } finally { await db.end(); }
  });

  it("can show proposals with their summaries, each line marked by who said it", async () => {
    const real = gw.run; gw.run = async () => { throw new OutputError("no"); };
    const db = new pg.Client({ connectionString: ADMIN_URL }); await db.connect();
    try {
      const acc = (await db.query("INSERT INTO accounts (tenant_id, name, owner_id) VALUES ($1,'Quill Freight',$2) RETURNING id", [s.tenantA, s.users.rep3])).rows[0].id;
      const deal = (await db.query("INSERT INTO deals (tenant_id, owner_id, name, amount, stage, account_id) VALUES ($1,$2,'Quill Freight',90000,'proposal',$3) RETURNING id", [s.tenantA, s.users.rep3, acc])).rows[0].id;
      await db.query("INSERT INTO account_plans (tenant_id, account_id, priority_text, priority_source, future_state, future_state_source) VALUES ($1,$2,'Cut late deliveries','call','One view of every truck','guess')", [s.tenantA, acc]);
      const proposal = (await req("rep3", "POST", `/deals/${deal}/proposal`)).json().id;
      const r = (await req("admin", "POST", "/screens/propose", { message: "Create a screen for all my proposals with summaries" })).json();
      // An admin owns no deals, so "my" can't mean an empty screen.
      expect(r).toMatchObject({ reply: expect.stringContaining("so this shows all the proposals you can see"), screen: { def: { blocks: [{ of: "proposals", filters: [] }] } } });
      const quill = (who: typeof r) => who.results[0].records.find((x: { id: string }) => x.id === deal);
      const p = (await req("admin", "POST", "/screens/preview", r.screen)).json();
      expect(quill(p)).toMatchObject({ link: `/proposals/${proposal}`, values: { name: "Quill Freight", "p.status": "drafted", "p.annual": 90000 }, summary: [{ text: "Quill Freight wants to cut late deliveries.", said: true }, { text: "The goal: one view of every truck.", said: false }] });
      expect(p.results[0].records.every((x: { hasProposal: boolean }) => x.hasProposal)).toBe(true); // deals without one aren't rows
      // With nothing yet about what the buyer wants, it says what's on offer, as a plain fact.
      await db.query("DELETE FROM account_plans WHERE account_id = $1", [acc]);
      expect(quill((await req("admin", "POST", "/screens/preview", r.screen)).json()).summary).toEqual([{ text: "$90K a year for annual subscription.", said: null, source: null }]);
      // Published, a rep on another team doesn't get it.
      const pub = (await req("admin", "POST", "/screens", { ...r.screen, baseVersion: 0, publish: true })).json().id;
      expect(quill((await req("rep3", "GET", `/screens/${pub}`)).json())).toBeTruthy();
      expect(quill((await req("rep2", "GET", `/screens/${pub}`)).json())).toBeUndefined();
      expect((await req("rep3", "POST", "/screens/propose", { message: "my proposals" })).statusCode).toBe(403);
    } finally { gw.run = real; await db.end(); }
  });

  it("can be made of every kind of record, each limited to what the viewer can see", async () => {
    const build = (await req("admin", "GET", "/screens/build")).json(), blocks = build.sources.map((x: { key: string; columns: string[]; sort: object }) => ({ kind: "records", of: x.key, view: "list", filters: [], columns: x.columns, sort: x.sort }));
    expect(blocks).toHaveLength(16);
    for (let i = 0; i < blocks.length; i += 6) {
      const r = await req("admin", "POST", "/screens/preview", { name: "All", roles: [], def: { blocks: blocks.slice(i, i + 6) } });
      expect([r.statusCode, r.json().problems], r.body.slice(0, 300)).toEqual([200, []]);
    }
    const db = new pg.Client({ connectionString: ADMIN_URL }); await db.connect();
    try {
      const acc = (await db.query("INSERT INTO accounts (tenant_id, name, owner_id) VALUES ($1,'Harbor Foods',$2) RETURNING id", [s.tenantA, s.users.rep3])).rows[0].id;
      await db.query("INSERT INTO account_signals (tenant_id, account_id, kind, headline, detail, suggested_opener, occurred_at, source) VALUES ($1,$2,'trigger','Harbor opens a plant','New plant','Congrats', now(), 'news')", [s.tenantA, acc]);
      const id = (await req("admin", "POST", "/screens", { name: "Signals", roles: [], def: { blocks: [{ kind: "records", of: "signals", view: "list", filters: [], columns: ["account"], actions: ["outreach", "module"] }, { kind: "feature", feature: "team_forecast" }, { kind: "feature", feature: "forecast" }, { kind: "action", action: "log" }] }, baseVersion: 0, publish: true })).json().id;
      const rep = (await req("rep3", "GET", `/screens/${id}`)).json(), lead = (await req("mgr2", "GET", `/screens/${id}`)).json();
      expect(rep.results[0].records.map((x: { values: { name: string } }) => x.values.name)).toContain("Harbor opens a plant");
      expect(rep.results[0].records[0]).toMatchObject({ accountId: expect.any(String), link: expect.stringMatching(/^\/accounts\//) });
      // The same app has the team forecast for a leader, and doesn't for a rep.
      expect(rep.def.blocks.map((b: { feature?: string; kind: string }) => b.feature ?? b.kind)).toEqual(["records", "forecast", "action"]);
      expect(lead.def.blocks.map((b: { feature?: string; kind: string }) => b.feature ?? b.kind)).toContain("team_forecast");
      expect(rep.def.blocks[0].actions).not.toContain("module");
      const other = { authorization: `Bearer ${await token(`sso-${s.users.otherRep}`, `org_${s.tenantB}`)}` };
      expect((await app.inject({ url: `/screens/${id}`, headers: other })).statusCode).toBe(404);
      expect((await app.inject({ url: "/screens/choices/account", headers: other })).body).not.toContain("Harbor Foods");
    } finally { await db.end(); }
  });

  it("open any action's own form, for the people it belongs to", async () => {
    const open = (who: keyof Seed["users"], action: string, more: object = {}) => req(who, "POST", "/ask/open", { action, ...more });
    const build = (await req("admin", "GET", "/screens/build")).json();
    for (const a of build.actions as { key: string }[]) for (const who of ["admin", "rep3", "mgr2"] as const) {
      const r = await open(who, a.key), j = r.json();
      expect([200, 403], `${a.key} ${who} ${r.body.slice(0, 200)}`).toContain(r.statusCode);
      if (r.statusCode === 200) expect(!!(j.panel || j.line || j.choose?.options.length), `${a.key} ${who} ${r.body.slice(0, 200)}`).toBe(true);
    }
    expect((await open("rep3", "log")).json().choose.options.map((o: { id: string }) => o.id)).toContain(s.deals.rep3);
    expect((await open("rep3", "log", { dealId: s.deals.rep3 })).json()).toMatchObject({ panel: { panel: "log", id: s.deals.rep3, name: "Rep3 deal" } });
    // Someone else's deal, a deal out of sight and an unknown action don't open.
    expect((await open("admin", "log", { dealId: s.deals.rep3 })).json().line).toContain("Only the deal's owner");
    expect((await open("rep2", "log", { dealId: s.deals.rep3 })).statusCode).toBe(404);
    expect((await open("admin", "constructor")).statusCode).toBe(404);
    expect((await open("rep3", "module")).statusCode).toBe(403);
  });

  it("are opened from Ask with the words carried over", async () => {
    const real = gw.run; gw.run = async () => { throw new OutputError("no"); };
    try {
      const a = async (who: keyof Seed["users"]) => (await req(who, "POST", "/ask", { message: "Build a board of my deals by stage" })).json();
      expect((await a("admin")).go).toMatchObject({ to: "/screens/build?ask=Build%20a%20board%20of%20my%20deals%20by%20stage" });
      const no = await a("rep1");
      expect([no.go, no.lines[0].text]).toEqual([null, expect.stringContaining("needs Vibe access")]);
    } finally { gw.run = real; }
  });
});
