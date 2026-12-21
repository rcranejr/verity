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
  // The last five working days ending today, so Monday still shows last week's run next to the count.
  const names = ["S", "M", "T", "W", "T", "F", "S"];
  const recent: string[] = [];
  for (let k2 = today; recent.length < 5; k2 = addDays(k2, -1)) {
    const wd = weekday(k2);
    if (wd !== 0 && wd !== 6) recent.unshift(k2);
  }
  const week = recent.map((key) => ({ day: names[weekday(key)], date: key, hit: hit.has(key), future: false }));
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

/** One team event: a buyer confirmation or a won deal. Peer deals come without name (reps can't read them). */
export interface TeamEvent {
  kind: "confirmed" | "won";
  userId: string;
  repName: string;
  dealId: string | null;
  dealName: string | null;
  accountName: string | null;
  amount: number;
  questionKey: string | null;
  at: Date;
}

const CONFIRMED: Record<string, string> = {
  why_change: "confirmed why they need to change", worth: "put a number on what it's worth", decider: "named who decides and pays",
  champion: "showed who is fighting for us", process: "laid out how they buy", criteria: "confirmed what they'll judge us on",
  competition: "named who else they're looking at", why_now: "confirmed why it has to happen now",
};

const k$ = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M` : `$${Math.round(n / 1000)}K`);

/** The line a team feed shows for one event. Names a deal only when the viewer may see it. */
export function teamEventText(e: TeamEvent, meId?: string): string {
  const you = e.userId === meId;
  const first = you ? "You" : e.repName.split(" ")[0];
  const deal = e.dealName ? (e.accountName && !e.dealName.includes(e.accountName) ? `${e.accountName} (${e.dealName})` : e.dealName) : `a ${k$(e.amount)} deal`;
  if (e.kind === "won") return `${first} won ${deal}${e.dealName ? `, ${k$(e.amount)}` : ""}`;
  return `${you ? "Your" : `${first}'s`} buyer ${CONFIRMED[e.questionKey ?? ""] ?? "confirmed something"} on ${deal}`;
}

/**
 * The team's week: a feed of who moved what, a board of confirmations and wins per person since Monday,
 * and a team truth streak (a working day counts when anyone on the team got a buyer confirmation).
 * The board is sorted by confirmations, not dollars, so the habit is what wins.
 */
export function teamMomentum(events: TeamEvent[], people: { id: string; name: string }[], meId: string, now: Date, timeZone: string) {
  const today = dayKey(now, timeZone);
  const monday = addDays(today, -((weekday(today) + 6) % 7));
  const thisWeek = events.filter((e) => dayKey(e.at, timeZone) >= monday);
  const board = people.map((p) => {
    const mine = thisWeek.filter((e) => e.userId === p.id);
    const won = mine.filter((e) => e.kind === "won");
    return { userId: p.id, name: p.name, me: p.id === meId,
      confirmed: mine.filter((e) => e.kind === "confirmed").length, won: won.length, wonAmount: won.reduce((a, e) => a + e.amount, 0) };
  }).sort((a, b) => b.confirmed - a.confirmed || b.wonAmount - a.wonAmount || a.name.localeCompare(b.name));
  const streak = truthStreak([...new Set(events.filter((e) => e.kind === "confirmed").map((e) => dayKey(e.at, timeZone)))], today);
  const feed = events.slice(0, 15).map((e) => ({ kind: e.kind, at: e.at.toISOString(), text: teamEventText(e, meId), dealId: e.dealId, mine: e.userId === meId }));
  const totals = { confirmed: board.reduce((a, b) => a + b.confirmed, 0), won: board.reduce((a, b) => a + b.won, 0), wonAmount: board.reduce((a, b) => a + b.wonAmount, 0),
    movers: board.filter((b) => b.confirmed > 0 || b.won > 0).length, people: board.length };
  return { feed, board, streak, totals };
}
