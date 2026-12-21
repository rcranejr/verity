import type { Db, RequestContext } from "@verity/db";
import type { AiGateway } from "./gateway.js";
import { extractEvidenceV1, keepOnlyRealBuyerQuotes, type ExtractEvidenceInput } from "./prompts/extractEvidence.js";

/**
 * Reads a transcript for one deal, extracts evidence with Claude, keeps only quotes that really
 * appear in buyer lines, and stores each item with full provenance.
 */
export async function extractAndStoreEvidence(
  gateway: AiGateway, db: Db, ctx: RequestContext, dealId: string, input: ExtractEvidenceInput,
  sourceType: "call" | "meeting" | "email" = "call", occurredAt: Date = new Date(),
): Promise<number> {
  const { output, aiCallId } = await gateway.run(db, ctx, extractEvidenceV1, input, [{ dealId, ref: input.sourceRef }]);
  const kept = keepOnlyRealBuyerQuotes(input, output);
  for (const e of kept.evidence) {
    await db.query(
      `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by, ai_call_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'ai',$11)`,
      [ctx.tenantId, dealId, e.questionKey, e.status, sourceType, `${input.sourceRef}@${e.at}`, e.speaker, e.quote, e.summary, occurredAt, aiCallId],
    );
  }
  return kept.evidence.length;
}
