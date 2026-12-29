import { QUESTION_KEYS, type QuestionKey } from "./dealTruth.js";
import { dateInWords, numbersIn } from "./ask.js";

import { BUYER_PATH, type BuyerPerson, type BuyerStepKey } from "./buyerPath.js";
import { isOrder, notePoints, topicOf } from "./callNote.js";

/**
 * Before and after a call. Before: what to leave knowing, and what each person there needs. After: one note, sorted into
 * what they said, dates, next steps and new people. These rules run when Claude isn't connected, and check it when it is.
 */

// ------------------------------------------------------------------------------------------------ before

const LEAVE_KNOWING: Record<QuestionKey, string> = {
  why_change: "Leave knowing why they\u2019d change.",
  criteria: "Leave knowing what matters most to them.",
  decider: "Leave knowing who signs off.",
  champion: "Leave knowing who else there wants this.",
  worth: "Leave with what this is worth to them.",
  process: "Leave knowing how they get to a signature.",
  why_now: "Leave knowing the date that matters to them.",
  competition: "Leave knowing what else they\u2019re looking at.",
};
/** The one thing to come away with, from the gap that comes first. */
export const callGoal = (key: QuestionKey | null, won = false): string => won ? "Leave knowing if it paid off." : key ? LEAVE_KNOWING[key] : "Leave with the signing date agreed.";

const LEAVES_WITH: Record<BuyerStepKey, string> = {
  worth_fixing: "What the problem costs them, said out loud",
  matters: "The one thing they care about, and nothing else",
  works_here: "Proof it works with their own setup",
  agree: "One page they can pass to the others",
  money: "A number they worked out with you",
  start: "The steps and dates to a signature",
  paid_off: "What they got, next to what they wanted",
};
export interface Seat { name: string; title: string | null; thinking: string; /** They went back on something. */ changed: boolean; leavesWith: string; matters: BuyerPerson["matters"] }
/** What each person is probably thinking, and what they need to leave with. Someone who has settled their part is on the deal's question. */
export function seatsFor(people: BuyerPerson[], current: BuyerStepKey | null): Seat[] {
  return people.map((p) => {
    const step = BUYER_PATH.find((s) => s.key === (p.next?.step ?? current)) ?? BUYER_PATH[0]!;
    return { name: p.name, title: p.title, thinking: step.question, changed: p.next?.why === "changed", leavesWith: LEAVES_WITH[step.key], matters: p.matters };
  });
}

// ------------------------------------------------------------------------------------------------ after

export interface SortedPoint { questionKey: QuestionKey | null; summary: string; /** Who said it, when the note says. */ who: string | null }
export interface SortedPromise { text: string; /** Null is us. */ buyer: string | null; due: string | null }
export interface SortedPerson { name: string; title: string | null }
export interface SortedNote { points: SortedPoint[]; closeDate: string | null; promises: SortedPromise[]; people: SortedPerson[] }
export interface SortContext { today: string; /** People already known on the buyer's side. */ people: string[]; /** Names that aren't the buyer's people: ours, and the company's. */ notPeople: string[] }

const DAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|today|(?:the )?end of (?:the |this )?(?:week|month)|(?:next|this) (?:week|month)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.? \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?";
const WHEN = new RegExp(`,?\\s*\\b(?:(?:by|on|before|for)\\s+)?(?:next\\s+|this\\s+)?(?:${DAY})\\s*$`, "i");
const OURS = /^(?:(?:and|so|then|also|but)\s+)*(?:I|we)(?:(?:\s+(?:said|promised|agreed|told (?:him|her|them|[A-Z][\w'’-]+)))(?:\s+that)?\s+(?:I|we))?(?:\s*['’](?:ll|d|m going to|re going to)|\s+(?:will|would|need to|have to|(?:am|are) going to|(?:promised|agreed|said I would|offered) to))\s+(.+)$/i;
const DOES = "send|share|get|give|introduce|intro|book|set|schedule|call|check|talk|speak|invite|forward|loop|bring|review|come back|find|ask|email|put together|look into";
const THEIRS = new RegExp(`^(?:(?:and|so|then|also|but)\\s+)*([A-Z][\\w-]+(?:\\s+[A-Z][\\w-]+)?|she|he|they)(?:\\s+also)?(?:\\s+(?:said|promised|agreed)(?:\\s+that)?(?:\\s+(?:she|he|they))?)?(?:\\s*['’](?:ll|d)|\\s+(?:will|would|(?:is|are) going to|to))\\s+((?:${DOES})\\b.*)$`);
const SIGNS = /\b(?:sign(?:s|ed|ing|ature)?|clos(?:e|es|ing)|real date|contract)\b/i;
const TOLD = /^(?:(?:and|so|then|also|but)\s+)*([A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+)?)\s+(?:also\s+)?(?:said|says|told|confirmed|confirms|agreed|agrees|mentioned|thinks|expects|wants|asked)\b/;
const WITH = /\b(?:with|to|from)\s+([A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+)?)\b/;
const TITLE = "(?:C[A-Z]O|CISO|[SE]?VP|Vice President|Head|Director|Chief|Manager|President|Controller|Counsel|Procurement|Legal|IT|Finance|Operations)(?:\\s+(?:of|for|and|[A-Z][\\w&-]*))*";
const NAME = new RegExp(`\\b([A-Z][a-z'’-]+\\s+[A-Z][a-zA-Z'’-]+)\\b(?:\\s*(?:,|\\(|is)\\s*(?:(?:their|the|our)\\s+)?(?:new\\s+)?(${TITLE}))?`, "g");
const NOT_NAMES = /\b(?:The|This|That|They|Their|She|He|We|I|It|If|And|But|So|Then|When|After|Before|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|Call|Ask|Send|Legal|Finance|Procurement|New|Vice|Chief|Head|Director|Said|Will|Our|Your|My|Spoke|Met|Talked)\b/;

/** "Spoke with Dana Ortiz, VP Operations, too" says who, and nothing they could confirm. */
const justWho = (s: string) => /^(?:I\s+|we\s+)?(?:just\s+)?(?:spoke|talked|met|got off|finished|called|chatted|had a (?:good |great |quick )?(?:call|chat|meeting))(?:\s+(?:the\s+)?(?:phone|call))?(?:\s+(?:with|to|and|too|also|as well|again|today|briefly))*$/i
  .test(s.replace(NAME, " ").replace(/\b[A-Z][a-z'’-]+\b(?!^)/g, (w, at: number) => (at ? " " : w)).replace(/[,.&]/g, " ").replace(/\s+/g, " ").trim());
/** Steps between a yes and a signature. */
const PATH = /\b(?:security|review(?:s|ed)?|has to see|have to see|needs? to see|board|committee|sign-?off)\b/i;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** A due date in someone's words. "Next week" and "end of the week" mean that Friday. */
function dueInWords(s: string, today: string): string | null {
  const friday = addDays(today, (5 - new Date(`${today}T00:00:00Z`).getUTCDay() + 7) % 7);
  if (/\bnext week\b/i.test(s)) return addDays(friday, 7);
  if (/\b(?:this|end of (?:the |this )?) ?week\b/i.test(s)) return friday;
  if (/\btoday\b/i.test(s)) return today;
  return dateInWords(s, today);
}
/** The full name of someone already known, from however the note names them. */
function knownAs(name: string, people: string[]): string | null {
  const n = name.toLowerCase(), hits = people.filter((p) => p.toLowerCase() === n || (!n.includes(" ") && p.toLowerCase().split(" ")[0] === n));
  return hits.length === 1 ? hits[0]! : null;
}
const known = (name: string, list: string[]) => list.some((p) => p.toLowerCase() === name.toLowerCase());

/** One note about a call, sorted by its own words. */
export function sortNote(note: string, x: SortContext): SortedNote {
  const lines = note.split(/(?<=[.!?])\s+(?=\S)|[;\n]+/).map((s) => s.trim()).filter((s) => s && !isOrder(s));
  const points: SortedPoint[] = [], promises: SortedPromise[] = [];
  const opened = WITH.exec(lines[0] ?? "")?.[1], mentioned = x.people.filter((p) => new RegExp(`\\b${p.split(" ")[0]!.replace(/[^\w'’-]/g, "")}\\b`).test(note));
  let who: string | null = (opened && knownAs(opened, x.people)) || (mentioned.length === 1 ? mentioned[0]! : null), closeDate: string | null = null;
  lines.forEach((line, i) => {
    const s = line.replace(/[.!\s]+$/, ""), due = dueInWords(s, x.today), told = TOLD.exec(s)?.[1];
    if (told) who = knownAs(told, x.people) ?? (told.includes(" ") ? told : who);
    const ours = OURS.exec(s)?.[1], theirs = ours ? null : THEIRS.exec(s);
    if (ours || theirs) {
      const said = (ours ?? theirs![2]!).replace(WHEN, "").trim();
      // "Send them" says nothing by itself, so it keeps the sentence it points back to.
      const text = /^\S+\s+(?:it|them|that|those|this)$/i.test(said) && i > 0 ? `${said}: ${lines[i - 1]!.replace(/[.!\s]+$/, "")}` : said;
      const name = theirs && (/^(?:she|he|they)$/i.test(theirs[1]!) ? who : knownAs(theirs[1]!, x.people) ?? theirs[1]!);
      if (text.length >= 3 && (ours || name)) { promises.push({ text: cap(text).slice(0, 300), buyer: name || null, due }); return; }
    }
    if (justWho(s)) return;
    if (due && SIGNS.test(s) && due >= x.today) closeDate = due;
    for (const p of notePoints(line)) if (!justWho(p.summary)) points.push({ questionKey: p.questionKey ?? (SIGNS.test(p.summary) || PATH.test(p.summary) ? "process" : null), summary: cap(p.summary.replace(/^so\s+(?=\S)/i, "")), who });
  });
  const people: SortedPerson[] = [];
  for (const m of note.matchAll(NAME)) {
    const name = m[1]!;
    if (NOT_NAMES.test(name) || known(name, x.people) || known(name, people.map((p) => p.name)) || x.notPeople.some((n) => n.toLowerCase().includes(name.toLowerCase()) || name.toLowerCase().includes(n.toLowerCase()))) continue;
    people.push({ name, title: m[2]?.trim() ?? null });
  }
  return { points: points.slice(0, 8), closeDate, promises: promises.slice(0, 6), people: people.slice(0, 5) };
}

const DATED = new RegExp(`\\b(?:${DAY}|next|week|month|quarter|\\d{4}-\\d{2}-\\d{2})\\b`, "i");
/** Claude's sort of a note, kept only where the note backs it: names that are in it, numbers that are in it, real dates. */
export function checkSort(raw: SortedNote, note: string, x: SortContext): SortedNote {
  const words = sortNote(note, x), typed = numbersIn(note), low = note.toLowerCase();
  const text = (v: string, max: number) => { const s = v.trim(); return s.length >= 3 && s.length <= max && !isOrder(s) && numbersIn(s).every((n) => typed.includes(n)) ? s : null; };
  const date = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && d >= x.today && DATED.test(note) ? d : null);
  const inNote = (name: string | null) => (name && low.includes(name.toLowerCase().split(" ")[0]!) ? knownAs(name, x.people) ?? name : null);
  const points = raw.points.flatMap((p): SortedPoint[] => { const s = text(p.summary, 500); return s ? [{ questionKey: p.questionKey && QUESTION_KEYS.includes(p.questionKey) ? p.questionKey : topicOf(s) ?? null, summary: cap(s), who: inNote(p.who) }] : []; });
  const promises = raw.promises.flatMap((p): SortedPromise[] => { const s = text(p.text, 300); return s && (!p.buyer || inNote(p.buyer)) ? [{ text: cap(s), buyer: inNote(p.buyer), due: date(p.due) }] : []; });
  const people = raw.people.filter((p) => low.includes(p.name.toLowerCase()) && !knownAs(p.name, x.people) && !x.notPeople.some((n) => n.toLowerCase() === p.name.toLowerCase()))
    .map((p) => ({ name: p.name, title: p.title && low.includes(p.title.toLowerCase()) ? p.title : null }));
  if (!points.length && !promises.length) return words;
  return { points: points.slice(0, 8), promises: promises.slice(0, 6), people: people.slice(0, 5), closeDate: words.closeDate ?? date(raw.closeDate) };
}
