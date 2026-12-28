import { agreesToAll } from "./callNote.js";

/**
 * Read back on a call: the rep says what they heard, and the buyer agrees. Both lines have to be in the call record,
 * one after the other. Rules, no AI: the rep's line has to carry the point, and the buyer's answer has to be a plain yes.
 */
export interface SpokenLine { atLabel: string; speaker: string; side: "buyer" | "seller"; text: string }
export interface ReadBack<T> { claim: T; at: string; speaker: string; words: string; readBy: string }

const SMALL = new Set("a an and are as at be been but by can did do does for from get got had has have he her his i if in is it its just me my no not of on or our out she so some that the their them then there they this to up us was we were what when which who will with would you your yours re ve ll s t".split(" "));
const ONES: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12", fifteen: "15", twenty: "20", thirty: "30", forty: "40", fifty: "50", sixty: "60", ninety: "90" };
const stem = (w: string) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w);
/** The words that carry a point. "$1.2M" and "1.2 million" read the same. */
function points(s: string): string[] {
  return s.toLowerCase().replace(/(\d),(?=\d{3})/g, "$1").replace(/(\d+(?:\.\d+)?)\s*(m|mm|million)\b/g, (_, n) => String(Math.round(Number(n) * 1e6))).replace(/(\d+(?:\.\d+)?)\s*(k|thousand)\b/g, (_, n) => String(Math.round(Number(n) * 1e3)))
    .replace(/n['’]t\b/g, " never").replace(/['’]/g, " ").split(/[^a-z0-9.]+/).map((w) => w.replace(/^\.+|\.+$/g, "")).filter((w) => w && !SMALL.has(w)).map((w) => ONES[w] ?? w).map((w) => (/\d/.test(w) ? w : stem(w)));
}
const DENIES = /\b(never|not|no longer|isn['’]?t|won['’]?t|can['’]?t|don['’]?t|doesn['’]?t|without)\b/i;

/** Whether a spoken line carries a claim: every number in it, most of its other words, and the same yes or no. */
export function restates(claim: string, line: string): boolean {
  const want = [...new Set(points(claim))], said = new Set(points(line));
  if (want.length < 2 || DENIES.test(claim) !== DENIES.test(line)) return false;
  if (!want.filter((w) => /\d/.test(w)).every((n) => said.has(n))) return false;
  return want.filter((w) => said.has(w)).length / want.length >= 0.6;
}

/** Which open claims the buyer agreed to when the rep read them back. The buyer must be the next to speak. */
export function readBacks<T extends { statement: string }>(lines: SpokenLine[], claims: T[]): ReadBack<T>[] {
  const out: ReadBack<T>[] = [];
  for (const claim of claims) {
    const i = lines.findIndex((l, n) => l.side === "seller" && lines[n + 1]?.side === "buyer" && restates(claim.statement, l.text) && agreesToAll(lines[n + 1]!.text));
    if (i >= 0) out.push({ claim, at: lines[i + 1]!.atLabel, speaker: lines[i + 1]!.speaker, words: lines[i + 1]!.text, readBy: lines[i]!.speaker });
  }
  // Two claims read back in one breath and answered with one yes is a yes to both only when it's to all of what was said,
  // which is what a plain yes means here.
  return out;
}

const lower = (s: string) => (/^(I|[A-Z]{2,}|[A-Z][a-z]+ [A-Z])\b/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
/** What to say on the call so the answer counts. */
export const readBackLine = (statement: string) => `Let me make sure I have this right: ${lower(statement.trim().replace(/[.\s]+$/, ""))}. Is that right?`;
