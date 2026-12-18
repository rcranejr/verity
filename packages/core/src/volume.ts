/**
 * Volume, the fourth V. Measured per rep (or rolled up per team) from three things:
 *   pipeline volume  (40): open pipeline against what's left to close, target 3x coverage
 *   deal volume      (25): number of open deals against the team median
 *   activity backing (35): share of open deals with recent buyer activity (calls, emails, meetings)
 * A big pipeline with nothing happening on it scores low: volume has to be real, not just entered.
 */
import type { ForecastNumbers } from "./forecast.js";

export interface VolumeInput {
  quota: number | null;
  closedWon: number;
  openDeals: { amount: number; recentActivities: number }[];
  teamMedianDealCount: number | null;
  coverageTarget?: number;     // default 3x
  minActivities?: number;      // activities in the window for a deal to count as backed; default 2
  windowDays?: number;         // only used in the wording; default 14
}

export interface VolumeScore {
  score: number;
  parts: { pipeline: number; deals: number; activity: number };
  reasons: string[];
  coverage: number | null;
  openPipeline: number;
  openDealCount: number;
  unbackedDeals: number;
}

const money = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
const r = Math.round;

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function computeVolume(v: VolumeInput): VolumeScore {
  const target = v.coverageTarget ?? 3;
  const minAct = v.minActivities ?? 2;
  const windowDays = v.windowDays ?? 14;
  const reasons: string[] = [];
  const openPipeline = v.openDeals.reduce((s, d) => s + d.amount, 0);
  const openDealCount = v.openDeals.length;

  let coverage: number | null = null;
  let pipeline = 0;
  if (v.quota === null || v.quota <= 0) {
    reasons.push("No quota set, so pipeline coverage can't be measured");
  } else {
    const remaining = Math.max(v.quota - v.closedWon, 0);
    if (remaining === 0) {
      pipeline = 40;
      reasons.push("Quota already closed this quarter");
    } else {
      coverage = openPipeline / remaining;
      pipeline = 40 * Math.min(coverage / target, 1);
      reasons.push(`Pipeline covers ${coverage.toFixed(1)}x of the ${money(remaining)} left to close (target ${target}x)`);
    }
  }

  let deals = 0;
  if (v.teamMedianDealCount && v.teamMedianDealCount > 0) {
    deals = 25 * Math.min(openDealCount / v.teamMedianDealCount, 1);
    reasons.push(`${openDealCount} open deal${openDealCount === 1 ? "" : "s"}; team median is ${Math.round(v.teamMedianDealCount * 10) / 10}`);
  } else if (openDealCount > 0) {
    deals = 25;
  } else {
    reasons.push("No open deals this quarter");
  }

  const backed = v.openDeals.filter((d) => d.recentActivities >= minAct).length;
  const unbackedDeals = openDealCount - backed;
  const activity = openDealCount ? 35 * (backed / openDealCount) : 0;
  if (openDealCount) {
    reasons.push(unbackedDeals === 0
      ? `Every open deal has ${minAct}+ activities in the last ${windowDays} days`
      : `${unbackedDeals} of ${openDealCount} open deals have fewer than ${minAct} activities in the last ${windowDays} days`);
  }

  return {
    score: r(pipeline + deals + activity),
    parts: { pipeline: r(pipeline), deals: r(deals), activity: r(activity) },
    reasons, coverage: coverage === null ? null : Math.round(coverage * 100) / 100, openPipeline, openDealCount, unbackedDeals,
  };
}

export interface TeamCallCheck { ok: boolean; problems: string[] }

/**
 * Rules for a manager's team call. Managers may call above their team, but must say why,
 * the same way a rep must explain a commit above the evidence.
 */
export function checkTeamCall(
  call: ForecastNumbers,
  perRep: Record<string, number> | undefined,
  teamCommitTotal: number,
  evidenceCommit: number,
  note: string | undefined,
  noteThreshold: number,
): TeamCallCheck {
  const problems: string[] = [];
  const hasNote = !!note?.trim();
  if (!(call.worst <= call.commit && call.commit <= call.best)) {
    problems.push("Worst case must be at or below commit, and commit at or below best case.");
  }
  if (perRep) {
    const sum = Object.values(perRep).reduce((s, n) => s + n, 0);
    if (Math.abs(sum - call.commit) > 1) problems.push(`Team commit (${money(call.commit)}) must equal the sum of your per-person calls (${money(sum)}).`);
  }
  if (call.commit > teamCommitTotal + 1 && !hasNote) {
    problems.push(`You're calling ${money(call.commit - teamCommitTotal)} above your team's own commits. Explain why before submitting.`);
  }
  if (call.commit - evidenceCommit > noteThreshold && !hasNote) {
    problems.push(`Commit is more than ${money(noteThreshold)} above the evidence. Explain why before submitting.`);
  }
  return { ok: problems.length === 0, problems };
}
