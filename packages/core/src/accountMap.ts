import { signingStep, type SharedStep } from "./company.js";
import type { BuyerStepKey, PathStep } from "./buyerPath.js";
import { BUYER_PATH } from "./buyerPath.js";
import type { QuestionKey } from "./dealTruth.js";
import { agreedPoint } from "./agreement.js";
import type { SpaceStatus } from "./whiteSpace.js";

/**
 * The account, the plan and the deal each answer one question: where is the money, how do we grow it, and will this
 * close and when. These are the sums and dates behind the three screens.
 */
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const plus = (d: string, n: number) => iso(new Date(Date.parse(`${d}T12:00:00Z`) + n * DAY));
const short = (n: number) => (n >= 999_500 ? `$${+(n / 1e6).toFixed(2)}M` : n >= 1000 ? `$${Math.round(n / 1000)}K` : `$${Math.round(n)}`);

// ---------- The account ----------

export interface Square { unit: string; product: string; status: SpaceStatus; amount: number }
/** Where the open money is, in one sentence. */
export function mapHeadline(name: string, squares: Square[]): string {
  const open = squares.filter((s) => s.status === "open"), total = open.reduce((a, s) => a + s.amount, 0);
  if (!squares.length) return `Nobody has mapped ${name} yet`;
  if (!open.length) return squares.some((s) => s.status === "unknown") ? "Nothing is open yet. Some teams are still a question" : `Nothing is left open at ${name}`;
  if (!total) return `${open.length} ${open.length === 1 ? "place" : "places"} to grow, no sizes yet`;
  const teams = new Map<string, number>();
  for (const s of open) teams.set(s.unit, (teams.get(s.unit) ?? 0) + s.amount);
  const [top, most] = [...teams].sort((a, b) => b[1] - a[1])[0]!;
  return teams.size === 1 ? `All ${short(total)} still open is with ${top}` : most >= total * 0.4 ? `${short(most)} of what\u2019s still open is with ${top}` : `${short(total)} is still open, across ${teams.size} teams`;
}

// ---------- The plan ----------

export type AmountFrom = "you" | "deal" | "square" | "typical";
/** How big a play is, and who says so. A deal's own amount is real, so it wins over a guess, but not over the rep's. */
export function playAmount(i: { own: number | null; deal: number | null; square: number | null; typical: number | null }): { amount: number | null; from: AmountFrom | null } {
  if (i.deal !== null) return { amount: i.deal, from: "deal" };
  if (i.own !== null) return { amount: i.own, from: "you" };
  if (i.square) return { amount: i.square, from: "square" };
  return i.typical ? { amount: i.typical, from: "typical" } : { amount: null, from: null };
}

/** When a play should land. The deal's date, else the rep's, else one pencilled in four months after it was written down, each a little after the last. */
export function playDate(i: { close: string | null; target: string | null; createdAt: Date; nth: number; now: Date }): { date: string; pencilled: boolean } {
  if (i.close) return { date: i.close, pencilled: false };
  if (i.target) return { date: i.target, pencilled: false };
  const guess = plus(iso(i.createdAt), 120 + i.nth * 45), soonest = plus(iso(i.now), 45);
  return { date: guess < soonest ? soonest : guess, pencilled: true };
}

export interface GoalPlay { id: string; title: string; amount: number | null }
export interface Goal { now: number; total: number; target: number; /** The rep set the target, rather than it being the sum. */ set: boolean; short: number; unsized: number; steps: { id: string | null; title: string; add: number; total: number }[] }
/** From what they pay now to the goal, one play at a time. Past five plays the rest go in one step. */
export function planGoal(now: number, plays: GoalPlay[], target: number | null): Goal {
  const sized = plays.filter((p) => p.amount), head = sized.length > 5 ? sized.slice(0, 4) : sized, rest = sized.slice(head.length);
  const steps: Goal["steps"] = [];
  let total = now;
  for (const p of head) steps.push({ id: p.id, title: p.title, add: p.amount!, total: (total += p.amount!) });
  if (rest.length) { const add = rest.reduce((a, p) => a + p.amount!, 0); steps.push({ id: null, title: `${rest.length} more plays`, add, total: (total += add) }); }
  return { now, total, target: target ?? total, set: target !== null, short: target === null ? 0 : Math.max(0, target - total), unsized: plays.length - sized.length, steps };
}

export interface PlanQuarter { start: string; end: string; label: string }
/** Four quarters to lay the plays on. The one ending within a month is already gone, so it starts with the next. */
export function planQuarters(now: Date): PlanQuarter[] {
  const from = new Date(now.getTime() + 30 * DAY), y = from.getUTCFullYear(), q = Math.floor(from.getUTCMonth() / 3);
  const month = (d: Date) => d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  return [0, 1, 2, 3].map((i) => {
    const start = new Date(Date.UTC(y, (q + i) * 3, 1)), end = new Date(Date.UTC(y, (q + i + 1) * 3, 0));
    return { start: iso(start), end: iso(end), label: `${month(start)} to ${month(end)}` };
  });
}
/** Which of the four quarters a date falls in. Earlier dates sit in the first; null means later than all four. */
export const quarterFor = (date: string, qs: PlanQuarter[]): number | null => { const i = qs.findIndex((q) => date <= q.end); return i < 0 ? null : i; };

// ---------- The deal ----------

export type RoadState = "done" | "today" | "agreed" | "ours" | "open" | "late";
export interface RoadStop { date: string | null; text: string; note: string; state: RoadState; signing?: boolean }
export interface RoadInput {
  today: string; closeDate: string | null; closed?: "won" | "lost" | null; steps: SharedStep[];
  /** What either side said they'd do, with a date. */
  promises: { text: string; due: string; keptOn: string | null; who: string; buyer: boolean }[];
  talks: { text: string; date: string }[];
}
/**
 * The dated road to a signature. Only a date the buyer agreed counts as agreed. Shows the last two things done, today,
 * and what's between here and signing.
 */
export function dealRoad(i: RoadInput): RoadStop[] {
  const sign = signingStep(i.steps);
  const done: RoadStop[] = [
    ...i.talks.filter((t) => t.date <= i.today).map((t) => ({ date: t.date, text: t.text, note: "You talked", state: "done" as const })),
    ...i.steps.filter((s) => s.status === "done" && s.due_date).map((s) => ({ date: s.due_date!, text: s.text, note: s.buyer_agreed ? "Done, on the date they agreed" : "Done", state: "done" as const })),
    ...i.promises.filter((p) => p.keptOn).map((p) => ({ date: p.keptOn!, text: p.text, note: `${p.who} did it`, state: "done" as const })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  if (i.closed) return [...done.slice(-4), { date: i.closeDate, text: i.closed === "won" ? "Signed" : "They chose not to go ahead", note: "", state: "done", signing: true }];
  const ahead: RoadStop[] = [
    ...i.steps.filter((s) => s.status !== "done" && s.due_date && s !== sign).map((s): RoadStop => ({ date: s.due_date, text: s.text, ...(s.due_date! < i.today ? { state: "late", note: "This date has passed" } : s.buyer_agreed ? { state: "agreed", note: "They agreed this date" } : { state: "open", note: "They haven\u2019t agreed the date" }) })),
    ...i.promises.filter((p) => !p.keptOn).map((p): RoadStop => ({ date: p.due, text: p.text, ...(p.due < i.today ? { state: "late", note: `${p.who} said they would by now` } : { state: "ours", note: `${p.who} will do this` }) })),
  ].sort((a, b) => a.date!.localeCompare(b.date!));
  const date = sign?.due_date ?? i.closeDate;
  const end: RoadStop = { date, text: sign?.text ?? "Signed", signing: true,
    ...(!date ? { state: "open", note: "No date yet" } : date < i.today ? { state: "late", note: "This date has passed" } : sign?.buyer_agreed ? { state: "agreed", note: "They agreed this date" } : { state: "open", note: "Our date, not theirs" }) };
  const late = ahead.filter((s) => s.state === "late"), next = ahead.filter((s) => s.state !== "late");
  return [...done.slice(-2), ...late.slice(-1), { date: i.today, text: "Today", note: "", state: "today" }, ...next.slice(0, 3), end];
}

const TRUE_WHEN: Record<BuyerStepKey, string> = { worth_fixing: "It\u2019s worth fixing", matters: "It does what matters most", works_here: "It will work there", agree: "Everyone agrees", money: "It\u2019s worth the money", start: "They know how to start", paid_off: "It paid off" };
export interface MustBeTrue { key: BuyerStepKey; title: string; status: PathStep["status"]; text: string | null; quoted: boolean; who: string | null; at: string | null; /** What to ask to settle it. */ question: QuestionKey | null }
export interface TrueWord { question_key: string; status: string; source_type: string; speaker: string | null; quote: string | null; summary: string; occurred_at: string | Date }
/** What has to be true before they sign, each with the latest words on it. */
export function mustBeTrue(steps: PathStep[], words: TrueWord[], statuses: Partial<Record<string, string>>): MustBeTrue[] {
  return steps.filter((s) => s.key !== "paid_off" && !s.untracked).map((s) => {
    const proof = BUYER_PATH.find((b) => b.key === s.key)!.proof;
    // Where two answers settle it, show the one still missing.
    const key = proof.find((k) => statuses[k] !== "verified") ?? proof[0] ?? null;
    const mine = words.filter((w) => w.question_key === key).sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime());
    const w = mine.find((x) => x.status !== "claimed") ?? mine[0];
    return { key: s.key, title: TRUE_WHEN[s.key], status: s.status, text: w ? agreedPoint(w) : null, quoted: !!w?.quote && w.status !== "claimed", who: w?.speaker?.replace(/\s*\([^)]*\)\s*$/, "").trim() || null,
      at: w ? new Date(w.occurred_at).toISOString() : null, question: s.status === "verified" ? null : key };
  });
}
