import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { assignSides, parseVtt, READ_BACK_PREFIX, readBacks } from "@verity/core";
import { audit, type Db, type RequestContext } from "@verity/db";
import { draftFollowUpAndUpdates, extractAndStoreEvidence, type AiGateway } from "@verity/ai";
import { openClaims } from "./confirm.js";
import type { InContext } from "../app.js";

const MAX_LINES_PER_EXTRACTION = 250;

export interface CallInput {
  source: "zoom" | "teams" | "meet" | "upload" | "recorder";
  title: string;
  occurredAt: string;
  vtt: string;
  sellerNames?: string[];
  externalRef?: string;   // the recording's id at its source, so it's never imported twice
}

/**
 * Store a transcript on a deal, have Claude read buyer evidence from it, and (for the deal owner's own calls)
 * draft the recap and CRM updates. Used by uploads, Zoom capture and the recorder webhook. Null when there's no speech.
 */
export async function importCall(db: Db, ctx: RequestContext, gateway: AiGateway | undefined, dealId: string, b: CallInput) {
  const deal = (await db.query<{ id: string; name: string; owner_id: string; close_date: Date | null; stage: string; amount: string; next_step: string | null }>(
    "SELECT id, name, owner_id, close_date, stage, amount, next_step FROM deals WHERE id = $1", [dealId])).rows[0];
  if (!deal) return null;

  const ourPeople = (await db.query<{ name: string }>("SELECT name FROM users WHERE active AND NOT is_system")).rows.map((r) => r.name);
  const lines = assignSides(parseVtt(b.vtt), [...ourPeople, ...(b.sellerNames ?? [])]);
  if (lines.length === 0) return null;

  const callId = (await db.query<{ id: string }>(
    "INSERT INTO calls (tenant_id, deal_id, source, title, occurred_at, uploaded_by, external_ref) VALUES ($1,$2,$3,$4,$5,app_user_id(),$6) RETURNING id",
    [ctx.tenantId, deal.id, b.source, b.title, b.occurredAt, b.externalRef ?? null],
  )).rows[0]!.id;
  for (const l of lines) {
    await db.query(
      "INSERT INTO transcript_lines (tenant_id, call_id, seq, at_seconds, at_label, speaker, side, text) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [ctx.tenantId, callId, l.seq, l.atSeconds, l.atLabel, l.speaker, l.side, l.text],
    );
  }
  await audit(db, ctx, { actorType: "user", action: "call.import", entityType: "call", entityId: callId, details: { dealId: deal.id, source: b.source, lines: lines.length } });

  // What the rep read back and the buyer agreed to. The words are matched by rule, so this works without Claude.
  const agreed = readBacks(lines, await openClaims(db, deal.id));
  for (const a of agreed) await db.query(
    `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
     VALUES ($1,$2,$3,'verified','call',$4,$5,$6,$7,$8,'sync')`,
    [ctx.tenantId, deal.id, a.claim.questionKey, `call:${callId}@${a.at}`, a.speaker, a.words, `${READ_BACK_PREFIX}${a.claim.statement}`, b.occurredAt]);

  let evidenceStored: number | null = null;
  if (gateway) {
    evidenceStored = 0;
    const repEntries = Object.fromEntries((await db.query<{ question_key: string; summary: string }>(
      "SELECT DISTINCT ON (question_key) question_key, summary FROM evidence WHERE deal_id = $1 AND source_type = 'rep_entry' ORDER BY question_key, occurred_at DESC",
      [deal.id],
    )).rows.map((r) => [r.question_key, r.summary]));
    for (let i = 0; i < lines.length; i += MAX_LINES_PER_EXTRACTION) {
      const chunk = lines.slice(i, i + MAX_LINES_PER_EXTRACTION);
      evidenceStored += await extractAndStoreEvidence(gateway, db, ctx, deal.id, {
        dealName: deal.name, sourceRef: `call:${callId}`, repEntries,
        lines: chunk.map((l) => ({ at: l.atLabel, speaker: l.speaker, side: l.side, text: l.text })),
      }, "call", new Date(b.occurredAt));
    }
  }
  // Recap draft and CRM updates, for the deal owner to review on Today. Only the owner's own calls get drafts.
  let followUp: { followUpId: string; proposals: number } | null = null;
  if (gateway && deal.owner_id === ctx.userId) {
    const settings = (await db.query<{ stages: { key: string; label: string }[] }>("SELECT stages FROM tenant_settings")).rows[0]!;
    const rep = (await db.query<{ name: string }>("SELECT name FROM users WHERE id = app_user_id()")).rows[0]!;
    followUp = await draftFollowUpAndUpdates(gateway, db, ctx, deal.id, callId, {
      dealName: deal.name, repName: rep.name, meetingTitle: b.title, meetingDate: b.occurredAt.slice(0, 10),
      stages: settings.stages.map((st) => ({ key: st.key, label: st.label })),
      current: { closeDate: deal.close_date ? new Date(deal.close_date).toISOString().slice(0, 10) : null, stage: deal.stage, amount: Number(deal.amount), nextStep: deal.next_step },
      lines: lines.slice(0, 1500).map((l) => ({ at: l.atLabel, speaker: l.speaker, side: l.side, text: l.text })),
    });
  }
  return {
    callId, lines: lines.length, followUpId: followUp?.followUpId ?? null, crmProposals: followUp?.proposals ?? 0, buyerSpeakers: [...new Set(lines.filter((l) => l.side === "buyer").map((l) => l.speaker))],
    evidenceStored, readBack: agreed.map((a) => a.claim.statement),
  };
}


const body = z.object({
  source: z.enum(["zoom", "teams", "meet", "upload"]),
  title: z.string().min(1).max(300),
  occurredAt: z.string().datetime(),
  vtt: z.string().min(10).max(5_000_000),
  sellerNames: z.array(z.string()).optional(), // extra seller-side names, e.g. a partner or sales engineer not in Selverity
});

/**
 * Import a Zoom or Teams transcript for a deal. Lines are stored for the call player, then Claude
 * extracts buyer evidence in chunks. Seller-side speakers are matched against the customer's own users.
 */
export const callRoutes: FastifyPluginAsync<{ inContext: InContext; gateway?: AiGateway }> = async (app, { inContext, gateway }) => {
  app.post<{ Params: { id: string } }>("/deals/:id/calls", { bodyLimit: 6_000_000 }, (req, reply) =>
    inContext(req, async (db) => {
      const parsed = body.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid transcript upload", details: parsed.error.issues });
      const b = parsed.data;
      const deal = (await db.query<{ id: string }>("SELECT id FROM deals WHERE id = $1", [req.params.id])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      const r = await importCall(db, req.ctx, gateway, deal.id, b);
      if (!r) return reply.code(422).send({ error: "No speech found in this transcript file" });
      return reply.code(201).send(r);
    }),
  );

  /** The transcript for the call player. Each line keeps its timestamp so evidence links to the exact moment. */
  app.get<{ Params: { id: string } }>("/calls/:id", (req, reply) =>
    inContext(req, async (db) => {
      const call = (await db.query("SELECT * FROM calls WHERE id = $1", [req.params.id])).rows[0];
      if (!call) return reply.code(404).send({ error: "Call not found" });
      const lines = (await db.query("SELECT seq, at_label, at_seconds, speaker, side, text FROM transcript_lines WHERE call_id = $1 ORDER BY seq", [call.id])).rows;
      return { call, lines };
    }),
  );
};
