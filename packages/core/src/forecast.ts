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
 * CRM view, by stage. worst = closed won + deals in worst-case stages (e.g. Negotiation and later);
 * commit = worst + the stage-probability-weighted value of every other open deal; best = closed won + all open pipeline.
 * Built this way, worst <= commit <= best always holds.
 */
export function crmForecast(deals: ForecastDeal[], stages: StageConfig[]): ForecastNumbers {
  const byKey = new Map(stages.map((s) => [s.key, s]));
  let closed = 0, late = 0, weighted = 0, open = 0;
  for (const d of deals) {
    if (d.isClosed) { if (d.isWon) closed += d.amount; continue; }
    const st = byKey.get(d.stage);
    open += d.amount;
    if (st?.worstCase) late += d.amount;
    else weighted += d.amount * (st?.probability ?? 0);
  }
  return { worst: round(closed + late), commit: round(closed + late + weighted), best: round(closed + open) };
}

/**
 * Evidence view, by proof score. worst = closed won + deals with a buyer-confirmed close plan;
 * commit = worst + the truth-score-weighted value of every other open deal;
 * best = worst + deals scoring at least `bestFloor` in full + the weighted value of the rest.
 * Built this way, worst <= commit <= best always holds.
 */
export function evidenceForecast(deals: ForecastDeal[], bestFloor = 50): ForecastNumbers {
  let closed = 0, verified = 0, weighted = 0, strong = 0;
  for (const d of deals) {
    if (d.isClosed) { if (d.isWon) closed += d.amount; continue; }
    if (d.closePlanVerified) { verified += d.amount; continue; }
    const w = d.amount * (d.truthScore / 100);
    weighted += w;
    strong += d.truthScore >= bestFloor ? d.amount : w;
  }
  const worst = closed + verified;
  return { worst: round(worst), commit: round(worst + weighted), best: round(worst + strong) };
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

/** How the evidence sees a deal: a buyer-confirmed close plan is commit, a proof score of 50+ is best case. */
export function evidenceCategory(d: ForecastDeal, bestFloor = 50): ForecastCategory {
  if (d.isClosed) return d.isWon ? "closed" : "omit";
  if (d.closePlanVerified) return "commit";
  return d.truthScore >= bestFloor ? "best_case" : "pipeline";
}

export interface CallAccuracy {
  quarters: number;
  bias: number | null;      // average (call - actual) / actual; positive = optimistic
  meanAbs: number | null;   // average size of the miss, either direction
  label: string;
}

/**
 * How well someone's final call matched what closed, over past quarters.
 * Consistently high calls read as "optimistic", consistently low as "under-calls".
 */
export function callAccuracy(history: { call: number; actual: number }[], tolerance = 0.1): CallAccuracy {
  const valid = history.filter((h) => h.actual > 0);
  if (!valid.length) return { quarters: 0, bias: null, meanAbs: null, label: "No history yet" };
  const misses = valid.map((h) => (h.call - h.actual) / h.actual);
  const bias = misses.reduce((a, b) => a + b, 0) / misses.length;
  const meanAbs = misses.reduce((a, b) => a + Math.abs(b), 0) / misses.length;
  const pct = (n: number) => Math.round(Math.abs(n) * 100);
  const q = `${valid.length} quarter${valid.length === 1 ? "" : "s"}`;
  const label = bias > tolerance ? `+${pct(bias)}% optimistic` : bias < -tolerance ? `${pct(bias)}% under-calls` : `±${pct(meanAbs)}%`;
  return { quarters: valid.length, bias: Math.round(bias * 1000) / 1000, meanAbs: Math.round(meanAbs * 1000) / 1000, label: `${label} · ${q}` };
}
