/**
 * Fifty real sales questions against the demo company: did Ask open the right panel for the right record, and does
 * every sentence about a buyer cite evidence? Run it against a server with demo sign-in:
 *   ASK_URL=http://localhost:3100/api pnpm --filter @verity/api exec tsx eval/ask.ts
 * Set ASK_ACCESS_CODE when the server needs one. With Claude connected it scores Claude; without, the built-in answers.
 */
const URL_ = process.env.ASK_URL ?? "http://localhost:3100/api";
type Case = [prompt: string, panel: string | null, subject?: string];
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
const LEAD: Case[] = [
  ["Where is the team forecast ahead of the evidence?", "team_forecast"],
  ["How is the team tracking to quota?", "team_forecast"],
  ["Which commits aren't backed up?", "team_forecast"],
  ["Tell me about Brightwater", "evidence", "Brightwater Foods"],
  ["Who signs at Fairview?", "evidence", "Fairview Bakeries"],
  ["Where does Fairview Bakeries stand in the journey?", "journey", "Fairview Bakeries"],
];
const NONE: Case[] = [["What's the weather in Boston?", null], ["Tell me about the evidence for Acme Rockets", null], ["Write me a poem", null], ["asdf", null]];

type Answer = { by: string; headline: string | null; lines: { text: string; kind: string; cites: string[] }[]; panels: { panel: string; name: string | null }[]; choices: unknown[] };
async function call<T>(path: string, body: unknown, token?: string): Promise<T> {
  const r = await fetch(URL_ + path, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} ${r.status}: ${await r.text()}`);
  return r.json() as Promise<T>;
}
let failed = 0, total = 0;
for (const [email, cases] of [["jordan@demo.verity", [...REP, ...NONE]], ["alex@demo.verity", LEAD]] as const) {
  const { token } = await call<{ token: string }>("/dev/sign-in", { email, org: "demo", accessCode: process.env.ASK_ACCESS_CODE });
  for (const [message, panel, subject] of cases) {
    const a = await call<Answer>("/ask", { message, tz: "America/New_York" }, token);
    const problems: string[] = [];
    const got = a.panels[0];
    if ((got?.panel ?? null) !== panel) problems.push(`opened ${got?.panel ?? "nothing"}, expected ${panel ?? "nothing"}`);
    if (subject && got && got.name !== subject) problems.push(`opened ${got.name}, expected ${subject}`);
    if (!a.lines.length && !a.headline) problems.push("empty answer");
    if (a.lines.some((l) => l.kind === "buyer" && !l.cites.length)) problems.push("a buyer line without a citation");
    total++; if (problems.length) failed++;
    console.log(`${problems.length ? "FAIL" : "ok  "} [${a.by}] ${message}${problems.length ? `\n       ${problems.join("; ")}` : ""}`);
    if (process.env.ASK_VERBOSE) console.log([a.headline, ...a.lines.map((l) => `- (${l.kind}) ${l.text} ${l.cites.join(",")}`)].filter(Boolean).map((x) => `       ${x}`).join("\n"));
  }
}
console.log(`${total - failed} of ${total} passed`);
process.exit(failed ? 1 : 0);
