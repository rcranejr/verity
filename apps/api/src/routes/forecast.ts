import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { checkSubmission, computeVolume, crmCategory, crmForecast, evidenceCategory, evidenceForecast, openCheckpoint, type ForecastDeal, type StageConfig } from "@verity/core";
import { z as zod } from "zod";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { loadAccuracy } from "./teamForecast.js";

interface Settings { fiscal_year_start_month: number; forecast_checkpoints: number[]; stages: StageConfig[]; commit_gap_note_threshold: string }

/** The signed-in user's own forecast for the open checkpoint: deals, CRM numbers and evidence numbers. */
export async function currentForecast(db: Db, now: Date) {
  const s = (await db.query<Settings>("SELECT fiscal_year_start_month, forecast_checkpoints, stages, commit_gap_note_threshold FROM tenant_settings")).rows[0]!;
  const { quarter, checkpoint } = openCheckpoint(now, s.fiscal_year_start_month, s.forecast_checkpoints);
  const rows = (await db.query(
    `SELECT id, name, amount, stage, is_closed, is_won, close_date, rep_category FROM deals
     WHERE owner_id = app_user_id() AND close_date >= $1 AND close_date < $2`, [quarter.start, quarter.end],
  )).rows;
  const truth = await truthForDeals(db, rows.map((r) => r.id), await loadWeights(db), now);
  const deals = rows.map((r) => {
    const t = truth.get(r.id)!;
    const d: ForecastDeal & { name: string } = {
      id: r.id, name: r.name, amount: Number(r.amount), stage: r.stage, isClosed: r.is_closed, isWon: r.is_won,
      truthScore: t.score, closePlanVerified: t.questions.find((q) => q.key === "process")?.status === "verified",
    };
    return { ...d, repCategory: r.rep_category ?? (r.is_closed ? (r.is_won ? "closed" : "omit") : null), crmCategory: crmCategory(d, s.stages), evidenceCategory: evidenceCategory(d) };
  });
  return {
    quarter, checkpoint, deals, noteThreshold: Number(s.commit_gap_note_threshold),
    crm: crmForecast(deals, s.stages), evidence: evidenceForecast(deals),
  };
}

const ACTIVITY_WINDOW_DAYS = 14;

/** Everything the rep's forecast screen shows around the numbers: quota, who it rolls up to, Volume and call accuracy. */
export async function forecastContext(db: Db, userId: string, f: Awaited<ReturnType<typeof currentForecast>>, now: Date) {
  const s = (await db.query<{ fiscal_year_start_month: number }>("SELECT fiscal_year_start_month FROM tenant_settings")).rows[0]!;
  const me = (await db.query<{ role: string; manager: string | null }>(
    "SELECT u.role, m.name AS manager FROM users u LEFT JOIN users m ON m.id = u.manager_id WHERE u.id = app_user_id()",
  )).rows[0]!;
  const quota = (await db.query<{ amount: string }>(
    "SELECT amount FROM quotas WHERE user_id = app_user_id() AND fiscal_year = $1 AND fiscal_quarter = $2", [f.quarter.fiscalYear, f.quarter.quarter],
  )).rows[0];
  const since = new Date(now.getTime() - ACTIVITY_WINDOW_DAYS * 86_400_000);
  const act = new Map((await db.query<{ deal_id: string; n: number }>(
    "SELECT deal_id, count(*)::int AS n FROM activities WHERE deal_id = ANY($1::uuid[]) AND occurred_at > $2 AND occurred_at <= $3 GROUP BY deal_id",
    [f.deals.map((d) => d.id), since, now],
  )).rows.map((r) => [r.deal_id, r.n]));
  const peerMedian = (await db.query<{ m: string | null }>("SELECT app_peer_median_open_deals($1, $2) AS m", [f.quarter.start, f.quarter.end])).rows[0]?.m;
  const closedWon = f.deals.filter((d) => d.isClosed && d.isWon).reduce((a, d) => a + d.amount, 0);
  const volume = computeVolume({
    quota: quota ? Number(quota.amount) : null, closedWon, teamMedianDealCount: peerMedian === null || peerMedian === undefined ? null : Number(peerMedian),
    windowDays: ACTIVITY_WINDOW_DAYS,
    openDeals: f.deals.filter((d) => !d.isClosed).map((d) => ({ amount: d.amount, recentActivities: act.get(d.id) ?? 0 })),
  });
  const accuracy = (await loadAccuracy(db, [userId], [userId], f.quarter, s.fiscal_year_start_month))(userId, "self", [userId]);
  return {
    quota: quota ? Number(quota.amount) : null, closedWon, rollsUpTo: me.manager, volume, accuracy, activityWindowDays: ACTIVITY_WINDOW_DAYS,
    recentActivities: Object.fromEntries(f.deals.map((d) => [d.id, act.get(d.id) ?? 0])),
  };
}

const submission = z.object({
  worst: z.number().nonnegative(), commit: z.number().nonnegative(), best: z.number().nonnegative(),
  note: z.string().max(2000).optional(),
});

const category = zod.object({ category: zod.enum(["commit", "best_case", "pipeline", "omit"]) });

export const forecastRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  app.get("/forecast/current", (req) => inContext(req, async (db) => {
    const f = await currentForecast(db, now());
    return { ...f, ...(await forecastContext(db, req.ctx.userId, f, now())) };
  }));

  /** The user's own submissions this quarter, for the week 1, 4 and 8 history. */
  app.get("/forecast/submissions", (req) =>
    inContext(req, async (db) => {
      const f = await currentForecast(db, now());
      return (await db.query(
        `SELECT checkpoint_week, worst_case, commit_amount, best_case, crm_numbers, evidence_numbers, note, submitted_at
         FROM forecast_submissions WHERE user_id = app_user_id() AND scope = 'self' AND fiscal_year = $1 AND fiscal_quarter = $2
         ORDER BY checkpoint_week`, [f.quarter.fiscalYear, f.quarter.quarter],
      )).rows.map((r) => ({ ...r, worst_case: Number(r.worst_case), commit_amount: Number(r.commit_amount), best_case: Number(r.best_case) }));
    }),
  );

  /** A rep puts their own deal in a forecast category. Only the deal owner can. */
  app.put<{ Params: { id: string } }>("/deals/:id/category", (req, reply) =>
    inContext(req, async (db) => {
      const b = category.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid category" });
      const res = await db.query("UPDATE deals SET rep_category = $1 WHERE id = $2 AND owner_id = app_user_id() AND NOT is_closed", [b.data.category, req.params.id]);
      if (res.rowCount === 0) return reply.code(404).send({ error: "Open deal not found, or it isn't yours" });
      await audit(db, req.ctx, { actorType: "user", action: "deal.category", entityType: "deal", entityId: req.params.id, details: b.data });
      return { ok: true };
    }),
  );

  app.post("/forecast/submissions", (req, reply) =>
    inContext(req, async (db) => {
      const body = submission.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: "Invalid forecast", details: body.error.issues });
      const f = await currentForecast(db, now());
      const mine = { worst: body.data.worst, commit: body.data.commit, best: body.data.best };
      const check = checkSubmission(mine, f.evidence, body.data.note, f.noteThreshold);
      if (!check.ok) return reply.code(422).send({ error: "Forecast can't be submitted yet", problems: check.problems });
      try {
        const row = (await db.query(
          `INSERT INTO forecast_submissions (tenant_id, user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week,
             worst_case, commit_amount, best_case, crm_numbers, evidence_numbers, note, deal_snapshot)
           VALUES ($1, app_user_id(), 'self', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, submitted_at`,
          [req.ctx.tenantId, f.quarter.fiscalYear, f.quarter.quarter, f.checkpoint, mine.worst, mine.commit, mine.best,
           JSON.stringify(f.crm), JSON.stringify(f.evidence), body.data.note ?? null, JSON.stringify(f.deals)],
        )).rows[0];
        await audit(db, req.ctx, { actorType: "user", action: "forecast.submit", entityType: "forecast_submission", entityId: row.id, details: { ...mine, checkpoint: f.checkpoint } });
        return reply.code(201).send({ id: row.id, checkpoint: f.checkpoint, submittedAt: row.submitted_at });
      } catch (err) {
        if ((err as { code?: string }).code === "23505") return reply.code(409).send({ error: "This checkpoint is already submitted and locked" });
        throw err;
      }
    }),
  );
};
