import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { checkSubmission, crmForecast, evidenceForecast, openCheckpoint, type ForecastDeal, type StageConfig } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";

interface Settings { fiscal_year_start_month: number; forecast_checkpoints: number[]; stages: StageConfig[]; commit_gap_note_threshold: string }

/** The signed-in user's own forecast for the open checkpoint: deals, CRM numbers and evidence numbers. */
async function currentForecast(db: Db, now: Date) {
  const s = (await db.query<Settings>("SELECT fiscal_year_start_month, forecast_checkpoints, stages, commit_gap_note_threshold FROM tenant_settings")).rows[0]!;
  const { quarter, checkpoint } = openCheckpoint(now, s.fiscal_year_start_month, s.forecast_checkpoints);
  const rows = (await db.query(
    `SELECT id, name, amount, stage, is_closed, is_won, close_date FROM deals
     WHERE owner_id = app_user_id() AND close_date >= $1 AND close_date < $2`, [quarter.start, quarter.end],
  )).rows;
  const truth = await truthForDeals(db, rows.map((r) => r.id), await loadWeights(db), now);
  const deals: (ForecastDeal & { name: string })[] = rows.map((r) => {
    const t = truth.get(r.id)!;
    return {
      id: r.id, name: r.name, amount: Number(r.amount), stage: r.stage, isClosed: r.is_closed, isWon: r.is_won,
      truthScore: t.score, closePlanVerified: t.questions.find((q) => q.key === "process")?.status === "verified",
    };
  });
  return {
    quarter, checkpoint, deals, noteThreshold: Number(s.commit_gap_note_threshold),
    crm: crmForecast(deals, s.stages), evidence: evidenceForecast(deals),
  };
}

const submission = z.object({
  worst: z.number().nonnegative(), commit: z.number().nonnegative(), best: z.number().nonnegative(),
  note: z.string().max(2000).optional(),
});

export const forecastRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  app.get("/forecast/current", (req) => inContext(req, (db) => currentForecast(db, now())));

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
