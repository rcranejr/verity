import { BUYER_QUESTIONS } from "./agreement.js";
import { CONFIRMED_KEYS } from "./confirmedRevenue.js";
import type { CustomFieldDef, SalesStage } from "./customLayer.js";
import { QUESTION_KEYS, type QuestionKey } from "./dealTruth.js";
import { fiscalQuarterOf } from "./fiscal.js";
import { ROLES, ROLE_KEYS } from "./ontology.js";

/**
 * Screens a customer builds by describing them. A screen is data, never code: which deals or proposals, what to show, how to lay
 * them out. Selverity draws it from its own parts, so every fact keeps its Confirmed or To confirm label and each
 * person sees only the deals they could already see.
 */

export const SCREEN_RULES: string[] = [
  "Only the buyer confirms. An app can show what's confirmed and ask the buyer, but nothing in it marks an answer confirmed.",
  "A deal fact always shows whether the buyer confirmed it.",
  "An app never shows someone a record, feature or button they couldn't already use.",
];

export type ScreenView = "list" | "board" | "number";
export const SCREEN_VIEWS: { key: ScreenView; label: string }[] = [{ key: "list", label: "List" }, { key: "board", label: "Board" }, { key: "number", label: "Number" }];

/** What each row is. A proposal belongs to one deal, so it brings all of that deal's fields with it. The rest are in records.ts. */
export const SCREEN_OF = ["deals", "proposals", "accounts", "people", "meetings", "evidence", "asks", "promises", "steps", "signals", "customers", "customer_promises", "expansion", "se_requests", "tech", "recaps"] as const;
export type ScreenOf = (typeof SCREEN_OF)[number];
/** Rows that are deals underneath: only open ones show unless asked, and their money can be confirmed. */
export const isDealLike = (d: Pick<ScreenDef, "of">) => !d.of || d.of === "deals" || d.of === "proposals";
/** How far a proposal has got, as on the Proposals page. */
export const PROPOSAL_STEPS = [{ key: "drafted", label: "Drafted" }, { key: "sent", label: "Sent" }, { key: "opened", label: "Opened" }, { key: "shared", label: "Shared inside" }, { key: "questions", label: "Questions" }];

export type ScreenFieldType = "text" | "number" | "money" | "date" | "choice" | "boolean";
export interface ScreenField {
  key: string; label: string; type: ScreenFieldType;
  options?: { key: string; label: string }[];
  /** The value carries its own Confirmed or To confirm label. */
  proof?: boolean;
  /** One of the eight Deal Proof questions: the value is where the buyer stands on it. */
  question?: QuestionKey;
}

const PROOF_OPTIONS = [{ key: "verified", label: "Confirmed" }, { key: "claimed", label: "To confirm" }, { key: "at_risk", label: "At risk" }, { key: "missing", label: "Missing" }];
/** Short names for the questions, for a column heading. */
export const SCREEN_QUESTION_LABELS: Record<QuestionKey, string> = {
  why_change: "Problem", worth: "Value", decider: "Who signs", champion: "Champion", process: "Buying process", criteria: "Decision criteria", competition: "Competition", why_now: "Deadline",
};

/** Everything a screen can show or filter on for this customer, their own fields included. */
export function screenFields(stages: SalesStage[], custom: CustomFieldDef[]): ScreenField[] {
  return [
    { key: "name", label: "Deal", type: "text" },
    { key: "account", label: "Account", type: "text" },
    { key: "owner", label: "Owner", type: "text" },
    { key: "mine", label: "My own deals", type: "boolean" },
    { key: "amount", label: "Amount", type: "money" },
    { key: "stage", label: "Stage", type: "choice", options: stages.map((s) => ({ key: s.key, label: s.label })) },
    { key: "status", label: "Open or closed", type: "choice", options: [{ key: "open", label: "Open" }, { key: "won", label: "Won" }, { key: "lost", label: "Lost" }] },
    { key: "close_date", label: "Close date", type: "date" },
    { key: "category", label: "Forecast call", type: "choice", options: [{ key: "commit", label: "Commit" }, { key: "best_case", label: "Best case" }, { key: "pipeline", label: "Pipeline" }, { key: "omit", label: "Omit" }] },
    { key: "next_step", label: "Next step", type: "text" },
    { key: "proof", label: "Proof score", type: "number" },
    { key: "days_in_stage", label: "Days in stage", type: "number" },
    { key: "days_quiet", label: "Days since the buyer spoke", type: "number" },
    { key: "p.title", label: "Proposal title", type: "text" },
    { key: "p.summary", label: "Proposal summary", type: "text" },
    { key: "p.status", label: "Proposal status", type: "choice", options: PROPOSAL_STEPS },
    { key: "p.annual", label: "Proposal price a year", type: "money" },
    { key: "p.sent", label: "Proposal sent", type: "date" },
    { key: "p.words", label: "Proposal % in the buyer's words", type: "number" },
    ...QUESTION_KEYS.map((k): ScreenField => ({ key: `q.${k}`, label: SCREEN_QUESTION_LABELS[k], type: "choice", options: PROOF_OPTIONS, proof: true, question: k })),
    ...custom.map((f): ScreenField => ({
      key: `${f.concept}.${f.key}`, label: f.label, type: f.type, proof: f.concept === "deal" && !!f.needsProof,
      ...(f.type === "choice" ? { options: (f.options ?? []).map((o) => ({ key: o, label: o })) } : {}),
    })),
  ];
}

export type FilterOp = "is" | "is_not" | "contains" | "over" | "under" | "at_least" | "at_most" | "within_days" | "this_month" | "this_quarter" | "past" | "before" | "after" | "empty" | "filled";
export interface ScreenFilter { field: string; op: FilterOp; value?: string | number | boolean | string[] }
export interface ScreenDef {
  /** Deals when left out. */
  of?: ScreenOf;
  view: ScreenView;
  /** Every one must hold. Without one on "status", only open deals show. */
  filters: ScreenFilter[];
  /** Shown beside the deal's name. */
  columns: string[];
  groupBy?: string | null;
  sort?: { field: string; dir: "asc" | "desc" } | null;
  /** Puts an "Ask the buyer" button on each deal still waiting on this answer. */
  ask?: QuestionKey | null;
}
export interface Screen { name: string; /** Who has it in their menu. Empty means everyone. */ roles: string[]; def: ScreenDef }

export const SCREEN_LIMITS = { nameMax: 60, columns: 8, filters: 8, live: 20, rows: 200 } as const;
export const NO_VALUE_OPS: FilterOp[] = ["this_month", "this_quarter", "past", "empty", "filled"];
const NUMBER_OPS: FilterOp[] = ["over", "under", "at_least", "at_most", "empty", "filled"];
export const FILTER_OPS: Record<ScreenFieldType, FilterOp[]> = {
  text: ["contains", "is", "empty", "filled"], number: NUMBER_OPS, money: NUMBER_OPS, choice: ["is", "is_not", "empty", "filled"], boolean: ["is", "empty", "filled"],
  date: ["within_days", "this_month", "this_quarter", "past", "before", "after", "empty", "filled"],
};
export const canGroupBy = (f: ScreenField) => f.key === "deal" || f.key === "csm" || f.type === "choice" || f.type === "boolean" && f.key !== "mine" || f.key === "owner" || f.key === "account";
/** The questions a buyer can be asked outright. Who champions us and who we're up against aren't among them. */
export const ASKABLE = Object.keys(BUYER_QUESTIONS) as QuestionKey[];

const realDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

/** The money a screen adds up: what the deal is worth, or what the proposal costs in a year. */
export const moneyField = (d: Pick<ScreenDef, "of">) => (d.of === "proposals" ? "p.annual" : "amount");

/** Everything wrong with a screen, in plain English. An empty list means it can go live. */
export function screenProblems(s: Screen, fields: ScreenField[]): string[] {
  const p: string[] = [];
  const by = new Map(fields.map((f) => [f.key, f]));
  const d = s.def;
  if (!s.name.trim()) p.push("Give the screen a name.");
  if (s.name.length > SCREEN_LIMITS.nameMax) p.push(`Keep the name under ${SCREEN_LIMITS.nameMax} characters.`);
  for (const r of s.roles) if (!(ROLE_KEYS as string[]).includes(r)) p.push(`"${r}" isn't a role in Selverity.`);
  if (d.filters.length > SCREEN_LIMITS.filters) p.push(`A screen can have at most ${SCREEN_LIMITS.filters} conditions.`);
  if (d.columns.length > SCREEN_LIMITS.columns) p.push(`A screen can show at most ${SCREEN_LIMITS.columns} columns beside the name.`);
  if (new Set(d.columns).size !== d.columns.length) p.push("A column is listed twice.");
  for (const c of d.columns) if (!by.has(c)) p.push(`There's no field called "${c}" to show.`);
  for (const x of d.filters) {
    const f = by.get(x.field);
    if (!f) { p.push(`There's no field called "${x.field}" to filter on.`); continue; }
    if (!FILTER_OPS[f.type].includes(x.op)) { p.push(`"${f.label}" can't be filtered that way.`); continue; }
    if (NO_VALUE_OPS.includes(x.op)) continue;
    const v = x.value;
    if (f.type === "choice") {
      const vs = Array.isArray(v) ? v : [];
      if (!vs.length) p.push(`Say which "${f.label}" to look for.`);
      for (const o of vs) if (!f.options?.some((y) => y.key === o)) p.push(`"${o}" isn't one of the choices for "${f.label}".`);
    } else if (f.type === "boolean") { if (typeof v !== "boolean") p.push(`"${f.label}" is yes or no.`); }
    else if (f.type === "text") { if (typeof v !== "string" || !v.trim() || v.length > 100) p.push(`Say what "${f.label}" should say.`); }
    else if (f.type === "date" && x.op !== "within_days") { if (!realDate(v)) p.push(`"${f.label}" needs a real date.`); }
    else if (typeof v !== "number" || !Number.isFinite(v) || (x.op === "within_days" && (v < 0 || v > 3650))) p.push(`"${f.label}" needs a number.`);
  }
  if (d.view === "board" && !d.groupBy) p.push("A board needs something to group by, such as stage or owner.");
  if (d.groupBy) { const g = by.get(d.groupBy); if (!g || !canGroupBy(g)) p.push(`It can't be grouped by "${g?.label ?? d.groupBy}".`); }
  if (d.sort && !by.has(d.sort.field)) p.push(`There's no field called "${d.sort.field}" to sort by.`);
  if (d.ask && !ASKABLE.includes(d.ask)) p.push("That isn't a question Selverity can put to a buyer.");
  return p;
}

// ------------------------------------------------------------------------------------------------ in words

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
const orList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}`);
export function filterText(x: ScreenFilter, fields: ScreenField[]): string {
  const f = fields.find((y) => y.key === x.field);
  if (!f) return `${x.field} (no longer there)`;
  const num = (v: unknown) => (f.type === "money" ? usd(Number(v)) : String(v));
  const labels = orList((Array.isArray(x.value) ? x.value : []).map((v) => f.options?.find((o) => o.key === v)?.label ?? v));
  if (f.key === "mine") return x.value ? (f.label === "My own deals" ? "The viewer's own deals" : "The viewer's own") : "Other people's";
  switch (x.op) {
    case "is": return f.type === "choice" ? `${f.label}: ${labels}` : f.type === "boolean" ? `${f.label}: ${x.value ? "yes" : "no"}` : `${f.label} is ${x.value}`;
    case "is_not": return `${f.label}: not ${labels}`;
    case "contains": return `${f.label} contains "${x.value}"`;
    case "over": return `${f.label} over ${num(x.value)}`;
    case "under": return `${f.label} under ${num(x.value)}`;
    case "at_least": return `${f.label} at least ${num(x.value)}`;
    case "at_most": return `${f.label} at most ${num(x.value)}`;
    case "within_days": return `${f.label} in the next ${x.value} days`;
    case "this_month": return `${f.label} this month`;
    case "this_quarter": return `${f.label} this quarter`;
    case "past": return `${f.label} has passed`;
    case "before": return `${f.label} before ${x.value}`;
    case "after": return `${f.label} after ${x.value}`;
    case "empty": return `${f.label} is blank`;
    case "filled": return `${f.label} is filled in`;
  }
}
export const rolesText = (roles: string[]) => (roles.length ? roles.map((r) => ROLES.find((x) => x.key === r)?.label ?? r).join(", ") : "Everyone");

// ------------------------------------------------------------------------------------------------ running one

/** One deal as a screen sees it, already limited to what the signed-in person may see. */
export interface ScreenRecord {
  id: string;
  values: Record<string, string | number | boolean | null>;
  /** For values that carry proof: whether the buyer confirmed it. */
  state?: Record<string, "verified" | "claimed">;
}
export interface ScreenGroup { key: string; label: string; count: number; amount: number; confirmed: number; ids: string[] }
export interface ScreenResult { records: ScreenRecord[]; count: number; amount: number; /** Dollars where the buyer confirmed the problem, the value and who signs. */ confirmed: number; groups: ScreenGroup[] }

const DAY = 86_400_000;
function holds(x: ScreenFilter, f: ScreenField, v: ScreenRecord["values"][string], today: string, fyStartMonth: number): boolean {
  const blank = v === null || v === undefined || v === "";
  if (x.op === "empty") return blank;
  if (x.op === "filled") return !blank;
  // Not being something includes having nothing there.
  if (x.op === "is_not") return blank || !(x.value as string[]).includes(String(v));
  if (blank) return false;
  if (f.type === "choice") return (x.value as string[]).includes(String(v));
  if (f.type === "boolean") return v === x.value;
  if (f.type === "text") { const a = String(v).toLowerCase(), b = String(x.value).trim().toLowerCase(); return x.op === "is" ? a === b : a.includes(b); }
  if (f.type === "date") {
    const d = String(v).slice(0, 10);
    if (x.op === "before") return d < String(x.value);
    if (x.op === "after") return d > String(x.value);
    if (x.op === "past") return d < today;
    if (x.op === "this_month") return d.slice(0, 7) === today.slice(0, 7);
    if (x.op === "this_quarter") { const q = fiscalQuarterOf(new Date(`${today}T00:00:00Z`), fyStartMonth), t = Date.parse(d); return t >= q.start.getTime() && t < q.end.getTime(); }
    const days = (Date.parse(d) - Date.parse(today)) / DAY;
    return days >= 0 && days <= Number(x.value);
  }
  const n = Number(v), w = Number(x.value);
  return x.op === "over" ? n > w : x.op === "under" ? n < w : x.op === "at_least" ? n >= w : n <= w;
}

/** The deals a screen shows, in order, with its totals and groups. The definition must have passed screenProblems. */
export function runScreen(def: ScreenDef, records: ScreenRecord[], fields: ScreenField[], today: string, fyStartMonth = 1): ScreenResult {
  const by = new Map(fields.map((f) => [f.key, f]));
  const filters = !isDealLike(def) || def.filters.some((x) => x.field === "status") ? def.filters : [{ field: "status", op: "is" as const, value: ["open"] }, ...def.filters];
  const hit = records.filter((r) => filters.every((x) => holds(x, by.get(x.field)!, r.values[x.field] ?? null, today, fyStartMonth)));
  const money = moneyField(def), sort = def.sort ?? { field: money, dir: "desc" as const }, sf = by.get(sort.field), sign = sort.dir === "asc" ? 1 : -1;
  // Choices sort in their own order (stages run left to right), everything else by value. Blanks go last either way.
  const rank = (r: ScreenRecord) => { const v = r.values[sort.field] ?? null; return v === null || v === "" ? null : sf?.type === "choice" ? sf.options!.findIndex((o) => o.key === v) : v; };
  hit.sort((a, b) => {
    const x = rank(a), y = rank(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return sign * (typeof x === "string" ? x.localeCompare(String(y)) : Number(x) - Number(y));
  });
  const amount = (rs: ScreenRecord[]) => rs.reduce((a, r) => a + Number(r.values[money] ?? 0), 0);
  const sure = (rs: ScreenRecord[]) => rs.filter((r) => CONFIRMED_KEYS.every((k) => r.values[`q.${k}`] === "verified"));
  const g = def.groupBy ? by.get(def.groupBy) : undefined;
  let groups: ScreenGroup[] = [];
  if (g) {
    const buckets = new Map<string, ScreenRecord[]>();
    // A board shows every stage, empty ones too, so a gap is visible. Closed won isn't a column for open deals.
    const openOnly = filters.some((x) => x.field === "status" && x.op === "is" && (x.value as string[]).join() === "open");
    if (g.type === "choice") for (const o of g.options ?? []) if (!(g.key === "stage" && openOnly && /^closed/.test(o.key))) buckets.set(o.key, []);
    for (const r of hit) { const v = r.values[g.key]; const k = v === null || v === undefined ? "" : String(v); buckets.set(k, [...(buckets.get(k) ?? []), r]); }
    groups = [...buckets].map(([key, rs]) => ({
      key, label: key === "" ? "Not set" : g.type === "boolean" ? (key === "true" ? "Yes" : "No") : g.options?.find((o) => o.key === key)?.label ?? key,
      count: rs.length, amount: amount(rs), confirmed: amount(sure(rs)), ids: rs.map((r) => r.id),
    }));
    if (g.type !== "choice") groups.sort((a, b) => b.amount - a.amount || b.count - a.count);
  }
  return { records: hit, count: hit.length, amount: amount(hit), confirmed: amount(sure(hit)), groups };
}
