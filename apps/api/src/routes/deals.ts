import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { buyerNow, sidesApart, MODULES, QUESTION_KEYS, dealTurtle, stageGapText, computeVelocity, crmCategory, evidenceCategory, isEnabled, planSignals, scoreModule, type PlanInput, type QuestionKey, type StageConfig } from "@verity/core";
import { loadModuleSettings } from "./modules.js";
import { loadPlan } from "./accounts.js";
import { audit } from "@verity/db";
import type { Db, RequestContext } from "@verity/db";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { loadOntologyWithJourney } from "../ontology.js";
import { stopsForDeals } from "../stopping.js";
import { intentForDeals } from "../intent.js";
import { closeLabelOf, openStages, pathsForDeals } from "../buyerPath.js";
import { checkGates, loadDealRdf } from "../shacl.js";

/** The deal as RDF data with its provenance. */
async function dealRdf(db: Db, raw: string, at: Date) {
  const id = z.string().uuid().safeParse(raw);
  if (!id.success) return null;
  const truth = (await truthForDeals(db, [id.data], await loadWeights(db), at)).get(id.data)!;
  return loadDealRdf(db, id.data, Object.fromEntries(truth.questions.map((q) => [q.key, q.status])));
}

/** The journey gates checked by SHACL: which rules hold, which don't, and what's missing. */
export async function dealGates(db: Db, dealId: string, at: Date) {
  const deal = await dealRdf(db, dealId, at);
  if (!deal) return null;
  const { doc, stageGates, stages } = await loadOntologyWithJourney(db);
  const check = await checkGates(doc, deal);
  // A sales stage never clears a gate; when it expects one the evidence hasn't cleared, say so.
  const stage = (await db.query<{ stage: string; is_closed: boolean }>("SELECT stage, is_closed FROM deals WHERE id = $1", [dealId])).rows[0]!;
  const expects = stage.is_closed ? undefined : stageGates[stage.stage];
  const need = expects ? doc.gates.findIndex((g) => g.key === expects) + 1 : 0;
  const stageGap = need && check.current <= need
    ? stageGapText({ stage: stages.find((s) => s.key === stage.stage)?.label ?? stage.stage, expects: doc.gates[need - 1]!.label,
        at: check.current > doc.gates.length ? "Won" : doc.gates[check.current - 1]!.label })
    : null;
  return { ontologyVersion: doc.version, ...check, stageGap };
}

/**
 * What someone on our side heard on one conversation. Always "To confirm": a note never clears what a buyer said, so this
 * returns the questions that still wait on the buyer, and why. The points share a time, so they stay together on the next Buyer Confirm.
 */
export async function saveNote(db: Db, ctx: RequestContext, dealId: string, points: { questionKey: QuestionKey; summary: string; who: string | null }[], at: Date) {
  for (const x of points) await db.query(
    `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, summary, occurred_at, created_by, created_at)
     VALUES ($1,$2,$3,'claimed','rep_entry',$4,$5,$6,$7,'user',clock_timestamp())`,
    [ctx.tenantId, dealId, x.questionKey, `user:${ctx.userId}`, x.who, x.summary, at]);
  await audit(db, ctx, { actorType: "user", action: "evidence.rep_note", entityType: "deal", entityId: dealId, details: { points: points.length } });
  const keys = [...new Set(points.map((x) => x.questionKey as string))];
  const truth = (await truthForDeals(db, [dealId], await loadWeights(db), at)).get(dealId)!;
  const risky = truth.questions.filter((q) => q.status === "at_risk" && keys.includes(q.key)).map((q) => q.key as string);
  return (await db.query<{ questionKey: string; speaker: string | null; said: string }>(
    `SELECT DISTINCT ON (question_key) question_key AS "questionKey", speaker, coalesce(quote, summary) AS said FROM evidence
     WHERE deal_id = $1 AND status = 'contradicted' AND question_key = ANY($2) ORDER BY question_key, occurred_at DESC`, [dealId, risky])).rows;
}

export const dealRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  /** Deals the user may see, each with its proof score. */
  app.get("/deals", (req) =>
    inContext(req, async (db) => {
      const deals = (await db.query(`SELECT d.id, d.name, d.owner_id, u.name AS owner_name, d.amount, d.stage, d.close_date, d.is_closed, d.is_won,
          d.account_id, d.rep_category, d.next_step
        FROM deals d JOIN users u ON u.id = d.owner_id ORDER BY d.is_closed, d.amount DESC`)).rows;
      const truth = await truthForDeals(db, deals.map((d) => d.id), await loadWeights(db));
      return deals.map((d) => ({ ...d, amount: Number(d.amount), truthScore: truth.get(d.id)!.score }));
    }),
  );

  /** The Deal Room: truth per question, score per methodology, and every piece of evidence with its source. */
  app.get<{ Params: { id: string } }>("/deals/:id", (req, reply) =>
    inContext(req, async (db) => {
      const id = z.string().uuid().safeParse(req.params.id);
      if (!id.success) return reply.code(400).send({ error: "Invalid deal ID" });
      const deal = (await db.query("SELECT d.*, u.name AS owner_name FROM deals d JOIN users u ON u.id = d.owner_id WHERE d.id = $1", [id.data])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      const truth = (await truthForDeals(db, [deal.id], await loadWeights(db), now())).get(deal.id)!;
      const evidence = (await db.query(
        `SELECT id, question_key, status, source_type, source_ref, source_url, speaker, quote, summary, occurred_at, created_by
         FROM evidence WHERE deal_id = $1 ORDER BY occurred_at DESC`, [deal.id],
      )).rows;
      const calls = (await db.query("SELECT id, source, title, occurred_at FROM calls WHERE deal_id = $1 ORDER BY occurred_at DESC", [deal.id])).rows;

      // 4Vs for this deal: Value and Vision from the account plan, Velocity from stage history.
      const plan = deal.account_id ? await loadPlan(db, deal.account_id) : null;
      const entered = (await db.query<{ entered_at: Date }>(
        "SELECT entered_at FROM deal_stage_history WHERE deal_id = $1 AND stage = $2 ORDER BY entered_at DESC LIMIT 1", [deal.id, deal.stage],
      )).rows[0]?.entered_at ?? null;
      const bench = new Map((await db.query<{ stage: string; median_days: string; sample: number }>("SELECT * FROM stage_benchmarks()")).rows
        .map((b) => [b.stage, { medianDays: Number(b.median_days), sample: b.sample }]));
      // Methodologies this customer has turned on, scored from deal evidence and the account plan.
      const settings = await loadModuleSettings(db);
      const qv = new Map(truth.questions.map((q) => [q.key as string, q.value]));
      const planInput: PlanInput | null = plan?.plan ? {
        annualRevenue: null, relationshipHistory: null, priorityText: null, prioritySource: null,
        currentState: plan.plan.current_state, futureState: plan.plan.future_state, futureStateSource: plan.plan.future_state_source,
        ttvDays: plan.plan.ttv_days, ttvMilestone: plan.plan.ttv_milestone, ttvBuyerConfirmed: plan.plan.ttv_buyer_confirmed,
        stakeholders: [], valueItems: plan.valueItems.map((v) => ({ kind: v.kind, amount: v.amount, buyerConfirmed: v.buyer_confirmed })),
        capabilities: plan.capabilities.map((c) => ({ coverage: c.coverage })), steps: [],
      } : null;
      const signals = planSignals(planInput);
      const methodologies = MODULES.filter((m) => m.elements && isEnabled(m, settings.get(m.key)))
        .map((m) => scoreModule(m, qv, signals)!).sort((a, b) => b.score - a.score);
      const fourVs = {
        accountId: deal.account_id,
        planStatus: plan?.plan ? plan.plan.status : "none",
        value: plan?.value ? { score: plan.value.score, reasons: plan.value.reasons } : null,
        vision: plan?.vision ? { score: plan.vision.score, reasons: plan.vision.reasons } : null,
        velocity: deal.is_closed ? null : computeVelocity(deal.stage, entered, bench),
      };
      // Everything else in Selverity that touches this deal: forecast categories, meetings, CRM updates and recap drafts.
      const stages = (await db.query<{ stages: StageConfig[] }>("SELECT stages FROM tenant_settings")).rows[0]!.stages;
      const fd = { id: deal.id, amount: Number(deal.amount), stage: deal.stage, isClosed: deal.is_closed, isWon: deal.is_won, truthScore: truth.score,
        closePlanVerified: truth.questions.find((q) => q.key === "process")?.status === "verified" };
      const at = now();
      const startOfDay = new Date(at.getTime() - 12 * 3_600_000);
      const connected = {
        accountName: plan?.account.name ?? null,
        forecast: { rep: deal.rep_category ?? null, crm: crmCategory(fd, stages), evidence: evidenceCategory(fd) },
        meetings: (await db.query("SELECT id, subject, occurred_at FROM activities WHERE deal_id = $1 AND kind = 'meeting' AND occurred_at >= $2 ORDER BY occurred_at LIMIT 3",
          [deal.id, startOfDay])).rows,
        crmUpdates: (await db.query("SELECT id, field, proposed_value, quote, speaker FROM crm_update_proposals WHERE deal_id = $1 AND status = 'pending' ORDER BY created_at", [deal.id])).rows,
        followUps: (await db.query("SELECT id, subject, meeting_title FROM follow_ups WHERE deal_id = $1 AND status = 'draft' ORDER BY created_at DESC", [deal.id])).rows,
        technical: {
          items: (await db.query("SELECT id, key, label, status, detail FROM tech_win_items WHERE deal_id = $1 ORDER BY position", [deal.id])).rows,
          team: (await db.query<{ name: string }>("SELECT u.name FROM deal_team t JOIN users u ON u.id = t.user_id WHERE t.deal_id = $1 AND t.role = 'se' ORDER BY u.name", [deal.id])).rows.map((r) => r.name),
          requests: (await db.query("SELECT q.id, q.kind, q.ask, q.status, q.due_date::text AS due_date, u.name AS assigned_name FROM se_requests q LEFT JOIN users u ON u.id = q.assigned_to WHERE q.deal_id = $1 AND q.status <> 'done' ORDER BY q.created_at", [deal.id])).rows,
        },
        recentActivities: (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM activities WHERE deal_id = $1 AND occurred_at > $2 AND occurred_at <= $3",
          [deal.id, new Date(at.getTime() - 14 * 86_400_000), at])).rows[0]!.n,
      };
      await audit(db, req.ctx, { actorType: "user", action: "deal.view", entityType: "deal", entityId: deal.id });
      const intent = (await intentForDeals(db, [deal.id], at)).get(deal.id)!;
      const stop = deal.is_closed || deal.let_go_at ? null : (await stopsForDeals(db, [deal.id], at, new Map([[deal.id, intent]]))).get(deal.id) ?? null;
      const { path, people } = (await pathsForDeals(db, [{ id: deal.id, accountId: deal.account_id, isClosed: deal.is_closed, isWon: deal.is_won,
        statuses: Object.fromEntries(truth.questions.map((q) => [q.key, q.status])) }])).get(deal.id)!;
      // Our side: the sales stages and how long it's been in this one, and where we're ahead of the buyer.
      const ourStages = await openStages(db);
      const ours = { stages: ourStages, daysInStage: entered && !deal.is_closed ? Math.max(0, Math.floor((at.getTime() - new Date(entered).getTime()) / 86_400_000)) : null };
      const close = (await db.query<{ d: string | null }>("SELECT close_date::text AS d FROM deals WHERE id = $1", [deal.id])).rows[0]!.d;
      const apart = deal.is_closed ? null : sidesApart({ call: deal.rep_category, stage: deal.stage, stages: ourStages, closeLabel: closeLabelOf(close) }, buyerNow({ path, people }));
      return { intent, stop, path, people, ours, apart, deal: { ...deal, amount: Number(deal.amount) }, truth: { ...truth, byMethodology: undefined }, methodologies, evidence, calls, fourVs, connected, canAct: deal.owner_id === req.ctx.userId && !deal.is_closed };
    }),
  );

  app.get<{ Params: { id: string } }>("/deals/:id/gates", (req, reply) =>
    inContext(req, async (db) => (await dealGates(db, req.params.id, now())) ?? reply.code(404).send({ error: "Deal not found" })),
  );
  app.get<{ Params: { id: string } }>("/deals/:id/graph", (req, reply) =>
    inContext(req, async (db) => {
      const deal = await dealRdf(db, req.params.id, now());
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      await audit(db, req.ctx, { actorType: "user", action: "deal.export_rdf", entityType: "deal", entityId: deal.id });
      return reply.type("text/turtle; charset=utf-8").send(dealTurtle(deal));
    }),
  );

  /** A rep's own entry. Saved as "claimed" until a buyer source backs it up. */
  const repEntry = z.object({ questionKey: z.enum(QUESTION_KEYS as [string, ...string[]]), summary: z.string().min(3).max(2000) });
  /** One conversation, several things heard. They share a time, so they stay together on the next Buyer Confirm. */
  const repNote = z.object({ points: z.array(repEntry).min(1).max(8), heardFrom: z.string().trim().max(120).nullable().optional() });
  app.post<{ Params: { id: string } }>("/deals/:id/note", (req, reply) =>
    inContext(req, async (db) => {
      const body = repNote.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: "Say what you heard, and what each part answers", details: body.error.issues });
      const deal = (await db.query("SELECT id FROM deals WHERE id::text = $1", [req.params.id])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      const atRisk = await saveNote(db, req.ctx, deal.id, body.data.points.map((x) => ({ questionKey: x.questionKey as QuestionKey, summary: x.summary, who: body.data.heardFrom || null })), now());
      return reply.code(201).send({ saved: body.data.points.length, status: "claimed", atRisk });
    }),
  );

  app.post<{ Params: { id: string } }>("/deals/:id/entries", (req, reply) =>
    inContext(req, async (db) => {
      const body = repEntry.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: "Invalid entry", details: body.error.issues });
      const deal = (await db.query("SELECT id FROM deals WHERE id = $1", [req.params.id])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      const row = (await db.query(
        `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, summary, occurred_at, created_by)
         VALUES ($1,$2,$3,'claimed','rep_entry',$4,$5,$6,'user') RETURNING id`,
        [req.ctx.tenantId, deal.id, body.data.questionKey, `user:${req.ctx.userId}`, body.data.summary, now()],
      )).rows[0];
      await audit(db, req.ctx, { actorType: "user", action: "evidence.rep_entry", entityType: "deal", entityId: deal.id, details: { questionKey: body.data.questionKey } });
      return reply.code(201).send({ id: row.id, status: "claimed" });
    }),
  );
};
