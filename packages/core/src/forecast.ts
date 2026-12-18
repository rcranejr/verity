export interface StageConfig {
  key: string;
  label: string;
  probability: number;
  worstCase: boolean; // counts toward CRM worst case
}

export interface ForecastDeal {
  id: string;
  amount: number;
  stage: string;
  isClosed: boolean;
  isWon: boolean;
  truthScore: number;            // 0..100
  closePlanVerified: boolean;    // buyer has confirmed the close plan
}

export interface ForecastNumbers {
  worst: number;
  commit: number;
  best: number;
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * CRM view, by stage. worst = closed won + deals in worst-case stages;
 * commit = closed won + stage-probability-weighted open pipeline; best = closed won + all open pipeline.
 */
export function crmForecast(deals: ForecastDeal[], stages: StageConfig[]): ForecastNumbers {
  const byKey = new Map(stages.map((s) => [s.key, s]));
  let closed = 0, worst = 0, commit = 0, best = 0;
  for (const d of deals) {
    if (d.isClosed) { if (d.isWon) closed += d.amount; continue; }
    const st = byKey.get(d.stage);
    if (st?.worstCase) worst += d.amount;
    commit += d.amount * (st?.probability ?? 0);
    best += d.amount;
  }
  return { worst: round(closed + worst), commit: round(closed + commit), best: round(closed + best) };
}

/**
 * Evidence view, by truth score. worst = closed won + deals with a buyer-verified close plan;
 * commit = closed won + truth-score-weighted pipeline; best = closed won + deals scoring at least `bestFloor`.
 */
export function evidenceForecast(deals: ForecastDeal[], bestFloor = 50): ForecastNumbers {
  let closed = 0, worst = 0, commit = 0, best = 0;
  for (const d of deals) {
    if (d.isClosed) { if (d.isWon) closed += d.amount; continue; }
    if (d.closePlanVerified) worst += d.amount;
    commit += d.amount * (d.truthScore / 100);
    if (d.truthScore >= bestFloor) best += d.amount;
  }
  return { worst: round(closed + worst), commit: round(closed + commit), best: round(closed + best) };
}

export interface SubmissionCheck {
  ok: boolean;
  problems: string[];
}

/** The rules a forecast must pass before it can be submitted. */
export function checkSubmission(
  mine: ForecastNumbers,
  evidence: ForecastNumbers,
  note: string | undefined,
  noteThreshold: number,
): SubmissionCheck {
  const problems: string[] = [];
  if (!(mine.worst <= mine.commit && mine.commit <= mine.best)) {
    problems.push("Worst case must be at or below commit, and commit at or below best case.");
  }
  if (mine.commit - evidence.commit > noteThreshold && !note?.trim()) {
    problems.push(`Commit is more than ${noteThreshold} above the evidence. Explain why before submitting.`);
  }
  return { ok: problems.length === 0, problems };
}

export type ForecastCategory = "closed" | "commit" | "best_case" | "pipeline" | "omit";

/** How the CRM sees a deal: closed, worst-case stages count as commit, 50%+ stages as best case. */
export function crmCategory(d: ForecastDeal, stages: StageConfig[]): ForecastCategory {
  if (d.isClosed) return d.isWon ? "closed" : "omit";
  const st = stages.find((s) => s.key === d.stage);
  if (st?.worstCase) return "commit";
  return (st?.probability ?? 0) >= 0.5 ? "best_case" : "pipeline";
}

/** How the evidence sees a deal: a buyer-verified close plan is commit, a truth score of 50+ is best case. */
export function evidenceCategory(d: ForecastDeal, bestFloor = 50): ForecastCategory {
  if (d.isClosed) return d.isWon ? "closed" : "omit";
  if (d.closePlanVerified) return "commit";
  return d.truthScore >= bestFloor ? "best_case" : "pipeline";
}
