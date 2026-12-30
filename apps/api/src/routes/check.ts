import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { computeTruthScore, crmCategory, evidenceCategory, fiscalQuarterOf, forecastCheck, LEADER_ROLES, winPatterns, type EvidenceItem, type QuestionKey, type StageConfig } from "@verity/core";
import { audit } from "@verity/db";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { intentForDeals } from "../intent.js";
import { weekStart } from "../momentum.js";
import { stopsForDeals } from "../stopping.js";

const uuid = z.string().uuid(), DAY = 86_400_000;
const change = z.object({ do: z.enum(["let_go", "keep", "pick_up"]) });

export const checkRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  /** How much of this quarter's forecast any buyer has confirmed. For leaders, and for showing a prospect their own number. */
  app.get("/forecast-check", (req, reply) =>
    inContext(req, async (db) => {
      const at = now();
      const role = (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role;
      if (!(LEADER_ROLES as string[]).includes(role)) return reply.code(403).send({ error: "The forecast check is for managers and leaders" });
      const s = (await db.query<{ m: number; stages: StageConfig[] }>("SELECT fiscal_year_start_month AS m, stages FROM tenant_settings")).rows[0]!;
      const q = fiscalQuarterOf(at, s.m), weights = await loadWeights(db);
      const rows = (await db.query<{ id: string; name: string; owner: string; amount: string; stage: string; rep_category: string | null }>(
        `SELECT d.id, d.name, u.name AS owner, d.amount, d.stage, d.rep_category FROM deals d JOIN users u ON u.id = d.owner_id
         WHERE NOT d.is_closed AND d.close_date >= $1 AND d.close_date < $2 AND d.owner_id IN (SELECT app_visible_user_ids())`, [q.start, q.end])).rows;
      const truth = await truthForDeals(db, rows.map((r) => r.id), weights, at);
      const deals = rows.map((r) => {
        const t = truth.get(r.id)!, now = Object.fromEntries(t.questions.map((x) => [x.key, x.status]));
        const fd = { id: r.id, amount: Number(r.amount), stage: r.stage, isClosed: false, isWon: false, truthScore: t.score, closePlanVerified: now.process === "verified" };
        // The rep's call, or the CRM stage's when they haven't made one. Never ours: this measures their forecast.
        return { id: r.id, name: r.name, owner: r.owner, amount: Number(r.amount), category: r.rep_category ?? crmCategory(fd, s.stages), now, ours: evidenceCategory(fd) };
      }).filter((d) => d.category === "commit" || d.category === "best_case");
      const ids = deals.map((d) => d.id);
      const read = (await db.query<{ calls: number; emails: number; first: Date | null }>(
        `SELECT (SELECT count(*)::int FROM calls WHERE deal_id = ANY($1::uuid[])) AS calls,
                (SELECT count(*)::int FROM activities WHERE deal_id = ANY($1::uuid[]) AND kind = 'email' AND evidence_read) AS emails,
                least((SELECT min(created_at) FROM calls), (SELECT min(created_at) FROM activities WHERE evidence_read)) AS first`, [ids])).rows[0]!;

      // What was confirmed on the day each deal closed, not what we learned afterwards.
      const closed = (await db.query<{ deal_id: string; won: boolean; closed_at: Date }>("SELECT deal_id, won, closed_at FROM deal_outcomes")).rows;
      const ev = (await db.query<{ deal_id: string; question_key: QuestionKey; status: EvidenceItem["status"]; occurred_at: Date }>(
        `SELECT e.deal_id, e.question_key, e.status, e.occurred_at FROM evidence e JOIN deal_outcomes o ON o.deal_id = e.deal_id
         WHERE e.occurred_at <= o.closed_at AND e.created_at <= o.closed_at + interval '1 day'`)).rows;
      const wins = winPatterns(closed.map((c) => ({ won: c.won, at: Object.fromEntries(computeTruthScore(ev.filter((e) => e.deal_id === c.deal_id)
        .map((e) => ({ questionKey: e.question_key, status: e.status, occurredAt: e.occurred_at })), weights, c.closed_at).questions.map((x) => [x.key, x.status])) })));
      return {
        quarter: { fiscalYear: q.fiscalYear, quarter: q.quarter }, ...forecastCheck(deals),
        read: { calls: read.calls, emails: read.emails, day: read.first ? Math.min(7, Math.floor((at.getTime() - new Date(read.first).getTime()) / DAY) + 1) : 0 }, wins,
      };
    }),
  );

  /** Deals to let go of, and the clean stops made this week. */
  app.get<{ Querystring: { scope?: string } }>("/stops", (req) =>
    inContext(req, async (db) => {
      const at = now(), team = req.query.scope === "team";
      const rows = (await db.query<{ id: string; name: string; owner: string; amount: string; let_go_at: Date | null; keep: boolean }>(
        `SELECT d.id, d.name, u.name AS owner, d.amount, d.let_go_at, coalesce(d.keep_until > $2::date, false) AS keep FROM deals d JOIN users u ON u.id = d.owner_id
         WHERE NOT d.is_closed AND (d.owner_id = app_user_id() OR ($1 AND d.owner_id IN (SELECT app_visible_user_ids()))) ORDER BY d.amount DESC`, [team, at])).rows;
      const intents = await intentForDeals(db, rows.map((r) => r.id), at);
      const stops = await stopsForDeals(db, rows.filter((r) => !r.let_go_at && !r.keep).map((r) => r.id), at, intents);
      const base = (r: (typeof rows)[number]) => ({ id: r.id, name: r.name, owner: r.owner, amount: Number(r.amount) });
      return {
        ask: rows.filter((r) => stops.has(r.id)).map((r) => ({ ...base(r), ...stops.get(r.id)! })),
        stopped: rows.filter((r) => r.let_go_at && new Date(r.let_go_at) >= weekStart(at)).map(base),
        // Let go, and then the buyer did something.
        back: rows.filter((r) => r.let_go_at && (intents.get(r.id)?.last ?? "") > new Date(r.let_go_at).toISOString()).map((r) => ({ ...base(r), what: intents.get(r.id)!.actions[0]?.text ?? "The buyer did something" })),
      };
    }),
  );

  /** The owner lets a deal go, keeps trying for two more weeks, or picks it back up. The CRM record stays as it is. */
  app.post<{ Params: { id: string } }>("/deals/:id/stop", (req, reply) =>
    inContext(req, async (db) => {
      const b = change.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid change" });
      const at = now(), what = b.data.do;
      const [set, args] = what === "let_go" ? ["let_go_at = $2, keep_until = NULL, rep_category = 'omit'", [at]] as const
        : what === "keep" ? ["keep_until = $2", [new Date(at.getTime() + 14 * DAY)]] as const : ["let_go_at = NULL, rep_category = NULL", []] as const;
      const r = await db.query(`UPDATE deals SET ${set} WHERE id = $1 AND owner_id = app_user_id() AND NOT is_closed AND let_go_at IS ${what === "pick_up" ? "NOT NULL" : "NULL"}`, [req.params.id, ...args]);
      if (!r.rowCount) return reply.code(404).send({ error: "Only the owner of an open deal can do this" });
      await audit(db, req.ctx, { actorType: "user", action: `deal.${what}`, entityType: "deal", entityId: req.params.id });
      return { ok: true };
    }),
  );
};
