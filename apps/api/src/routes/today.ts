import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { buildActions, meetingBrief, zonedDayBounds, type QuestionKey, type TruthQuestion } from "@verity/core";
import type pg from "pg";
import { audit, withContext, type Db, type RequestContext } from "@verity/db";
import { runSync, type Provider } from "@verity/crm";
import type { CrmConfig } from "./integrations.js";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { currentForecast, forecastContext } from "./forecast.js";

const FIELD_LABELS: Record<string, string> = { close_date: "Close date", stage: "Stage", amount: "Amount", next_step: "Next step" };

const validZone = (tz: string | undefined) => {
  if (!tz) return "UTC";
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return "UTC"; }
};

async function planStatusByAccount(db: Db, accountIds: string[]) {
  return new Map((await db.query<{ account_id: string; status: "draft" | "ready" }>(
    "SELECT account_id, status FROM account_plans WHERE account_id = ANY($1::uuid[])", [accountIds],
  )).rows.map((r) => [r.account_id, r.status]));
}

/** Builds the brief for one meeting: goal, people, questions to ask, risks. */
async function briefFor(db: Db, dealId: string, now: Date) {
  const deal = (await db.query<{ id: string; name: string; stage: string; amount: string; account_id: string | null; close_date: Date | null; next_step: string | null }>(
    "SELECT id, name, stage, amount, account_id, close_date, next_step FROM deals WHERE id = $1", [dealId])).rows[0];
  if (!deal) return null;
  const truth = (await truthForDeals(db, [deal.id], await loadWeights(db), now)).get(deal.id)!;
  const ev = (await db.query<{ question_key: string; status: string; summary: string; speaker: string | null; quote: string | null; occurred_at: Date }>(
    "SELECT question_key, status, summary, speaker, quote, occurred_at FROM evidence WHERE deal_id = $1 ORDER BY occurred_at DESC", [deal.id])).rows;
  const plan = deal.account_id ? (await db.query<{ id: string }>("SELECT id FROM account_plans WHERE account_id = $1", [deal.account_id])).rows[0] : undefined;
  const stakeholders = plan ? (await db.query<{ name: string; title: string | null; confirmed_role: string | null; vision_confirmed: boolean }>(
    "SELECT name, title, confirmed_role, vision_confirmed FROM plan_stakeholders WHERE plan_id = $1 ORDER BY name", [plan.id])).rows : [];
  const steps = plan ? (await db.query<{ text: string; owner_name: string | null; committed: boolean }>(
    "SELECT text, owner_name, committed FROM plan_steps WHERE plan_id = $1 ORDER BY position", [plan.id])).rows : [];
  const questions: TruthQuestion[] = truth.questions.map((q) => ({ key: q.key as QuestionKey, status: q.status }));
  const brief = meetingBrief({
    dealName: deal.name, stage: deal.stage, questions,
    isNewDeal: ["discovery", "qualification"].includes(deal.stage) && ev.length === 0,
    contradictions: ev.filter((e) => e.status === "contradicted" && e.question_key !== "competition").map((e) => ({ summary: e.summary, speaker: e.speaker })),
    competition: ev.filter((e) => e.question_key === "competition").map((e) => e.summary),
    stakeholders: stakeholders.map((s) => ({ name: s.name, title: s.title, role: s.confirmed_role, visionConfirmed: s.vision_confirmed })),
    openSteps: steps.filter((s) => !s.committed).map((s) => s.text),
  });
  return {
    deal: { id: deal.id, name: deal.name, stage: deal.stage, amount: Number(deal.amount), closeDate: deal.close_date, nextStep: deal.next_step, accountId: deal.account_id, truthScore: truth.score },
    ...brief,
    people: stakeholders.map((s) => ({ name: s.name, title: s.title, role: s.confirmed_role, visionConfirmed: s.vision_confirmed })),
    steps,
    lastHeard: ev.filter((e) => e.quote).slice(0, 3).map((e) => ({ quote: e.quote, speaker: e.speaker, at: e.occurred_at })),
  };
}

const decide = z.object({ ids: z.array(z.string().uuid()).min(1).max(100) });
const draftEdit = z.object({ subject: z.string().min(1).max(200).optional(), body: z.string().min(1).max(20_000).optional(), status: z.enum(["draft", "sent", "dismissed"]).optional() });

/** After a rep approves CRM updates, write them to the CRM right away instead of waiting for the next scheduled sync. */
async function writeBackNow(pool: pg.Pool, crm: CrmConfig | undefined, ctx: RequestContext) {
  if (!crm) return;
  const target = await withContext(pool, ctx, async (db) => {
    const c = (await db.query<{ provider: Provider }>("SELECT provider FROM crm_connections WHERE status IN ('connected','error') AND encrypted_tokens IS NOT NULL LIMIT 1")).rows[0];
    const sys = (await db.query<{ id: string }>("SELECT id FROM users WHERE is_system AND active LIMIT 1")).rows[0];
    return c && sys ? { provider: c.provider, systemUserId: sys.id } : null;
  });
  if (target) await runSync(pool, { tenantId: ctx.tenantId, ...target }, crm.deps, "manual");
}

export const todayRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date; pool?: pg.Pool; crm?: CrmConfig }> = async (app, { inContext, now, pool, crm }) => {
  /** The rep's home screen. `tz` is the browser's time zone, so "today" means the rep's today. */
  app.get<{ Querystring: { tz?: string } }>("/today", (req) =>
    inContext(req, async (db) => {
      const at = now();
      const tz = validZone(req.query.tz);
      const day = zonedDayBounds(at, tz);
      const me = (await db.query<{ name: string; role: string }>("SELECT name, role FROM users WHERE id = app_user_id()")).rows[0]!;
      const f = await currentForecast(db, at);
      const ctx = await forecastContext(db, req.ctx.userId, f, at);
      const open = f.deals.filter((d) => !d.isClosed);
      const truth = await truthForDeals(db, open.map((d) => d.id), await loadWeights(db), at);
      const meta = new Map((await db.query<{ id: string; account_id: string | null; close_date: Date | null }>(
        "SELECT id, account_id, close_date FROM deals WHERE id = ANY($1::uuid[])", [open.map((d) => d.id)])).rows.map((r) => [r.id, r]));
      const plans = await planStatusByAccount(db, [...meta.values()].map((m) => m.account_id).filter((x): x is string => !!x));
      const followUps = (await db.query<{ id: string; deal_id: string; deal_name: string; amount: string; meeting_title: string; subject: string; next_steps: unknown[]; created_at: Date }>(
        `SELECT f.id, f.deal_id, d.name AS deal_name, d.amount, f.meeting_title, f.subject, f.next_steps, f.created_at FROM follow_ups f JOIN deals d ON d.id = f.deal_id
         WHERE f.status = 'draft' AND d.owner_id = app_user_id() ORDER BY f.created_at DESC`)).rows;
      const proposals = (await db.query<{ id: string; deal_id: string; deal_name: string; amount: string; field: string; current_value: string | null; proposed_value: string; reason: string; quote: string; speaker: string | null; source_ref: string }>(
        `SELECT p.id, p.deal_id, d.name AS deal_name, d.amount, p.field, p.current_value, p.proposed_value, p.reason, p.quote, p.speaker, p.source_ref
         FROM crm_update_proposals p JOIN deals d ON d.id = p.deal_id WHERE p.status = 'pending' AND d.owner_id = app_user_id() ORDER BY d.name, p.created_at`)).rows;
      const submitted = (await db.query("SELECT 1 FROM forecast_submissions WHERE user_id = app_user_id() AND scope = 'self' AND fiscal_year = $1 AND fiscal_quarter = $2 AND checkpoint_week = $3",
        [f.quarter.fiscalYear, f.quarter.quarter, f.checkpoint])).rowCount! > 0;
      const affected = new Map(proposals.map((p) => [p.deal_id, Number(p.amount)]));

      const actions = buildActions({
        now: at,
        deals: open.map((d) => {
          const m = meta.get(d.id)!;
          return {
            id: d.id, name: d.name, amount: d.amount, closeDate: m.close_date ? new Date(m.close_date).toISOString().slice(0, 10) : null,
            repCategory: d.repCategory, evidenceCategory: d.evidenceCategory,
            questions: truth.get(d.id)!.questions.map((q) => ({ key: q.key as QuestionKey, status: q.status })),
            recentActivities: ctx.recentActivities[d.id] ?? 0, accountId: m.account_id, planStatus: m.account_id ? plans.get(m.account_id) ?? "none" : "none",
          };
        }),
        followUps: followUps.map((x) => ({ id: x.id, dealName: x.deal_name, amount: Number(x.amount), meetingTitle: x.meeting_title, nextSteps: x.next_steps.length })),
        pendingUpdates: { count: proposals.length, fields: proposals.map((p) => FIELD_LABELS[p.field]!), amount: [...affected.values()].reduce((a, b) => a + b, 0) },
        forecast: { checkpoint: f.checkpoint, submitted, atStake: open.filter((d) => d.repCategory === "commit").reduce((a, d) => a + d.amount, 0) },
      });

      const meetings = (await db.query<{ id: string; subject: string | null; occurred_at: Date; deal_id: string | null; deal_name: string | null; amount: string | null }>(
        `SELECT a.id, a.subject, a.occurred_at, a.deal_id, d.name AS deal_name, d.amount FROM activities a LEFT JOIN deals d ON d.id = a.deal_id
         WHERE a.owner_id = app_user_id() AND a.kind = 'meeting' AND a.occurred_at >= $1 AND a.occurred_at < $2 ORDER BY a.occurred_at`,
        [day.start, day.end])).rows;
      const withGoals = [];
      for (const m of meetings) {
        const b = m.deal_id ? await briefFor(db, m.deal_id, at) : null;
        withGoals.push({ id: m.id, title: m.subject ?? "Meeting", at: m.occurred_at, dealId: m.deal_id, dealName: m.deal_name, amount: m.amount ? Number(m.amount) : null,
          goal: b?.goal ?? null, questionCount: b?.questions.length ?? 0 });
      }

      return {
        name: me.name, dateLabel: day.label, timeZone: tz,
        actions: actions.slice(0, 3), alsoToday: actions.slice(3, 6),
        meetings: withGoals,
        quarter: {
          quota: ctx.quota, closedWon: ctx.closedWon, evidenceBacked: Math.max(f.evidence.commit - ctx.closedWon, 0),
          coverage: ctx.volume.coverage, checkpoint: f.checkpoint, submitted,
        },
        crmUpdates: proposals.map((p) => ({ id: p.id, dealId: p.deal_id, dealName: p.deal_name, field: p.field, fieldLabel: FIELD_LABELS[p.field], current: p.current_value,
          proposed: p.proposed_value, reason: p.reason, quote: p.quote, speaker: p.speaker, sourceRef: p.source_ref })),
        followUps: followUps.map((x) => ({ id: x.id, dealName: x.deal_name, meetingTitle: x.meeting_title, subject: x.subject })),
      };
    }),
  );

  /** Pre-call brief for a meeting (an activity of kind 'meeting' linked to a deal). */
  app.get<{ Params: { id: string } }>("/meetings/:id/brief", (req, reply) =>
    inContext(req, async (db) => {
      if (!z.string().uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: "Meeting not found" });
      const m = (await db.query<{ id: string; subject: string | null; occurred_at: Date; deal_id: string | null }>(
        "SELECT id, subject, occurred_at, deal_id FROM activities WHERE id = $1 AND kind = 'meeting'", [req.params.id])).rows[0];
      if (!m) return reply.code(404).send({ error: "Meeting not found" });
      if (!m.deal_id) return { meeting: { id: m.id, title: m.subject, at: m.occurred_at }, brief: null };
      return { meeting: { id: m.id, title: m.subject, at: m.occurred_at }, brief: await briefFor(db, m.deal_id, now()) };
    }),
  );

  /** Approve CRM updates: the deal changes in Verity now, and the CRM sync writes it back. Only the deal's owner can approve. */
  app.post("/crm-updates/approve", async (req, reply) => {
    const result = await inContext(req, async (db) => {
      const b = decide.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Choose at least one update" });
      const rows = (await db.query<{ id: string; deal_id: string; field: string; proposed_value: string }>(
        `UPDATE crm_update_proposals p SET status = 'approved', decided_by = app_user_id(), decided_at = now()
         FROM deals d WHERE p.id = ANY($1::uuid[]) AND p.status = 'pending' AND d.id = p.deal_id AND d.owner_id = app_user_id()
         RETURNING p.id, p.deal_id, p.field, p.proposed_value`, [b.data.ids])).rows;
      if (rows.length !== b.data.ids.length) {
        // Roll back the whole request: either every chosen update is the user's and still pending, or none change.
        throw Object.assign(new Error("Some updates aren't yours or were already decided"), { statusCode: 409 });
      }
      for (const r of rows) {
        const col = { close_date: "close_date", stage: "stage", amount: "amount", next_step: "next_step" }[r.field]!;
        await db.query(`UPDATE deals SET ${col} = $1, updated_at = now() WHERE id = $2`, [r.field === "amount" ? Number(r.proposed_value) : r.proposed_value, r.deal_id]);
        await audit(db, req.ctx, { actorType: "user", action: "crm_update.approve", entityType: "deal", entityId: r.deal_id, details: { field: r.field, value: r.proposed_value, proposalId: r.id } });
      }
      return { approved: rows.length };
    });
    // The approval is committed now; send it to the CRM in the background.
    if (pool && (result as { approved?: number })?.approved) void writeBackNow(pool, crm, req.ctx).catch((err) => req.log.error(err));
    return result;
  });

  app.post("/crm-updates/reject", (req, reply) =>
    inContext(req, async (db) => {
      const b = decide.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Choose at least one update" });
      const n = (await db.query(
        `UPDATE crm_update_proposals p SET status = 'rejected', decided_by = app_user_id(), decided_at = now()
         FROM deals d WHERE p.id = ANY($1::uuid[]) AND p.status = 'pending' AND d.id = p.deal_id AND d.owner_id = app_user_id()`, [b.data.ids])).rowCount;
      await audit(db, req.ctx, { actorType: "user", action: "crm_update.reject", entityType: "crm_update_proposal", entityId: b.data.ids[0]!, details: { ids: b.data.ids } });
      return { rejected: n };
    }),
  );

  app.get<{ Params: { id: string } }>("/follow-ups/:id", (req, reply) =>
    inContext(req, async (db) => {
      if (!z.string().uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: "Draft not found" });
      const f = (await db.query(
        `SELECT f.id, f.deal_id, d.name AS deal_name, d.owner_id = app_user_id() AS mine, f.meeting_title, f.subject, f.body, f.next_steps, f.status, f.created_at, f.call_id
         FROM follow_ups f JOIN deals d ON d.id = f.deal_id WHERE f.id = $1`, [req.params.id])).rows[0];
      if (!f) return reply.code(404).send({ error: "Draft not found" });
      return f;
    }),
  );

  /** Edit a recap draft, or mark it sent or dismissed. Verity doesn't send email itself; the rep sends it from their own mail. */
  app.patch<{ Params: { id: string } }>("/follow-ups/:id", (req, reply) =>
    inContext(req, async (db) => {
      const b = draftEdit.safeParse(req.body);
      if (!b.success || !z.string().uuid().safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid change" });
      const res = await db.query(
        `UPDATE follow_ups SET subject = coalesce($2, subject), body = coalesce($3, body), status = coalesce($4, status), updated_at = now()
         WHERE id = $1 RETURNING id, status`, [req.params.id, b.data.subject ?? null, b.data.body ?? null, b.data.status ?? null]);
      if (!res.rowCount) return reply.code(404).send({ error: "Draft not found, or it isn't yours" });
      await audit(db, req.ctx, { actorType: "user", action: "follow_up.update", entityType: "follow_up", entityId: req.params.id, details: { status: b.data.status ?? null, edited: !!(b.data.subject || b.data.body) } });
      return res.rows[0];
    }),
  );
};
