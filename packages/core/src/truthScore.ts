import { METHODOLOGIES, QUESTION_KEYS, type QuestionKey } from "./dealTruth.js";

export type EvidenceStatus = "verified" | "claimed" | "contradicted";

export interface EvidenceItem {
  questionKey: QuestionKey;
  status: EvidenceStatus;
  occurredAt: Date;
}

/** Tenant-configurable weights (Playbook Studio). */
export interface ScoreWeights {
  verified: number;      // full credit, e.g. 1
  claimed: number;       // rep says so, no buyer proof, e.g. 0.25
  contradicted: number;  // the record says otherwise, e.g. -0.5
  halfLifeDays: number;  // evidence loses half its weight after this many days...
  recencyFloor: number;  // ...but never below this share of its weight
}

export const DEFAULT_WEIGHTS: ScoreWeights = {
  verified: 1, claimed: 0.25, contradicted: -0.5, halfLifeDays: 45, recencyFloor: 0.5,
};

export type QuestionStatus = "verified" | "claimed" | "missing" | "at_risk";

export interface QuestionResult {
  key: QuestionKey;
  status: QuestionStatus;
  value: number; // -1..1 contribution before scaling
}

export interface TruthScore {
  score: number; // 0..100
  questions: QuestionResult[];
  byMethodology: Record<string, number>; // 0..100 per methodology
}

function recency(w: ScoreWeights, occurredAt: Date, now: Date): number {
  const days = Math.max(0, (now.getTime() - occurredAt.getTime()) / 86_400_000);
  return Math.max(w.recencyFloor, Math.pow(0.5, days / w.halfLifeDays));
}

/**
 * One question's value: the strongest supporting evidence (recency-weighted), minus the strongest contradiction.
 * A buyer contradiction marks the question "at risk" until a buyer verifies it again: a rep's own claim
 * can never clear what a buyer said.
 */
function scoreQuestion(key: QuestionKey, items: EvidenceItem[], w: ScoreWeights, now: Date): QuestionResult {
  const mine = items.filter((e) => e.questionKey === key);
  if (mine.length === 0) return { key, status: "missing", value: 0 };

  let bestSupport = 0;
  let bestSupportStatus: "verified" | "claimed" | null = null;
  let latestVerifiedAt = 0;
  let worstContra = 0;
  let latestContraAt = 0;
  for (const e of mine) {
    const r = recency(w, e.occurredAt, now);
    if (e.status === "contradicted") {
      worstContra = Math.min(worstContra, w.contradicted * r);
      latestContraAt = Math.max(latestContraAt, e.occurredAt.getTime());
    } else {
      const v = w[e.status] * r;
      if (v > bestSupport) {
        bestSupport = v;
        bestSupportStatus = e.status;
      }
      if (e.status === "verified") latestVerifiedAt = Math.max(latestVerifiedAt, e.occurredAt.getTime());
    }
  }
  const value = Math.max(-1, Math.min(1, bestSupport + worstContra));
  let status: QuestionStatus;
  if (latestContraAt && latestContraAt >= latestVerifiedAt) status = "at_risk";
  else status = bestSupportStatus ?? "missing";
  return { key, status, value };
}

const toScore = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 100);

export function computeTruthScore(
  evidence: EvidenceItem[],
  weights: ScoreWeights = DEFAULT_WEIGHTS,
  now: Date = new Date(),
): TruthScore {
  const questions = QUESTION_KEYS.map((k) => scoreQuestion(k, evidence, weights, now));
  const byKey = new Map(questions.map((q) => [q.key, q.value]));
  const avg = (keys: QuestionKey[]) => keys.reduce((s, k) => s + (byKey.get(k) ?? 0), 0) / keys.length;

  const byMethodology: Record<string, number> = {};
  for (const [name, elements] of Object.entries(METHODOLOGIES)) {
    const vals = Object.values(elements).map(avg);
    byMethodology[name] = toScore(vals.reduce((a, b) => a + b, 0) / vals.length);
  }
  return { score: toScore(avg(QUESTION_KEYS)), questions, byMethodology };
}
