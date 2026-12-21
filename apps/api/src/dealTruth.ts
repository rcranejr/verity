import { boundedTruthWeights, computeTruthScore, type EvidenceItem, type QuestionKey, type ScoreWeights } from "@verity/core";
import type { Db } from "@verity/db";
import { loadOntology } from "./ontology.js";

export async function loadWeights(db: Db): Promise<ScoreWeights> {
  const row = (await db.query<{ score_weights: ScoreWeights }>("SELECT score_weights FROM tenant_settings")).rows[0];
  const { truthWeights } = await loadOntology(db);
  return boundedTruthWeights(row?.score_weights, truthWeights.bounds, truthWeights.defaults);
}

/** Proof scores for many deals at once. Only deals the user may see are returned (row-level security). */
export async function truthForDeals(db: Db, dealIds: string[], weights: ScoreWeights, now = new Date()) {
  const { rows } = await db.query<{ deal_id: string; question_key: QuestionKey; status: EvidenceItem["status"]; occurred_at: Date }>(
    "SELECT deal_id, question_key, status, occurred_at FROM evidence WHERE deal_id = ANY($1::uuid[])", [dealIds],
  );
  const byDeal = new Map<string, EvidenceItem[]>();
  for (const r of rows) {
    const list = byDeal.get(r.deal_id) ?? [];
    list.push({ questionKey: r.question_key, status: r.status, occurredAt: r.occurred_at });
    byDeal.set(r.deal_id, list);
  }
  return new Map(dealIds.map((id) => [id, computeTruthScore(byDeal.get(id) ?? [], weights, now)]));
}
