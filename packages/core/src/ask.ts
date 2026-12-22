import { QUESTIONS, type QuestionKey } from "./dealTruth.js";

/**
 * Ask: the prompt-only front end. A prompt opens tested panels of the app and gets a short, cited answer.
 * This file holds the parts that never depend on Claude: which panels exist, how a prompt is matched to a
 * record when Claude isn't connected, and the check every sentence must pass before anyone sees it.
 */
export type AskPanelKey = "evidence" | "journey" | "account" | "meeting" | "forecast" | "team_forecast" | "today" | "deals";
export type AskSubject = "deal" | "account" | "meeting" | null;
export interface AskPanelDef { key: AskPanelKey; label: string; subject: AskSubject; about: string; roles?: string[]; feature?: string }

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
];

export const askPanelsFor = (role: string, features: string[]) =>
  ASK_PANELS.filter((p) => (!p.roles || p.roles.includes(role)) && (!p.feature || features.includes(p.feature)));

// ---------- Matching a prompt without Claude ----------

const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/['’]s\b/g, "").split(/[^a-z0-9]+/).filter(Boolean);
/** Words too common to identify a record on their own. */
const COMMON = new Set(["the", "a", "an", "and", "of", "for", "new", "past", "deal", "deals", "account", "year", "win", "loss", "call", "intro", "group", "company", "inc", "llc", "ltd", "corp", "co",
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
  const said = words(prompt);
  const set = new Set(said);
  const line = ` ${said.join(" ")} `;
  let best = 0;
  let found: T[] = [];
  for (const it of items) {
    const w = words(it.name);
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
  ["process", /\b(legal|procurement|paperwork|paper process|contracting|how do they buy|buying process)\b/i],
  ["competition", /\b(compet\w+|up against|other vendors?|alternatives?)\b/i],
  ["criteria", /\b(criteria|judge|compare us|evaluat\w+)\b/i],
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
