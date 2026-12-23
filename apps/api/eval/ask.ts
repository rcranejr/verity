/**
 * Real sales prompts against the demo company: did Ask open the right panel for the right record, and does
 * every sentence about a buyer cite evidence? Run it against a server with demo sign-in:
 *   ASK_URL=http://localhost:3100/api pnpm --filter @verity/api exec tsx eval/ask.ts
 * Set ASK_ACCESS_CODE when the server needs one. With Claude connected it scores Claude; without, the built-in answers.
 */
const URL_ = process.env.ASK_URL ?? "http://localhost:3100/api";
type Case = [prompt: string, panel: string | null, subject?: string, fill?: Record<string, unknown>];
const REP: Case[] = [
  ["Tell me about the evidence for Ridgeline", "evidence", "Ridgeline Logistics"],
  ["What do we know about Halcyon?", "evidence", "Halcyon Parts"],
  ["Who decides at Ridgeline?", "evidence", "Ridgeline Logistics"],
  ["What did Dana say about legal at Ridgeline?", "evidence", "Ridgeline Logistics"],
  ["What's missing on Kestrel?", "evidence", "Kestrel Retail"],
  ["Is Ridgeline really a commit?", "evidence", "Ridgeline Logistics"],
  ["Why is Ridgeline at risk?", "evidence", "Ridgeline Logistics"],
  ["Who is our champion at Halcyon", "evidence", "Halcyon Parts"],
  ["Who are we up against at Ridgeline?", "evidence", "Ridgeline Logistics"],
  ["What is Ridgeline worth to them?", "evidence", "Ridgeline Logistics"],
  ["ridgline evidence", "evidence", "Ridgeline Logistics"],
  ["Has Summit Grocers confirmed anything?", "evidence", "Summit Grocers"],
  ["Show me quotes from Halcyon", "evidence", "Halcyon Parts"],
  ["What proof do I have on Kestrel Retail?", "evidence", "Kestrel Retail"],
  ["Why now for Ridgeline?", "evidence", "Ridgeline Logistics"],
  ["What are the biggest risks on Halcyon?", "evidence", "Halcyon Parts"],
  ["Halcyon", "evidence", "Halcyon Parts"],
  ["Tell me about Blue Mesa", "evidence", "Blue Mesa Freight"],
  ["Where does Ridgeline stand in the buyer journey?", "journey", "Ridgeline Logistics"],
  ["What gate is Halcyon at?", "journey", "Halcyon Parts"],
  ["Where are we with Kestrel?", "journey", "Kestrel Retail"],
  ["Why is Summit stuck?", "journey", "Summit Grocers"],
  ["What stage is Ridgeline really in?", "journey", "Ridgeline Logistics"],
  ["Show me the Ridgeline account", "account", "Ridgeline Logistics"],
  ["Who are the stakeholders at Halcyon?", "account", "Halcyon Parts"],
  ["Where is there white space at Ridgeline?", "account", "Ridgeline Logistics"],
  ["What relationships do we have at Kestrel?", "account", "Kestrel Retail"],
  ["Any expansion at Northgate?", "account", "Northgate Foods"],
  ["How is my forecast looking?", "forecast"],
  ["Where is my forecast ahead of the evidence?", "forecast"],
  ["Am I going to hit quota?", "forecast"],
  ["What's in my commit?", "forecast"],
  ["How does this quarter look?", "forecast"],
  ["What should I do first today?", "today"],
  ["What are my priorities", "today"],
  ["What should I focus on this afternoon?", "today"],
  ["Which deals have the least proof?", "deals"],
  ["Show me my pipeline", "deals"],
  ["What deals are slipping?", "deals"],
  ["List my open deals", "deals"],
];
/** Things people tell it. Nothing saves here: each only opens a form, filled in. */
const TELL: Case[] = [
  ["Dana said legal starts Monday", "log", "Ridgeline Logistics", { questionKey: "process", summary: "Dana said legal starts Monday" }],
  ["Log that Halcyon wants to be live by April", "log", "Halcyon Parts"],
  ["Marcus told me the board meets in January", "log", "Ridgeline Logistics"],
  ["Note for Kestrel: their CFO signs everything over 50k", "log", "Kestrel Retail"],
  ["Just got off the phone with Dana. Legal starts Monday and budget is now 120k", "log", "Ridgeline Logistics", { points: 2, buyerName: "Dana Ortiz" }],
  ["Just got off with Dana Ortiz and she confirmed that the legal will be about 15 days. Please update how they buy", "log", "Ridgeline Logistics", { questionKey: "process", summary: "She confirmed that the legal will be about 15 days", buyerName: "Dana Ortiz" }],
  ["Spoke to Marcus, they need to be live by April and he signs anything over 200k", "log", "Ridgeline Logistics", { points: 2 }],
  ["Ask Dana to confirm the legal timeline", "confirm", "Ridgeline Logistics", { buyerName: "Dana Ortiz" }],
  ["Prepare a Buyer Confirm for Halcyon", "confirm", "Halcyon Parts"],
  ["Move Ridgeline to best case", "update", "Ridgeline Logistics", { category: "best_case" }],
  ["Change the Halcyon close date to 2027-01-29", "update", "Halcyon Parts", { closeDate: "2027-01-29" }],
  ["Set the next step on Ridgeline to send the redlines to Dana", "update", "Ridgeline Logistics", { nextStep: "Send the redlines to Dana" }],
  ["Submit my forecast: worst 310k, commit 437k, best 560k", "forecast_call", undefined, { worst: 310000, commit: 437000, best: 560000 }],
];
/** One prompt for every change a card can make. The panel's id is the change; nothing saves here either. */
const DO: Record<string, Case[]> = {
  "jordan@demo.verity": [
    ["Approve the CRM updates", "change:approve_crm"],
    ["Reject the Ridgeline CRM update", "change:reject_crm"],
    ["Mark my first move done", "change:move_outcome", undefined, { outcome: "answered" }],
    ["Mark the recap for Kestrel as sent", "change:recap", undefined, { status: "sent" }],
    ["Mark all my alerts as read", "change:alerts_read"],
    ["Turn off my morning digest", "change:alerts", undefined, { digest: "no" }],
    ["Log their reply: \"Yes, legal signs last\" from Dana Ortiz", "change:ask_answer", undefined, { text: "Yes, legal signs last", from: "Dana Ortiz" }],
    ["Record a question for Ridgeline by email", "change:ask_send", undefined, { channel: "email" }],
    ["Start a play for Halcyon", "change:play_start"],
    ["Log outreach on Halcyon", "change:outreach", undefined, { outcome: "sent" }],
    ["Add the account Northwind Tools, northwind.com", "change:account_add", undefined, { name: "Northwind Tools", website: "northwind.com" }],
    ["Confirm Dana as the champion at Ridgeline", "change:person_role", undefined, { confirmedRole: "champion" }],
    ["Add Priya Shah, CFO, to the Ridgeline plan as a stakeholder", "change:person_add", undefined, { name: "Priya Shah", title: "CFO" }],
    ["Add a saving of $120k a year for less overtime to Ridgeline", "change:value_add", undefined, { amount: 120000, kind: "annual", label: "Less overtime" }],
    ["Change the overtime saving at Ridgeline to $90k", "change:value_edit", undefined, { amount: 90000 }],
    ["Set the coverage on the Ridgeline capability to partial", "change:capability_edit", undefined, { coverage: "partial" }],
    ["Add a requirement to Ridgeline: single sign-on", "change:capability_add", undefined, { capability: "Single sign-on" }],
    ["Add a step to the mutual plan with Ridgeline: security review by 2027-01-15", "change:mutual_add", undefined, { text: "Security review", dueDate: "2027-01-15" }],
    ["Mark the legal step at Ridgeline as done", "change:mutual_edit", undefined, { status: "done" }],
    ["Add a next action to the Ridgeline account plan: call the CFO", "change:step_add", undefined, { text: "Call the CFO" }],
    ["Remove a person from the Ridgeline plan", "change:plan_remove"],
    ["Set the priority at Ridgeline to cut overtime by a third", "change:plan_edit", undefined, { priorityText: "Cut overtime by a third" }],
    ["Set the vertical for Ridgeline", "change:vertical"],
    ["Start a proposal for Halcyon", "change:proposal_start"],
    ["Create a proposal link for Ridgeline to Dana Ortiz", "change:proposal_send", undefined, { name: "Dana Ortiz", format: "full" }],
    ["Set the discount on the Ridgeline quote to 10%", "change:quote_line", undefined, { discountPct: 10 }],
    ["Add \"Premium support\" to the Ridgeline quote at $20,000 a year", "change:quote_add", undefined, { product: "Premium support", listPrice: 20000, recurring: "yes" }],
    ["Remove a line from the Ridgeline quote", "change:quote_remove"],
    ["Use the quote for my Ridgeline forecast", "change:proposal_basis", undefined, { basis: "actual" }],
    ["Change the Ridgeline proposal title to A faster dock", "change:proposal_edit", undefined, { title: "A faster dock" }],
    ["Request a demo for Halcyon: show the dock app", "change:se_request", undefined, { kind: "demo", ask: "Show the dock app" }],
    ["Mark the success criteria on the Ridgeline tech win as confirmed: Dana agreed them on the call", "change:tech_item", undefined, { status: "verified" }],
    ["Confirm the evidence on Ridgeline", "confirm", "Ridgeline Logistics"],
    ["Give Lena Park Vibe access", null], ["Submit the team forecast at 2m", null], ["Add a gate for legal review", null], ["Upload a call recording", null], ["Confirm", null], ["Cancel", null],
  ],
  "alex@demo.verity": [
    ["Change the Ridgeline website to ridgeline.com", "change:account_website", undefined, { website: "ridgeline.com" }],
    ["Submit the team forecast: worst 1.1m, commit 1.4m, best 1.9m", "change:team_call", undefined, { worst: 1100000, commit: 1400000, best: 1900000 }],
    ["Mark Ridgeline as reviewed, the evidence holds", "change:review_deal", undefined, { outcome: "holds" }],
    ["Approve the Ridgeline proposal", "change:send_ok"],
    ["Set Ridgeline's close date to 2027-01-20", "evidence", "Ridgeline Logistics"],
  ],
  "morgan@demo.verity": [["Take a request", "change:se_take"], ["Finish the request", "change:se_done"], ["Log how the demo went: it landed", "change:demo_debrief", undefined, { outcome: "landed" }]],
  "avery@demo.verity": [["Move a renewal to terms agreed", "change:renewal_stage", undefined, { stage: "terms_agreed" }], ["Give expansion to the AE", "change:expansion_owner", undefined, { owner: "ae" }], ["Dismiss an expansion signal", "change:expansion_act", undefined, { action: "dismiss" }]],
  "admin@demo.verity": [
    ["Give Lena Park Vibe access", "change:user_edit", undefined, { vibeAccess: "yes" }],
    ["Make Sam Okafor a manager", "change:user_edit", undefined, { role: "manager" }],
    ["Add Robin Vale, robin@example.com, as a rep", "change:user_add", undefined, { name: "Robin Vale", email: "robin@example.com", role: "rep" }],
    ["Turn off MEDDIC", "change:module", undefined, { enabled: "no" }],
    ["Connect HubSpot", null], ["Change our logo", null],
  ],
};
const LEAD: Case[] = [
  ["Where is the team forecast ahead of the evidence?", "team_forecast"],
  ["How is the team tracking to quota?", "team_forecast"],
  ["Which commits aren't backed up?", "team_forecast"],
  ["Tell me about Brightwater", "evidence", "Brightwater Foods"],
  ["Who signs at Fairview?", "evidence", "Fairview Bakeries"],
  ["Where does Fairview Bakeries stand in the journey?", "journey", "Fairview Bakeries"],
];
const NONE: Case[] = [["What's the weather in Boston?", null], ["Tell me about the evidence for Acme Rockets", null], ["Write me a poem", null], ["asdf", null]];

type Answer = { by: string; headline: string | null; lines: { text: string; kind: string; cites: string[] }[]; panels: { panel: string; id: string | null; name: string | null; fill: Record<string, unknown> | null; change: { values: Record<string, unknown>; chosen: string[]; targets: { id: string; label: string }[] } | null }[]; choices: unknown[] };
async function call<T>(path: string, body: unknown, token?: string): Promise<T> {
  const r = await fetch(URL_ + path, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} ${r.status}: ${await r.text()}`);
  return r.json() as Promise<T>;
}
let failed = 0, total = 0;
for (const [email, cases] of [["jordan@demo.verity", [...REP, ...TELL, ...NONE]], ["alex@demo.verity", LEAD], ...Object.entries(DO)] as [string, Case[]][]) {
  const { token } = await call<{ token: string }>("/dev/sign-in", { email, org: "demo", accessCode: process.env.ASK_ACCESS_CODE });
  for (const [message, panel, subject, fill] of cases) {
    const a = await call<Answer>("/ask", { message, tz: "America/New_York" }, token);
    const problems: string[] = [];
    const got = a.panels[0];
    const opened = got?.panel === "change" ? `change:${got.id}` : got?.panel ?? null;
    if (opened !== panel) problems.push(`opened ${opened ?? "nothing"}, expected ${panel ?? "nothing"}`);
    if (subject && got && got.name !== subject) problems.push(`opened ${got.name}, expected ${subject}`);
    for (const [k, v] of Object.entries(fill ?? {})) {
      const x = (got?.change?.values ?? got?.fill)?.[k];
      // A list is checked by how many things are in it.
      if ((Array.isArray(x) ? x.length : x) !== v) problems.push(`filled ${k} with ${JSON.stringify(x)}, expected ${JSON.stringify(v)}`);
    }
    if (!a.lines.length && !a.headline) problems.push("empty answer");
    if (a.lines.some((l) => l.kind === "buyer" && !l.cites.length)) problems.push("a buyer line without a citation");
    total++; if (problems.length) failed++;
    console.log(`${problems.length ? "FAIL" : "ok  "} [${a.by}] ${message}${problems.length ? `\n       ${problems.join("; ")}` : ""}`);
    if (process.env.ASK_VERBOSE) console.log([a.headline, ...(got?.change ? [`card: ${JSON.stringify(got.change.values)} chosen ${got.change.chosen.map((c) => got.change!.targets.find((t) => t.id === c)!.label).join(" | ") || "none"} of ${got.change.targets.length}`] : []), ...a.lines.map((l) => `- (${l.kind}) ${l.text} ${l.cites.join(",")}`)].filter(Boolean).map((x) => `       ${x}`).join("\n"));
  }
}
console.log(`${total - failed} of ${total} passed`);
process.exit(failed ? 1 : 0);
