/**
 * The 4Vs (Value, Vision, Velocity, Volume), Selverity's signature framework.
 * Value and Vision come from the account plan; Velocity from CRM stage history; Volume (per rep) from pipeline and activity.
 * Every score is 0-100 with plain-English reasons, and only buyer-confirmed inputs count fully.
 */

export type Role = "champion" | "economic_buyer" | "influencer" | "blocker" | "unknown";
export type SourceKind = "call" | "meeting" | "email" | "document" | "guess";
export type Coverage = "full" | "partial" | "none" | "unknown";

export interface PlanInput {
  annualRevenue: number | null;
  relationshipHistory: string | null;
  priorityText: string | null;
  prioritySource: SourceKind | null;
  currentState: string | null;
  futureState: string | null;
  futureStateSource: SourceKind | null;
  ttvDays: number | null;
  ttvMilestone: string | null;
  ttvBuyerConfirmed: boolean;
  ttvBenchmarkDays?: number | null;
  stakeholders: { name: string; confirmedRole: Role | null; visionConfirmed: boolean; contacted: boolean }[];
  valueItems: { kind: "annual" | "ongoing"; amount: number; buyerConfirmed: boolean }[];
  capabilities: { coverage: Coverage }[];
  steps: { committed: boolean }[];
}

export interface VScore {
  score: number;
  parts: Record<string, number>;
  reasons: string[];
}

const UNCONFIRMED_WEIGHT = 0.25;
const r = Math.round;
const money = (n: number) => "$" + Math.round(n).toLocaleString("en-US");

function confirmedShare(items: { amount: number; buyerConfirmed: boolean }[]): number {
  const total = items.reduce((s, i) => s + i.amount, 0);
  if (total <= 0) return 0;
  return items.reduce((s, i) => s + i.amount * (i.buyerConfirmed ? 1 : UNCONFIRMED_WEIGHT), 0) / total;
}

/** Value = value engineering (50) + time to value (25) + ongoing value (25). */
export function computeValue(p: PlanInput): VScore & { annualValue: number; confirmedAnnualValue: number } {
  const annual = p.valueItems.filter((i) => i.kind === "annual");
  const ongoing = p.valueItems.filter((i) => i.kind === "ongoing");
  const annualValue = annual.reduce((s, i) => s + i.amount, 0);
  const confirmedAnnualValue = annual.filter((i) => i.buyerConfirmed).reduce((s, i) => s + i.amount, 0);
  const reasons: string[] = [];

  const model = annual.length ? 50 * confirmedShare(annual) : 0;
  if (!annual.length) reasons.push("No value model yet");
  else if (confirmedAnnualValue < annualValue) reasons.push(`${money(annualValue - confirmedAnnualValue)} of the value model isn't confirmed by the buyer`);
  else reasons.push(`${money(annualValue)} a year, confirmed by the buyer`);

  let ttv = 0;
  if (p.ttvDays && p.ttvMilestone) {
    ttv = 25 * (p.ttvBuyerConfirmed ? 1 : 0.5);
    if (p.ttvBenchmarkDays && p.ttvDays > p.ttvBenchmarkDays * 1.5) {
      ttv *= 0.7;
      reasons.push(`Time to value (${p.ttvDays} days) is well above similar deals (${p.ttvBenchmarkDays})`);
    }
    if (!p.ttvBuyerConfirmed) reasons.push("Time to value not confirmed by the buyer");
  } else reasons.push("No time-to-value milestone");

  const ong = ongoing.length ? 25 * confirmedShare(ongoing) : 0;
  if (!ongoing.length) reasons.push("No ongoing value identified");

  return { score: r(model + ttv + ong), parts: { model: r(model), timeToValue: r(ttv), ongoing: r(ong) }, reasons, annualValue, confirmedAnnualValue };
}

const COVERAGE: Record<Coverage, number | null> = { full: 1, partial: 0.5, none: 0, unknown: null };
const DECISION_ROLES: Role[] = ["champion", "economic_buyer", "influencer"];

/** Vision = future state in their words (30) + gap understood (20) + capability coverage (30) + buying-team alignment (20). */
export function computeVision(p: PlanInput): VScore & { coveragePct: number | null; aligned: number; alignTotal: number } {
  const reasons: string[] = [];
  const future = p.futureState?.trim() ? (p.futureStateSource && p.futureStateSource !== "guess" ? 30 : 7.5) : 0;
  if (!future) reasons.push("Future state not captured");
  else if (future < 30) reasons.push("Future state is our guess, not the buyer's words");

  const gap = (p.currentState?.trim() ? 10 : 0) + (p.futureState?.trim() ? 10 : 0);
  if (gap < 20) reasons.push("Gap between today and the future state isn't clear");

  const known = p.capabilities.map((c) => COVERAGE[c.coverage]).filter((v): v is number => v !== null);
  const coveragePct = known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
  const coverage = coveragePct === null ? 0 : 30 * coveragePct;
  if (coveragePct === null) reasons.push("Required capabilities not mapped");
  else if (coveragePct < 1) reasons.push(`We fully meet ${r(coveragePct * 100)}% of their required capabilities`);

  const team = p.stakeholders.filter((s) => s.confirmedRole && DECISION_ROLES.includes(s.confirmedRole));
  const aligned = team.filter((s) => s.visionConfirmed).length;
  const alignment = team.length ? 20 * (aligned / team.length) : 0;
  if (team.length) reasons.push(`Vision confirmed by ${aligned} of ${team.length} on the buying team`);
  else reasons.push("Buying team not confirmed yet");

  return { score: r(future + gap + coverage + alignment), parts: { futureState: r(future), gap, coverage: r(coverage), alignment: r(alignment) }, reasons, coveragePct, aligned, alignTotal: team.length };
}

/**
 * Velocity: days in the current stage against the median for won deals in that stage.
 * At or under the benchmark scores 100; slower decays proportionally. No benchmark yet means no score.
 */
export function computeVelocity(
  stage: string, enteredAt: Date | null, benchmarks: Map<string, { medianDays: number; sample: number }>,
  now = new Date(), minSample = 3,
): { score: number | null; daysInStage: number | null; benchmarkDays: number | null; reason: string } {
  if (!enteredAt) return { score: null, daysInStage: null, benchmarkDays: null, reason: "No stage history yet" };
  const daysInStage = Math.max(0, r((now.getTime() - enteredAt.getTime()) / 86_400_000));
  const b = benchmarks.get(stage);
  if (!b || b.sample < minSample) return { score: null, daysInStage, benchmarkDays: null, reason: `${daysInStage} day${daysInStage === 1 ? "" : "s"} in this stage; not enough won deals to benchmark yet` };
  const bench = r(b.medianDays);
  const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
  // Too early to call it on pace: a deal a day into a stage hasn't shown anything yet.
  if (daysInStage < b.medianDays / 2) return { score: null, daysInStage, benchmarkDays: bench, reason: `${days(daysInStage)} in this stage; too early to judge pace (won deals take ${bench})` };
  const score = daysInStage <= b.medianDays ? 100 : r((b.medianDays / daysInStage) * 100);
  const reason = daysInStage <= bench ? `${days(daysInStage)} in this stage, on pace (won deals take ${bench})` : `${days(daysInStage)} in this stage; won deals average ${bench}`;
  return { score, daysInStage, benchmarkDays: bench, reason };
}

/** What must be fixed before a plan can be marked ready. Nothing unsourced or contradictory gets through. */
export function planReadiness(p: PlanInput, maxValueShareOfRevenue = 0.02): { gaps: string[]; pct: number } {
  const checks: [boolean, string][] = [];
  checks.push([!!p.relationshipHistory?.trim(), "Snapshot: add your relationship history."]);
  const unconfirmed = p.stakeholders.filter((s) => !s.confirmedRole).length;
  checks.push([p.stakeholders.length > 0 && unconfirmed === 0, p.stakeholders.length ? `Buying team: confirm ${unconfirmed} role${unconfirmed === 1 ? "" : "s"}.` : "Buying team: add the people involved."]);
  const conflicts = p.stakeholders.filter((s) => (s.confirmedRole === "champion" || s.confirmedRole === "economic_buyer") && !s.contacted);
  checks.push([conflicts.length === 0, `Buying team: ${conflicts.map((s) => s.name).join(", ")} marked as champion or economic buyer with no recorded contact.`]);
  checks.push([!!p.priorityText?.trim() && !!p.prioritySource, "Priorities: add their #1 priority and where they said it."]);
  checks.push([!!p.futureState?.trim() && !!p.currentState?.trim(), "Vision: describe the current state and the future state."]);
  checks.push([p.capabilities.length > 0, "Vision: list their required capabilities."]);
  const annual = p.valueItems.filter((i) => i.kind === "annual").reduce((s, i) => s + i.amount, 0);
  checks.push([annual > 0, "Value: build the value model."]);
  if (annual > 0 && p.annualRevenue) {
    checks.push([annual <= p.annualRevenue * maxValueShareOfRevenue,
      `Value: ${money(annual)} a year is over ${r(maxValueShareOfRevenue * 100)}% of their revenue. Check it, or attach the buyer's source.`]);
  }
  checks.push([!!p.ttvDays && !!p.ttvMilestone, "Value: set the time-to-value milestone."]);
  const committed = p.steps.filter((s) => s.committed).length;
  checks.push([committed >= 3, `Plan of attack: commit to at least 3 steps (${committed} so far).`]);
  const gaps = checks.filter(([ok]) => !ok).map(([, msg]) => msg);
  return { gaps, pct: r(((checks.length - gaps.length) / checks.length) * 100) };
}
