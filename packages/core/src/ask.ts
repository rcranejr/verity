import { notePoints, startsAsCall, endsInOrder, isOrder, topicOf, type NotePoint } from "./callNote.js";
import { QUESTION_KEYS, QUESTIONS, type QuestionKey } from "./dealTruth.js";

/**
 * Ask: the prompt-only front end. A prompt opens tested panels of the app and gets a short, cited answer.
 * This file holds the parts that never depend on Claude: which panels exist, how a prompt is matched to a
 * record when Claude isn't connected, and the check every sentence must pass before anyone sees it.
 */
export type AskPanelKey = "evidence" | "journey" | "account" | "meeting" | "forecast" | "team_forecast" | "today" | "deals" | "change" | AskFormKey;
/** Panels that take input. They open filled in from the prompt; nothing saves until the person clicks. */
export type AskFormKey = "log" | "confirm" | "update" | "forecast_call";
export type AskSubject = "deal" | "account" | "meeting" | null;
export interface AskPanelDef { key: AskPanelKey; label: string; subject: AskSubject; about: string; roles?: string[]; feature?: string; fills?: string }

const LEADERS = ["manager", "vp", "cro", "revops", "admin"];
export const ASK_PANELS: AskPanelDef[] = [
  { key: "evidence", label: "Evidence", subject: "deal", about: "what the buyer confirmed on one deal, what is still to confirm, contradicted or missing, with quotes" },
  { key: "journey", label: "Buyer journey", subject: "deal", about: "which gate one deal has reached and what it needs to clear the next one" },
  { key: "account", label: "Account", subject: "account", about: "one account: the people, the story, the biggest gaps and room to grow" },
  { key: "meeting", label: "Meeting brief", subject: "meeting", about: "how to prepare for one meeting: goal, questions to ask, risks" },
  { key: "forecast", label: "Forecast", subject: null, about: "the user's own forecast: their call, the CRM and what the evidence backs", roles: ["rep"], feature: "forecast" },
  { key: "team_forecast", label: "Team forecast", subject: null, about: "the team's forecast by person, and commit deals the evidence doesn't back yet", roles: LEADERS, feature: "forecast" },
  { key: "today", label: "Today's moves", subject: null, about: "the user's most valuable moves today and today's meetings", roles: ["rep"] },
  { key: "deals", label: "Deals", subject: null, about: "the open deals the user can see, with proof scores" },
  { key: "log", label: "Log what you heard", subject: "deal", about: "record what the person heard or knows about a deal, such as after a phone call; it saves as to confirm",
    fills: "questionKey (one of: why_change, worth, decider, champion, process, criteria, competition, why_now), summary (what was said, in the person's own words), points (only when they said more than one separate thing: a list of {questionKey, summary}, one per thing), buyerName (who they heard it from), closeDate (YYYY-MM-DD, only if they said when the buyer will sign)" },
  { key: "confirm", label: "Buyer Confirm", subject: "deal", about: "prepare a link that asks a buyer to confirm what was heard", fills: "buyerName" },
  { key: "update", label: "Change the deal", subject: "deal", about: "change a deal's next step, close date or forecast category", fills: "nextStep, closeDate (YYYY-MM-DD), category (commit, best_case, pipeline or omit)" },
  { key: "forecast_call", label: "Submit your forecast", subject: null, about: "submit the person's own forecast call for this checkpoint", roles: ["rep"], feature: "forecast", fills: "worst, commit, best (plain dollar numbers the person gave), note" },
];
export const isAskForm = (k: string): k is AskFormKey => ["log", "confirm", "update", "forecast_call"].includes(k);

export const askPanelsFor = (role: string, features: string[]) =>
  ASK_PANELS.filter((p) => (!p.roles || p.roles.includes(role)) && (!p.feature || features.includes(p.feature)));

// ---------- Matching a prompt without Claude ----------

export const wordsOf = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/['’]s\b/g, "").split(/[^a-z0-9]+/).filter(Boolean);
/** Words too common to identify a record on their own. */
export const COMMON = new Set(["the", "a", "an", "and", "of", "for", "new", "past", "deal", "deals", "account", "year", "win", "loss", "call", "intro", "group", "company", "inc", "llc", "ltd", "corp", "co",
  "today", "forecast", "evidence", "buyer", "meeting", "next", "first", "my", "our", "team", "open", "best", "commit", "proof"]);

const oneEditApart = (a: string, b: string) => {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
};

export interface Named { id: string; name: string; closed?: boolean }

/**
 * The records a prompt names, best match only. The full name wins, then the first distinctive word ("Ridgeline" for
 * "Ridgeline Logistics"), then the same word one letter off. Open records win over closed ones. More than one result
 * means the prompt is ambiguous and the person should choose; a word shared by many records identifies none of them.
 */
export function matchNamed<T extends Named>(prompt: string, items: T[]): T[] {
  const said = wordsOf(prompt);
  const set = new Set(said);
  const line = ` ${said.join(" ")} `;
  let best = 0;
  let found: T[] = [];
  for (const it of items) {
    const w = wordsOf(it.name);
    const first = w.find((x) => x.length > 2 && !COMMON.has(x));
    if (!first) continue;
    let score = 0;
    if (w.length > 1 && line.includes(` ${w.join(" ")} `)) score = 1000 + w.length;
    else if (set.has(first)) score = 100 + w.filter((x) => x !== first && !COMMON.has(x) && set.has(x)).length;
    else if (first.length >= 6 && said.some((x) => x.length >= 5 && oneEditApart(x, first))) score = 50;
    if (!score) continue;
    if (score > best) { best = score; found = [it]; } else if (score === best) found.push(it);
  }
  const open = found.filter((x) => !x.closed);
  if (open.length) found = open;
  return found.length > 5 ? [] : found;
}

const PANEL_WORDS: [AskPanelKey, RegExp][] = [
  ["meeting", /\b(meeting|brief|prep|prepare|walk in|before (my|the) call|next call)\b/i],
  ["account", /\b(accounts?|stakeholders?|who do we know|relationships?|white ?space|expansion|initiatives?)\b/i],
  ["journey", /\b(journey|gates?|stuck|where (are|is|does)|next step|stage)\b/i],
  ["forecast", /\b(forecast|quota|quarter|commits?|my number|coverage)\b/i],
  ["deals", /\b(deals|pipeline|weakest|slipping)\b/i],
  ["today", /\b(today|my day|priorit\w*|focus|what should i|moves?|to-?do)\b/i],
  ["evidence", /\b(evidence|proof|prove[nd]?|know|confirm\w*|said|says|quotes?|risks?|missing|gaps?|contradict\w*)\b/i],
];
const QUESTION_WORDS: [QuestionKey, RegExp][] = [
  ["decider", /\b(who (decides|signs|pays)|decision maker|decider|economic buyer|sign(s|ing)? off)\b/i],
  ["champion", /\b(champion|fighting for us|on our side)\b/i],
  ["process", /\b(legal|procurement|paperwork|paper process|contracting|how (do )?they buy|buying process)\b/i],
  ["competition", /\b(compet\w+|up against|other vendors?|alternatives?)\b/i],
  ["criteria", /\b(criteria|judge|compare us|evaluat\w+|matters? (the )?most|most important)\b/i],
  ["why_now", /\b(why now|urgen\w+|deadline|timing)\b/i],
  ["worth", /\b(worth|roi|business case|savings?)\b/i],
  ["why_change", /\b(why change|pain|problem)\b/i],
];
/** The panels a prompt's wording asks for, in the order they'd be tried. Empty when it names none. */
export const panelsInWords = (prompt: string): AskPanelKey[] => PANEL_WORDS.filter(([, re]) => re.test(prompt)).map(([k]) => k);
/** The single Deal Proof question a prompt is about, if it is about one. */
export const questionInWords = (prompt: string): QuestionKey | null => QUESTION_WORDS.find(([, re]) => re.test(prompt))?.[0] ?? null;
/** A prompt that asks Selverity to record or change something, rather than tell. */
export const asksToChange = (prompt: string) =>
  /^\s*(please |can you |could you )?(log|record|add|update|change|set|submit|move|mark|save|send|delete|remove|create)\b/i.test(prompt);

/** People named in a prompt, by full name or first name. A first word only counts when it reads as a person ("Dana said"). */
export function matchPeople<T extends { name: string }>(prompt: string, people: T[]): T[] {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return people.filter((p) => {
    if (new RegExp(`\\b${esc(p.name)}\\b`, "i").test(prompt)) return true;
    const first = p.name.split(/\s+/)[0]!;
    if (first.length < 3 || COMMON.has(first.toLowerCase()) || first === p.name) return false;
    const at = prompt.search(new RegExp(`\\b${esc(first)}\\b`));
    return at > 0 || (at === 0 && new RegExp(`^${esc(first)}(['’]s\\b|\\s+(${VERBS})\\b)`, "i").test(prompt));
  });
}

// ---------- Input: which form a prompt asks for, and what to fill in ----------

/** What a form opens with. Every value is a suggestion the person sees and can change before saving. */
export interface AskFill { questionKey?: QuestionKey; summary?: string; /** More than one thing heard in the same conversation. */ points?: NotePoint[]; buyerName?: string; nextStep?: string; closeDate?: string; category?: "commit" | "best_case" | "pipeline" | "omit"; worst?: number; commit?: number; best?: number; note?: string }

export const QUESTION_START = /^\s*(who|what|when|where|why|how|which|is|are|was|were|does|do|did|has|have|can|could|should|will|show|tell|give|list|summari[sz]e)\b/i;
const LOG_START = /^\s*(please\s+)?(log|record|note|jot down|write down|remember|add)\s*(this|a note)?\s*(that|:)?\s*/i;

/** The form a prompt asks for, read from its words alone. */
export function formInWords(prompt: string): AskFormKey | null {
  const p = prompt.trim();
  const isQuestion = QUESTION_START.test(p) || (p.endsWith("?") && !(startsAsCall(p) && endsInOrder(p)));
  if (/\bbuyer confirm\b|\bconfirm(ation)? link\b|^\s*(please\s+)?(ask|get|have)\b.{0,80}\bto confirm\b/i.test(p) && !isQuestion) return "confirm";
  if (/^\s*(please\s+)?(submit|enter|send in)\b.*\b(forecast|call|commit|numbers?)\b/i.test(p) || /^\s*my (commit|call|forecast) (is|should be)\b.*\d/i.test(p)) return "forecast_call";
  if (isQuestion) return null;
  if (/^\s*(please\s+)?(change|set|update|move|push|pull|put|mark|make|add)\b/i.test(p) && /\b(next step|clos(e|es|ing)|close date|best case|commit|pipeline|omit)\b/i.test(p)) return "update";
  if (/^\s*(please\s+)?(move|push|pull)\b/i.test(p) && dateInWords(p, "2000-01-01")) return "update";
  if (/^\s*(please\s+)?(log|record|note|jot down|write down|remember|add (that|a note))\b/i.test(p) || new RegExp(`\\b(${VERBS}|told (me|us))\\b`, "i").test(p) || startsAsCall(p)) return "log";
  return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/** The date a prompt names, as YYYY-MM-DD: "January 15", "1/15", "Monday" (the next one), "tomorrow", "end of the month". */
export function dateInWords(prompt: string, today: string): string | null {
  const t = new Date(`${today}T00:00:00Z`);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const on = (m: number, d: number, y?: number) => {
    const year = y === undefined ? t.getUTCFullYear() : y < 100 ? 2000 + y : y;
    const make = (yy: number) => { const x = new Date(Date.UTC(yy, m, d)); return x.getUTCMonth() === m && x.getUTCDate() === d ? x : null; };
    const x = make(year);
    // A day already past means next year, unless a year was given.
    return x && y === undefined && iso(x) < today ? (make(year + 1) ? iso(make(year + 1)!) : null) : x ? iso(x) : null;
  };
  const full = prompt.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (full) return on(Number(full[2]) - 1, Number(full[3]), Number(full[1]));
  const word = prompt.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i);
  if (word) return on(MONTHS.indexOf(word[1]!.toLowerCase()), Number(word[2]), word[3] ? Number(word[3]) : undefined);
  const slash = prompt.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (slash) return on(Number(slash[1]) - 1, Number(slash[2]), slash[3] ? Number(slash[3]) : undefined);
  const plus = (n: number) => iso(new Date(t.getTime() + n * 86_400_000));
  if (/\btomorrow\b/i.test(prompt)) return plus(1);
  if (/\bend of (the |this )?month\b/i.test(prompt)) return iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)));
  const day = prompt.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i);
  if (day) return plus((DAYS.indexOf(day[1]!.toLowerCase()) - t.getUTCDay() + 7) % 7 || 7);
  return null;
}

/** What the words of a prompt fill in, without Claude. */
export function fillFromWords(form: AskFormKey, prompt: string, today: string, people: string[]): AskFill {
  if (form === "log") {
    const q = questionInWords(prompt);
    const said = prompt.trim().replace(LOG_START, "").trim();
    const points = notePoints(said);
    // A signing date is the deal's close date. Any other date in a note isn't.
    const signing = points.find((x) => /\b(sign(s|ing)?|clos(e|es|ing))\b.*\b(by|on|before|in)\b/i.test(x.summary) && dateInWords(x.summary, today));
    return { ...(q ? { questionKey: q } : {}), summary: said.charAt(0).toUpperCase() + said.slice(1), ...(points.length > 1 ? { points } : points[0] && (startsAsCall(said) || endsInOrder(said)) ? { summary: points[0].summary, ...(points[0].questionKey ? { questionKey: points[0].questionKey } : {}) } : {}),
      ...(people.length === 1 ? { buyerName: people[0]! } : {}), ...(signing ? { closeDate: dateInWords(signing.summary, today)! } : {}) };
  }
  if (form === "confirm") return people.length === 1 ? { buyerName: people[0]! } : {};
  if (form === "update") {
    const next = prompt.match(/\bnext step\b.*?\s*(?:\bto\b|\bis\b|:)\s+(.+)$/i)?.[1]?.trim();
    const cat = /\bbest case\b/i.test(prompt) ? "best_case" as const : /\bpipeline\b/i.test(prompt) ? "pipeline" as const : /\bcommit\b/i.test(prompt) ? "commit" as const : /\bomit\b/i.test(prompt) ? "omit" as const : undefined;
    // A date inside a next step belongs to the step, not to the close date.
    const date = next ? null : dateInWords(prompt, today);
    return { ...(next ? { nextStep: next.charAt(0).toUpperCase() + next.slice(1) } : {}), ...(date ? { closeDate: date } : {}), ...(cat && !next ? { category: cat } : {}) };
  }
  const named = (re: RegExp) => { const m = prompt.match(re); const n = m ? numbersIn(m[1]!)[0] : undefined; return n; };
  const amount = "\\D{0,12}?(\\$?\\d[\\d,.]*\\s*(?:k|m|thousand|million)?)\\b";
  const worst = named(new RegExp(`\\bworst(?: case)?${amount}`, "i")), best = named(new RegExp(`\\bbest(?: case)?${amount}`, "i"));
  const commit = named(new RegExp(`\\bcommit${amount}`, "i")) ?? (worst === undefined && best === undefined ? named(/(\$?\d[\d,.]*\s*(?:k|m|thousand|million)?)\b/i) : undefined);
  return { ...(worst !== undefined ? { worst } : {}), ...(commit !== undefined ? { commit } : {}), ...(best !== undefined ? { best } : {}) };
}

/**
 * Claude's suggestions for a form, kept only where they hold up: known keys, real dates, and numbers the person
 * actually typed. Whatever doesn't hold up falls back to what the words themselves say.
 */
export function checkFill(form: AskFormKey, raw: Record<string, unknown>, prompt: string, today: string, people: string[]): AskFill {
  const words = fillFromWords(form, prompt, today, people);
  const typed = numbersIn(prompt);
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.trim().length <= max && numbersIn(v).every((n) => typed.includes(n)) ? v.trim() : undefined);
  const amount = (v: unknown) => { const n = typeof v === "number" ? v : typeof v === "string" ? numbersIn(v)[0] : undefined; return n !== undefined && typed.includes(n) ? n : undefined; };
  const only = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as AskFill;
  if (form === "log") {
    const given = (Array.isArray(raw.points) ? raw.points : []).slice(0, 8).map((x: { questionKey?: unknown; summary?: unknown }): NotePoint | null => {
      const summary = text(x?.summary, 2000), q = QUESTION_KEYS.includes(x?.questionKey as QuestionKey) ? x.questionKey as QuestionKey : summary ? topicOf(summary) : undefined;
      return summary && !isOrder(summary) ? { ...(q ? { questionKey: q } : {}), summary } : null;
    }).filter((x): x is NotePoint => !!x);
    return only({ points: given.length > 1 ? given : words.points, buyerName: people.find((p) => p.toLowerCase() === String(raw.buyerName ?? "").toLowerCase()) ?? words.buyerName, closeDate: words.closeDate, questionKey: QUESTION_KEYS.includes(raw.questionKey as QuestionKey) ? raw.questionKey as QuestionKey : words.questionKey, summary: typeof raw.summary === "string" && isOrder(raw.summary) ? words.summary : text(raw.summary, 2000) ?? words.summary });
  }
  if (form === "confirm") return only({ buyerName: people.find((p) => p.toLowerCase() === String(raw.buyerName ?? "").toLowerCase()) ?? words.buyerName });
  if (form === "update") {
    const d = typeof raw.closeDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.closeDate) && !Number.isNaN(Date.parse(raw.closeDate)) && raw.closeDate >= today ? raw.closeDate : undefined;
    return only({ nextStep: text(raw.nextStep, 500) ?? words.nextStep, closeDate: words.closeDate ?? d,
      category: ["commit", "best_case", "pipeline", "omit"].includes(raw.category as string) ? raw.category as AskFill["category"] : words.category });
  }
  return only({ worst: amount(raw.worst) ?? words.worst, commit: amount(raw.commit) ?? words.commit, best: amount(raw.best) ?? words.best, note: text(raw.note, 2000) });
}

// ---------- Checking an answer before anyone sees it ----------

export type AskLineKind = "buyer" | "to_confirm" | "gap" | "note";
export interface AskLine { text: string; kind: AskLineKind; cites: string[] }
export interface AskSource { status: "verified" | "claimed" | "contradicted"; speaker: string | null; quote: string | null; summary: string; repEntry: boolean }

const flat = (s: string) => s.toLowerCase().replace(/[“”"‘’']/g, "").replace(/\s+/g, " ").trim();
/** Every number in a text as a plain value: "$180K" and "180,000" are both 180000. */
export function numbersIn(text: string): number[] {
  return [...text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k|m|b|thousand|million|billion)?(?![a-z])/gi)].map((m) => {
    const unit = (m[2] ?? "").toLowerCase()[0];
    return Number(m[1]!.replace(/,/g, "")) * (unit === "k" || unit === "t" ? 1e3 : unit === "m" ? 1e6 : unit === "b" ? 1e9 : 1);
  });
}
const VERBS = "said|says|told|confirmed|confirms|agreed|agrees|wants?|promised|committed|approved|mentioned|expects?";
const REPORTS = new RegExp(`\\b(${VERBS})\\b`, "i");
/** "No one has confirmed…", "Dana hasn't said…" or "Ask Dana…": these don't claim a buyer said anything. */
const NOT_A_REPORT = new RegExp(`^\\s*ask\\b|\\b(no one|nobody|no buyer|none|never|not|hasn['’]?t|haven['’]?t|isn['’]?t)\\b[^.]{0,40}\\b(${VERBS})\\b`, "i");

/**
 * Keeps only the sentences the evidence supports. A sentence is dropped when it cites something it wasn't given, says
 * what a buyer said without citing it, quotes words that aren't in what it cites, or uses a number that isn't in the
 * facts. A sentence that leans only on what the rep typed is marked "to confirm", whatever Claude called it.
 */
export function checkAskLines(lines: AskLine[], sources: Map<string, AskSource>, facts: string, prompt = "") {
  const known = numbersIn(facts), asked = numbersIn(prompt);
  const people = [...new Set([...sources.values()].flatMap((s) => (s.speaker ? [s.speaker, s.speaker.split(" ")[0]!] : [])))].filter((n) => n.length > 2);
  const inFacts = (n: number, list: number[]) => list.some((k) => (n >= 1000 ? Math.abs(k - n) <= n * 0.005 : k === n));
  const kept: AskLine[] = [];
  const dropped: { line: AskLine; why: string }[] = [];
  for (const line of lines) {
    const drop = (why: string) => { dropped.push({ line, why }); };
    const cited = line.cites.map((c) => sources.get(c));
    if (cited.some((c) => !c)) { drop("cites evidence it wasn't given"); continue; }
    const src = cited as AskSource[];
    const namesBuyer = people.some((p) => new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(line.text)) || /\b(the buyer|the customer|they)\b/i.test(line.text);
    if (!src.length && (line.kind === "buyer" || line.kind === "to_confirm")) { drop("says what is known without citing it"); continue; }
    if (!src.length && namesBuyer && REPORTS.test(line.text) && !NOT_A_REPORT.test(line.text)) { drop("says what a buyer said without citing it"); continue; }
    const quotes = [...line.text.matchAll(/[“"]([^”"]{3,})[”"]/g)].map((m) => flat(m[1]!).replace(/[.,!?…]+$/, ""));
    const haystack = flat(src.length ? src.map((s) => `${s.quote ?? ""} ${s.summary}`).join(" ") : facts);
    if (quotes.some((q) => !haystack.includes(q))) { drop("quotes words that aren't in its source"); continue; }
    if (numbersIn(line.text).some((n) => !inFacts(n, known) && !((line.kind === "gap" || line.kind === "note") && inFacts(n, asked)))) { drop("uses a number that isn't in the facts"); continue; }
    const onlyRep = src.length > 0 && src.every((s) => s.repEntry || s.status === "claimed");
    kept.push({ ...line, kind: onlyRep ? "to_confirm" : line.kind === "to_confirm" && src.length ? "buyer" : line.kind });
  }
  return { kept, dropped };
}

export const questionLabel = (k: string) => QUESTIONS.find((q) => q.key === k)?.label ?? k;
