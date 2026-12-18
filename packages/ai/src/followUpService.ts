import type { Db, RequestContext } from "@verity/db";
import type { AiGateway } from "./gateway.js";
import { draftFollowUpV1, keepOnlyValidUpdates, type DraftFollowUpInput } from "./prompts/draftFollowUp.js";

/**
 * After a meeting: Claude drafts the recap email and proposes CRM updates. The draft and every
 * proposal wait for the rep. Nothing is sent and nothing changes in the CRM until the rep approves.
 */
export async function draftFollowUpAndUpdates(
  gateway: AiGateway, db: Db, ctx: RequestContext, dealId: string, callId: string, input: DraftFollowUpInput,
): Promise<{ followUpId: string; proposals: number }> {
  const sourceRef = `call:${callId}`;
  const { output, aiCallId } = await gateway.run(db, ctx, draftFollowUpV1, input, [{ dealId, ref: sourceRef }]);
  const kept = keepOnlyValidUpdates(input, output);
  const followUpId = (await db.query<{ id: string }>(
    `INSERT INTO follow_ups (tenant_id, deal_id, call_id, meeting_title, subject, body, next_steps, ai_call_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [ctx.tenantId, dealId, callId, input.meetingTitle, kept.recap.subject, kept.recap.body, JSON.stringify(kept.recap.nextSteps), aiCallId],
  )).rows[0]!.id;
  const current: Record<string, string | null> = {
    close_date: input.current.closeDate, stage: input.current.stage, amount: String(input.current.amount), next_step: input.current.nextStep,
  };
  for (const u of kept.crmUpdates) {
    await db.query(
      `INSERT INTO crm_update_proposals (tenant_id, deal_id, field, current_value, proposed_value, reason, source_ref, quote, speaker, ai_call_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [ctx.tenantId, dealId, u.field, current[u.field], u.value, u.reason, `${sourceRef}@${u.at}`, u.quote, u.speaker, aiCallId],
    );
  }
  return { followUpId, proposals: kept.crmUpdates.length };
}
