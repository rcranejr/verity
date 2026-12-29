import type { QuestionKey } from "./dealTruth.js";
import type { RoleKey } from "./ontology.js";
import { ASKABLE, SCREEN_LIMITS, SCREEN_RULES, canGroupBy, moneyField, type Screen, type ScreenField, type ScreenFilter, type ScreenOf } from "./screens.js";

/**
 * A screen read from the words alone, for when Claude isn't connected. It takes out each part it understands, and says
 * which words it didn't use rather than guessing. The result goes through the same checks as Claude's.
 */
export interface ScreenWords { reply: string; screen: Screen | null; /** The rule that stops it, word for word. */ rule?: string }

export const SCREEN_EXAMPLES = [
  "Deals over $50k where the buyer hasn't confirmed value",
  "A board of deals closing this quarter by stage",
  "Total pipeline by owner, for managers",
  "Deals where the buyer has been quiet for 14 days",
  "All my proposals with their summaries",
];

export const DEFAULT_COLUMNS = ["account", "owner", "amount", "stage", "close_date"];
export const PROPOSAL_COLUMNS = ["owner", "p.annual", "p.status"];
export const blankScreen = (): Screen => ({ name: "", roles: [], def: { view: "list", filters: [], columns: [...DEFAULT_COLUMNS], groupBy: null, sort: { field: "amount", dir: "desc" }, ask: null } });

const TOPICS: [QuestionKey, string][] = [
  ["decider", "who signs(?: it)?|who decides|who pays|decision[- ]makers?|deciders?|signers?|economic buyers?"],
  ["why_now", "why now|urgency|deadlines?|timing|timelines?"],
  ["process", "buying process|how they buy|process|procurement|paperwork|legal steps"],
  ["criteria", "decision criteria|criteria|requirements|what they'?ll judge us on"],
  ["why_change", "why change|(?:the |their )?problems?|pains?|needs?"],
  ["worth", "what it'?s worth|worth|values?|budgets?|roi|business cases?"],
  ["champion", "champions?"], ["competition", "competition|competitors?"],
];
const ROLE_WORDS: [RoleKey, string][] = [
  ["rep", "reps?|sellers?|sales ?people|account executives?|aes?"], ["manager", "managers?"], ["vp", "vps?"], ["se", "ses?|sales engineers?|solutions engineers?"], ["csm", "csms?|customer success"],
  ["revops", "revops|rev ops"], ["cro", "cros?"], ["cco", "ccos?"], ["admin", "admins?"],
];
const ALSO: Record<string, string> = {
  owner: "owners?|reps?|salesperson|seller", stage: "(?:sales |deal )?stages?", amount: "amounts?|size|deal size", close_date: "close dates?|closing dates?", category: "forecast(?: call| category)?", proof: "proof(?: score)?",
  account: "accounts?|company|companies|customers?", next_step: "next steps?", days_quiet: "days (?:since the buyer spoke|quiet)", days_in_stage: "days in stage", status: "status",
};
/** On a proposal screen these words mean the proposal; on a deal screen they need "proposal" in front. */
const PROPOSAL_WORDS: Record<string, string> = { "p.title": "titles?|headlines?", "p.summary": "summar(?:y|ies)|overviews?|descriptions?", "p.status": "status(?:es)?|progress", "p.annual": "prices?|amounts?|totals?|costs?|values?", "p.sent": "sent dates?|date sent|when (?:it was|they were) sent", "p.words": "buyer'?s words" };
const esc = (s: string) => s.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordsFor = (f: ScreenField, of: ScreenOf = "deals"): string => (PROPOSAL_WORDS[f.key] ? `${esc(f.label)}|(?:proposal )${of === "proposals" ? "?" : ""}(?:${PROPOSAL_WORDS[f.key]})` : f.question ? TOPICS.find(([k]) => k === f.question)![1] : ALSO[f.key] ? `${esc(f.label)}|${ALSO[f.key]}` : esc(f.label));
/** Words that carry no condition of their own, so leaving them out changes nothing. */
const FILLER = new Set(("a an the of for in on at to by with and or that which where whose who is are be has have had been i we me my our us you want need would like please can could show see give list lists view screen page board boards build make create new add all any every each deal deals opportunity opportunities " +
  "open pipeline buyer buyers customer them their they it its this these those from as only just total sum number count how much many me sorted grouped group split sort first proposal proposals quote quotes one column columns also then so still yet total dollars now currently us let ask button there").split(" "));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A short name from what was asked for: "Show me a list of deals over $50k" is "Deals over $50k". */
export function nameFromWords(message: string): string {
  const s = message.trim().replace(/\s+/g, " ").replace(/[.?!]+$/, "")
    .replace(/^(?:please |can you |could you |i want (?:to see )?|i'd like (?:to see )?|we need |let'?s )+/i, "")
    .replace(/^(?:show me|show|give me|build me|build|make me|make|create|add|list)\s+/i, "").replace(/^(?:a|an|the)\s+/i, "")
    .replace(/^(?:new )?(?:screen|list|board|page|view)\s+(?:of|with|for|showing|that shows)\s+/i, "").replace(/,?\s+for (?:the )?[\w ]+s$/i, "").replace(/^(?:(?:all|my|our|the|of)\s+)+/i, "");
  if (s.length <= SCREEN_LIMITS.nameMax) return cap(s);
  return cap(s.slice(0, SCREEN_LIMITS.nameMax - 1).replace(/\s+\S*$/, ""));
}

export function screenFromWords(message: string, current: Screen | null, fields: ScreenField[]): ScreenWords {
  let m = ` ${message.trim().replace(/[’‘]/g, "'").replace(/\s+/g, " ")} `;
  const refuse = (i: number, more: string): ScreenWords => ({ reply: `Selverity can't do that. ${SCREEN_RULES[i]} ${more}`, screen: null, rule: SCREEN_RULES[i]! });
  if (/\b(mark|tick|set|let|allow|count|treat)\b.*\bconfirm(ed)?\b/i.test(m) && !/\bbuyers?\b.*\bconfirm|\bask\b/i.test(m)) return refuse(0, "You can add an \"Ask the buyer\" button instead.");
  if (/\b(reps?|everyone|anyone|people)\b.*\bsees?\b.*\b(all|every|everyone's|each other's|other (?:people|reps?)'?s?)\b.*\bdeals?\b/i.test(m)) return refuse(2, "Managers and leaders already see their teams' deals on the same screen.");

  const s: Screen = structuredClone(current ?? blankScreen()), d = s.def;
  let read = 0;
  const eat = (re: RegExp): RegExpMatchArray | null => { const x = m.match(re); if (x) { m = m.replace(x[0], " | "); read++; } return x; };
  const put = (f: ScreenFilter) => { d.filters = [...d.filters.filter((x) => x.field !== f.field), f]; };
  const show = (k: string) => { if (!d.columns.includes(k) && k !== "name" && k !== "mine" && k !== "status") d.columns.push(k); };

  let x = current && m.match(/\b(?:rename|call|name)\s+(?:it|this|the screen)\s+(?:to\s+|as\s+)?"?([^"]+?)"?\s*[.!]?\s*$/i);
  if (x) { s.name = cap(x[1]!.trim()).slice(0, SCREEN_LIMITS.nameMax); m = " "; read++; }

  // Deals without a proposal are deals. Any other mention of proposals means a row for each one ("in Proposal" is a stage).
  if (eat(/\b(?:(?:with |that have |have )?no|without(?: an?| any)?|missing an?) proposals?(?: yet)?\b/i)) { put({ field: "p.status", op: "empty" }); if (d.of) delete d.of; }
  else if (/\b(?:proposals|quotes)\b|\bproposal (?:summar|status|title|price|total)/i.test(m)) {
    if (d.of !== "proposals") { d.of = "proposals"; d.columns = [...PROPOSAL_COLUMNS, ...d.columns.filter((c) => c.startsWith("q."))]; if (!d.sort || d.sort.field === "amount") d.sort = { field: "p.annual", dir: "desc" }; d.filters = d.filters.map((f) => (f.field === "amount" ? { ...f, field: "p.annual" } : f)); }
    m = m.replace(/\b(?:proposals|quotes)\b/gi, "proposals").replace(/\bproposal (?=summar|status|title|price|total)/gi, "proposals with "); read++;
    if (eat(/\b(?:that |which )?(?:(?:have|has|are|were)(?:n't| not)(?: been)? opened|(?:not|never)(?: been)? opened(?: yet)?|unopened|nobody (?:has )?opened)\b/i)) { eat(/\b(?:that (?:were|are|have been) )?sent(?: but)?\b/i); put({ field: "p.status", op: "is", value: ["sent"] }); }
    else if (eat(/\b(?:drafts?|drafted|unsent|(?:that )?(?:have|has|are)?(?:n't| not)(?: been)? sent(?: yet)?)\b/i)) put({ field: "p.status", op: "is", value: ["drafted"] });
    else if (eat(/\b(?:that |which )?(?:the )?(?:buyers? )?(?:has |have |were |been )*(?:opened|read)\b/i)) put({ field: "p.status", op: "is", value: ["opened", "shared", "questions"] });
    else if (eat(/\b(?:with|that have|has) (?:buyer |open )?questions\b/i)) put({ field: "p.status", op: "is", value: ["questions"] });
    else if (eat(/\b(?:that |which )?(?:(?:we(?:'ve)?|have|were|been|are) )*sent\b(?! dates?)/i)) put({ field: "p.status", op: "is", value: ["sent", "opened", "shared", "questions"] });
  }
  const of = d.of ?? "deals", money = moneyField(d);

  // Ask the buyer, about whatever the rest of the sentence is about.
  const wantsAsk = eat(/\b(?:and |with )?(?:an? )?(?:button to |let (?:them|reps?|me|us) )?"?ask(?:s|ing)? (?:the |each )?buyers?"?(?: button)?(?: to confirm(?: it| that)?)?(?: about)?\b/i);
  const noAsk = !wantsAsk && eat(/\b(?:remove|without|no|drop)\s+(?:the\s+)?ask(?: the buyer)?(?: button)?\b/i);

  // Where the buyer stands on a question. "Not" first, so "hasn't confirmed value" is never read as confirmed.
  let about: QuestionKey | null = null, waiting: QuestionKey | null = null;
  for (const [k, w] of TOPICS) {
    const T = `(?:the |their |a |an |any |what )?(?:${w})\\b`, NOT = "(?:hasn't|has not|haven't|have not|hasnt|didn't|did not|never|not)";
    if (eat(new RegExp(`\\b(?:(?:where|when|that|which|whose)\\s+)?(?:the\\s+|our\\s+)?buyers?\\s+${NOT}\\s+(?:yet\\s+)?(?:confirm(?:ed)?|agreed?(?: on| to)?|said|told us)\\s+${T}(?:\\s+yet)?`, "i"))
      ?? eat(new RegExp(`\\b(?:where |with |whose )?${T}\\s+(?:is|are)(?:n't| not)\\s+(?:yet\\s+)?confirmed(?:\\s+yet)?`, "i"))
      ?? eat(new RegExp(`\\b(?:(?:with|have|has) )?(?:no|without|missing|unconfirmed)\\s+(?:a |an |any )?(?:confirmed )?(?:${w})\\b(?:\\s+confirmed)?`, "i"))) {
      put({ field: `q.${k}`, op: "is_not", value: ["verified"] }); show(`q.${k}`); about ??= k; waiting ??= k;
    } else if (eat(new RegExp(`\\b(?:(?:where|when|that|which|whose)\\s+)?(?:the\\s+|our\\s+)?buyers?\\s+(?:has\\s+|have\\s+)?(?:confirmed|agreed(?: on| to)?)\\s+${T}`, "i")) ?? eat(new RegExp(`\\b(?:with |where )?(?:an? )?confirmed\\s+(?:${w})\\b`, "i")) ?? eat(new RegExp(`\\b(?:where |whose )${T}\\s+(?:is|are)\\s+confirmed`, "i"))) {
      put({ field: `q.${k}`, op: "is", value: ["verified"] }); show(`q.${k}`); about ??= k;
    }
  }

  const N = "\\$?\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\s*(k|m|thousand|million)?\\b";
  const num = (a: string, unit?: string) => Number(a.replace(/,/g, "")) * (/^(k|thousand)$/i.test(unit ?? "") ? 1000 : /^(m|million)$/i.test(unit ?? "") ? 1_000_000 : 1);
  const OPS: [ScreenFilter["op"], string][] = [["at_least", "at least|of at least|no less than|minimum(?: of)?"], ["at_most", "at most|no more than|up to|maximum(?: of)?"], ["over", "over|above|more than|greater than|bigger than|larger than|>"], ["under", "under|below|less than|smaller than|<"]];

  // Counts of days and the proof score, before a bare number is read as money.
  x = eat(/\b(?:where |that )?(?:the )?buyers? (?:has |have |is |are )?(?:been |gone )?(?:quiet|silent)(?: for)?(?: (?:over|more than|at least))? (\d+) days?\b/i)
    ?? eat(/\b(?:quiet|silent|no word(?: from (?:the )?buyers?)?|not heard from (?:the )?buyers?)(?: for| in)?(?: (?:over|more than|at least))? (\d+) days?\b/i);
  if (x) { put({ field: "days_quiet", op: "at_least", value: Number(x[1]) }); show("days_quiet"); }
  x = eat(/\b(?:stuck|sitting|in (?:the same |their )?stage)(?: in (?:the same |their )?stage)?(?: for)?(?: (?:over|more than|at least))? (\d+) days?\b/i);
  if (x) { put({ field: "days_in_stage", op: "at_least", value: Number(x[1]) }); show("days_in_stage"); }
  for (const [op, w] of OPS) {
    x = eat(new RegExp(`\\b(?:with )?(?:a )?proof(?: score)?(?: is| of)?\\s+(?:${w})\\s+(\\d{1,3})\\s*%?`, "i"));
    if (x) { put({ field: "proof", op, value: Number(x[1]) }); show("proof"); }
  }

  // When it closes.
  const closes = "\\b(?:that |which )?(?:clos(?:e|es|ing)|due|close dates?(?: is)?)\\s+(?:in |within |during )?";
  if (eat(new RegExp(`${closes}(?:this|the current) quarter\\b`, "i")) ?? eat(/\bthis quarter(?:'s)?\b/i)) put({ field: "close_date", op: "this_quarter" });
  else if (eat(new RegExp(`${closes}(?:this|the current) month\\b`, "i")) ?? eat(/\bthis month(?:'s)?\b/i)) put({ field: "close_date", op: "this_month" });
  else if (eat(/\b(?:with |where |whose )?(?:a |the )?close dates?(?: has| have| that)*(?: already)? (?:passed|in the past|gone by)\b/i) ?? eat(/\b(?:past[- ]due|overdue)\b/i)) put({ field: "close_date", op: "past" });
  else if ((x = eat(new RegExp(`${closes}(?:the )?(?:next )?(\\d+) (day|week|month)s?\\b`, "i")) ?? eat(/\b(?:in|within) the next (\d+) (day|week|month)s?\b/i))) put({ field: "close_date", op: "within_days", value: Number(x[1]) * (/^w/i.test(x[2]!) ? 7 : /^m/i.test(x[2]!) ? 30 : 1) });

  // The customer's own number, date-free fields and choices, by name.
  for (const f of fields.filter((y) => /^(deal|account)\./.test(y.key) && !FILLER.has(y.label.toLowerCase()))) {
    const L = esc(f.label);
    if (f.type === "choice") for (const o of f.options ?? []) if (eat(new RegExp(`\\b(?:where |with |whose )?(?:the )?${L}\\s*(?:is|=|:|of)?\\s+${esc(o.label)}(?!\\w)`, "i"))) { put({ field: f.key, op: "is", value: [o.key] }); show(f.key); }
    if (f.type === "number") for (const [op, w] of OPS) { x = eat(new RegExp(`\\b(?:where |with )?(?:an? |the )?${L}(?: is| of)?\\s+(?:${w})\\s+${N}`, "i")); if (x) { put({ field: f.key, op, value: num(x[1]!, x[2]) }); show(f.key); } }
    if (f.type === "boolean") { if (eat(new RegExp(`\\b(?:not|isn't|no) ${L}\\b|\\b${L}(?: is|:)? no\\b`, "i"))) { put({ field: f.key, op: "is", value: false }); show(f.key); } else if (eat(new RegExp(`\\b${L}(?: is|:)? yes\\b`, "i"))) { put({ field: f.key, op: "is", value: true }); show(f.key); } }
    if (eat(new RegExp(`\\b(?:no|without(?: an?)?|missing|blank) ${L}\\b`, "i"))) { put({ field: f.key, op: "empty" }); show(f.key); }
  }

  for (const [op, w] of OPS) { x = eat(new RegExp(`(?:\\b(?:worth|valued at) )?(?:\\b(?:${w.replace("|>", "").replace("|<", "")})|[<>])\\s*${N}`, "i")); if (x) { put({ field: money, op, value: num(x[1]!, x[2]) }); show(money); break; } }

  // Sorting and grouping, before their field names are read as columns.
  const every = fields.filter((f) => !(of === "proposals" && (f.key === "status" || f.key === "amount"))).sort((a, b) => b.label.length - a.label.length);
  if (eat(/\b(?:biggest|largest)(?: deals?)? first\b/i)) d.sort = { field: money, dir: "desc" };
  else if (eat(/\bsmallest(?: deals?)? first\b/i)) d.sort = { field: money, dir: "asc" };
  else if (eat(/\b(?:closing |close )?soonest(?: first)?\b/i)) d.sort = { field: "close_date", dir: "asc" };
  else for (const f of every) { x = eat(new RegExp(`\\b(?:sort(?:ed)?|order(?:ed)?|rank(?:ed)?)(?: it| them)? by (?:the )?(?:${wordsFor(f, of)})\\b(?:,? (ascending|lowest first|low to high|descending|highest first|high to low))?`, "i")); if (x) { d.sort = { field: f.key, dir: x[1] ? (/^(asc|low)/i.test(x[1]) ? "asc" : "desc") : ["money", "number"].includes(f.type) ? "desc" : "asc" }; break; } }
  for (const f of every.filter(canGroupBy)) if (eat(new RegExp(`\\b(?:group(?:ed)?|split|broken down|columns?|for each|per)?(?: it| them)?\\s*\\b(?:by|per|for each) (?:the )?(?:${wordsFor(f, of)})\\b`, "i"))) { d.groupBy = f.key; break; }

  // How it's laid out.
  if (eat(/\b(?:as )?(?:an? )?(?:kanban )?boards?\b/i)) d.view = "board";
  else if (eat(/\b(?:how much|how many|(?:as )?(?:an? |one )?(?:big )?number|totals?|sum)\b/i)) d.view = "number";
  else if (eat(/\b(?:as )?(?:an? )?(?:list|table)\b/i)) d.view = "list";
  if (d.view === "board" && !d.groupBy) d.groupBy = of === "proposals" ? "p.status" : "stage";

  // Which deals, by stage, result and whose.
  const stage = fields.find((f) => f.key === "stage")!;
  const inStages = (stage.options ?? []).filter((o) => eat(new RegExp(`\\b(?:(?:that are |now )?in |at |or |and )?(?:the )?${esc(o.label)}(?: stage)?\\b`, "i"))).map((o) => o.key);
  if (inStages.length) { put({ field: "stage", op: "is", value: inStages }); if (inStages.some((k) => k === "closed_won")) put({ field: "status", op: "is", value: ["won"] }); }
  if (eat(/\b(?:deals? we(?:'ve)? )?lost(?: deals)?\b/i)) put({ field: "status", op: "is", value: ["lost"] });
  else if (eat(/\b(?:deals? we(?:'ve)? )?won(?: deals)?\b/i)) put({ field: "status", op: "is", value: ["won"] });
  if (eat(/\bmy (?:own )?(?=deals|open|pipeline|proposals)/i)) put({ field: "mine", op: "is", value: true });
  for (const o of fields.find((f) => f.key === "category")!.options!) if (eat(new RegExp(`\\b(?:in |called |marked )?(?:the )?${esc(o.label)} deals\\b|\\bin ${esc(o.label)}\\b`, "i"))) { put({ field: "category", op: "is", value: [o.key] }); show("category"); }

  // Who gets it.
  if (eat(/\bfor (?:everyone|everybody|all roles|the whole company)\b/i)) s.roles = [];
  else {
    const R = `(?:${ROLE_WORDS.map(([, w]) => w).join("|")})`;
    x = eat(new RegExp(`\\b(?:only )?for (?:the |our |all )?${R}(?:(?:,| and|,? or|, and) (?:the )?${R})*(?: only)?\\b`, "i"));
    if (x) s.roles = ROLE_WORDS.filter(([, w]) => new RegExp(`\\b(?:${w})\\b`, "i").test(x![0])).map(([k]) => k);
  }

  // Columns named outright.
  for (const f of every.filter((y) => y.key !== "name" && y.key !== "mine")) {
    if (eat(new RegExp(`\\b(?:remove|hide|drop) (?:the )?(?:${wordsFor(f, of)})(?: column)?\\b`, "i"))) { d.columns = d.columns.filter((c) => c !== f.key); d.filters = d.filters.filter((c) => c.field !== f.key); }
    else if (eat(new RegExp(`\\b(?:show|add|include|with|and) (?:me )?(?:the |a |an |their |its )?(?:${wordsFor(f, of)})(?: column)?\\b(?! deals)`, "i"))) show(f.key);
  }

  if (wantsAsk) d.ask = [about, ...TOPICS.filter(([, w]) => new RegExp(`\\b(?:${w})\\b`, "i").test(m)).map(([k]) => k), current?.def.filters.find((f) => f.field.startsWith("q."))?.field.slice(2) as QuestionKey | undefined].find((k): k is QuestionKey => !!k && ASKABLE.includes(k)) ?? "worth";
  else if (noAsk) d.ask = null;
  else if (waiting && ASKABLE.includes(waiting)) d.ask = waiting;
  if (d.ask) show(`q.${d.ask}`);
  if (d.columns.length > SCREEN_LIMITS.columns) d.columns = [...d.columns.filter((c) => c === `q.${d.ask}` || d.filters.some((f) => f.field === c)), ...d.columns.filter((c) => c !== `q.${d.ask}` && !d.filters.some((f) => f.field === c))].slice(0, SCREEN_LIMITS.columns);

  const unused = [...new Set((m.toLowerCase().match(/[a-z0-9$][a-z0-9$%'-]*/g) ?? []).filter((w) => !FILLER.has(w)))];
  const asked = /\bdeals?\b|\bopportunit|\bpipeline\b|\bproposals?\b|\bquotes\b/i.test(message);
  const other = !current && !asked && message.match(/\b(meetings?|calls?|contacts?|people|emails?|tasks?|activit(?:y|ies)|leads?|accounts?|customers?|companies|quotas?|commissions?|products?|tickets?|invoices?|contracts?)\b/i);
  if (other) return { reply: `Screens can show deals and proposals so far, not ${other[1]!.toLowerCase()}. You could ask for deals or proposals instead, for example "${SCREEN_EXAMPLES[4]}".`, screen: null };
  if (!read && (current || !asked)) return { reply: `I couldn't read a screen from that. Say which deals or proposals, for example "${SCREEN_EXAMPLES[0]}".`, screen: null };
  if (!s.name) s.name = nameFromWords(message);
  const missed = unused.length ? ` I didn't use ${unused.slice(0, 6).map((w) => `"${w}"`).join(", ")}, so check it shows what you meant.` : "";
  return { reply: `${current ? "Changed." : "Here's the screen."}${missed}`, screen: s };
}
