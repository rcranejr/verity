/**
 * Momentum: the numbers behind Today v2 and Team pace.
 * What each move is worth in evidence-backed dollars, the truth streak, next quarter's pipeline runway,
 * and the leader tip. All rules, no AI, so every number can be explained.
 */
import { QUESTION_KEYS, QUESTIONS, type QuestionKey } from "./dealTruth.js";

const label = (k: QuestionKey) => QUESTIONS.find((q) => q.key === k)!.label;

/**
 * Evidence-backed dollars a buyer answer adds. The evidence forecast weights a deal by its truth score,
 * which is the average of eight questions, so verifying one question moves (1 - its current value) / 8 of the deal.
 */
export function evidenceGain(amount: number, currentValue: number): number {
  const v = Math.max(-1, Math.min(1, currentValue));
  return Math.round((amount * Math.max(0, 1 - Math.max(0, v))) / QUESTION_KEYS.length);
}

export interface TakeDeal {
  id: string;
  name: string;
  amount: number;
  evidenceCategory: string;
  questions: { key: QuestionKey; status: "verified" | "claimed" | "missing" | "at_risk"; value: number }[];
}

/**
 * "What would it take?": the buyer answers a deal still needs to count as Commit in the evidence forecast
 * (the close plan, "How do they buy?", verified by the buyer), then the other open questions by what they add.
 */
export function whatWouldItTake(d: TakeDeal) {
  const open = d.questions.filter((q) => q.status !== "verified");
  const needs = open
    .map((q) => ({ key: q.key, label: label(q.key), status: q.status, worth: evidenceGain(d.amount, q.value), forCommit: q.key === "process" }))
    .sort((a, b) => Number(b.forCommit) - Number(a.forCommit) || b.worth - a.worth);
  return {
    dealId: d.id, name: d.name, amount: d.amount, isCommit: d.evidenceCategory === "commit",
    commitNeeds: needs.filter((n) => n.forCommit), alsoOpen: needs.filter((n) => !n.forCommit).slice(0, 3),
  };
}

/** YYYY-MM-DD for a moment in a time zone. */
export function dayKey(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
const addDays = (key: string, n: number) => {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const weekday = (key: string) => new Date(`${key}T12:00:00Z`).getUTCDay(); // 0 Sunday .. 6 Saturday

/**
 * Truth streak: working days in a row on which a buyer confirmed something in their own words.
 * Weekends never break it, and today doesn't break it until the day is over.
 */
export function truthStreak(verifiedDays: string[], today: string) {
  const hit = new Set(verifiedDays);
  let days = 0;
  let k = today;
  if (!hit.has(k)) k = addDays(k, -1);
  for (let guard = 0; guard < 400; guard++) {
    const wd = weekday(k);
    if (wd === 0 || wd === 6) { k = addDays(k, -1); continue; }
    if (!hit.has(k)) break;
    days++;
    k = addDays(k, -1);
  }
  const offset = (weekday(today) + 6) % 7; // days since Monday
  const monday = addDays(today, -offset);
  const week = ["M", "T", "W", "T", "F"].map((d, i) => {
    const key = addDays(monday, i);
    return { day: d, date: key, hit: hit.has(key), future: key > today };
  });
  return { days, today: hit.has(today), week };
}

export interface RunwayInput {
  nextQuota: number;
  winRate: number | null;         // won / closed over the last four quarters, by value
  avgDeal: number | null;         // average won deal
  meetingToDeal: number;          // share of first meetings that become a deal
  backed: number;                 // next quarter's pipeline with buyer evidence (stated pain or a booked next step)
  unverified: number;             // next quarter's pipeline with no buyer evidence: shown, not counted
  weeksLeft: number;              // whole weeks until next quarter starts
  meetingsThisWeek: number;       // first meetings booked or held this week
  weeklyMeetings: number[];       // first meetings in each of the last full weeks, oldest first
  touches7d: number;              // all calls, emails, meetings and tasks in the last 7 days
  landed7d: number;               // of those, the ones that became a conversation (calls and meetings)
}

/**
 * Next quarter's runway, worked backward from quota:
 * needed = quota / win rate; to build = needed - evidence-backed pipeline; weekly goal = deals a week / meeting-to-deal rate.
 */
export function pipelineRunway(i: RunwayInput) {
  const winRate = Math.max(0.1, Math.min(0.6, i.winRate ?? 0.3));
  const avgDeal = i.avgDeal && i.avgDeal > 0 ? i.avgDeal : 50_000;
  const rate = Math.max(0.05, Math.min(1, i.meetingToDeal));
  const weeks = Math.max(1, i.weeksLeft);
  const targetCoverage = Math.round((1 / winRate) * 10) / 10;
  const needed = Math.round(i.nextQuota * targetCoverage);
  const toBuild = Math.max(0, needed - i.backed);
  const dealsPerWeek = toBuild / avgDeal / weeks;
  const weeklyGoal = toBuild > 0 ? Math.max(1, Math.ceil(dealsPerWeek / rate)) : 0;
  const last4 = i.weeklyMeetings.slice(-4);
  const pace = last4.length ? Math.round(last4.reduce((a, b) => a + b, 0) / last4.length) : i.meetingsThisWeek;
  let weeksOnPace = 0;
  for (let k = i.weeklyMeetings.length - 1; k >= 0 && weeklyGoal > 0; k--) {
    if (i.weeklyMeetings[k]! >= weeklyGoal) weeksOnPace++;
    else break;
  }
  const perMeeting = weeks * rate * avgDeal; // what one extra first meeting a week adds by the time the quarter starts
  const landedRate = i.touches7d ? Math.round((i.landed7d / i.touches7d) * 100) : null;
  return {
    nextQuota: i.nextQuota, winRate, avgDeal: Math.round(avgDeal), meetingToDeal: rate, weeksLeft: weeks,
    targetCoverage, needed, backed: Math.round(i.backed), unverified: Math.round(i.unverified), toBuild: Math.round(toBuild),
    dealsPerWeek: Math.round(dealsPerWeek * 10) / 10, weeklyGoal, meetingsThisWeek: i.meetingsThisWeek, pace, weeksOnPace,
    coverageNow: i.nextQuota ? Math.round((i.backed / i.nextQuota) * 10) / 10 : null,
    atPace: projectRunway({ backed: i.backed, needed, nextQuota: i.nextQuota, perMeeting }, pace), perMeeting: Math.round(perMeeting),
    touches7d: i.touches7d, landed7d: i.landed7d, landedRate,
  };
}
export type Runway = ReturnType<typeof pipelineRunway>;

export interface Projection { meetingsPerWeek: number; pipeline: number; coverage: number | null; short: number; extraMeetings: number }

/** Where meetings-per-week lands next quarter. The UI slider calls this with the same runway. */
export function projectRunway(r: { backed: number; needed: number; nextQuota: number; perMeeting: number }, meetingsPerWeek: number): Projection {
  const at = r.backed + meetingsPerWeek * r.perMeeting;
  const short = Math.max(0, r.needed - at);
  return {
    meetingsPerWeek, pipeline: Math.round(at), coverage: r.nextQuota ? Math.round((at / r.nextQuota) * 10) / 10 : null,
    short: Math.round(short), extraMeetings: short > 0 && r.perMeeting > 0 ? Math.ceil(short / r.perMeeting) : 0,
  };
}

export type PaceStatus = "building" | "behind_week" | "busy_not_landing" | "living_off_quarter";

/** The one-line read a manager sees for each rep on Team pace. */
export function paceStatus(r: Runway): { status: PaceStatus; label: string } {
  const projectedOk = r.atPace.coverage !== null && r.atPace.coverage >= r.targetCoverage * 0.9;
  if (r.touches7d >= 30 && (r.landedRate ?? 100) < 15) return { status: "busy_not_landing", label: "Busy, not landing" };
  if (r.weeklyGoal > 0 && r.meetingsThisWeek * 2 < r.weeklyGoal && r.coverageNow !== null && r.coverageNow < r.targetCoverage * 0.5)
    return { status: "living_off_quarter", label: "Living off this quarter" };
  if (projectedOk) return { status: "building", label: "Building next quarter" };
  return { status: "behind_week", label: "Behind this week" };
}

export interface TipFacts {
  deals: {
    name: string; amount: number; repCategory: string | null;
    buyerVoices: number;            // distinct buyer speakers on record
    unmetExecutive: string | null;  // e.g. "Kevin Wu, CIO, joined Oct 2026", never contacted
    quietDays: number;              // days since the last call, email or meeting
  }[];
}

/** One leader tip a day, tied to a real deal. The first rule that fires on the biggest forecast deal wins. */
export function leaderTip(f: TipFacts): { tip: string; because: string } {
  const forecast = f.deals.filter((d) => d.repCategory === "commit" || d.repCategory === "best_case").sort((a, b) => b.amount - a.amount);
  for (const d of forecast) {
    if (d.unmetExecutive) return {
      tip: `New executives buy in their first six months. ${d.unmetExecutive.split(",")[0]} hasn't met you yet. Get introduced before ${d.name} reaches a decision.`,
      because: `${d.name} has a new executive nobody has contacted.`,
    };
    if (d.buyerVoices <= 1) return {
      tip: `Single-threaded deals die. ${d.name} has one buyer voice on record. Ask who else will be in the room when it's signed.`,
      because: `${d.name} has one engaged contact.`,
    };
    if (d.quietDays >= 10) return {
      tip: `Silence is a signal. ${d.name} has gone ${d.quietDays} days without a conversation. Call with one specific question, not a check-in.`,
      because: `${d.name} has been quiet for ${d.quietDays} days.`,
    };
  }
  return { tip: "Before you hang up, ask for the next step and a date. A meeting without one is a meeting that didn't happen.", because: "Your forecast deals all have recent buyer contact." };
}
