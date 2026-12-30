import { LEADER_ROLES } from "@verity/core";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  callAccuracy, checkTeamCall, computeVolume, fiscalQuarterOf, quarterBounds, crmCategory, crmForecast, evidenceCategory, evidenceForecast, median, openCheckpoint,
  type FiscalQuarter, type ForecastDeal, type ForecastNumbers, type StageConfig,
} from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";

interface Settings { fiscal_year_start_month: number; forecast_checkpoints: number[]; stages: StageConfig[]; commit_gap_note_threshold: string }
interface Person { id: string; name: string; role: string; manager_id: string | null }
interface Sub { user_id: string; scope: "self" | "team"; checkpoint_week: number; worst_case: string; commit_amount: string; best_case: string; note: string | null; submitted_at: Date; per_rep_commits: Record<string, number> | null; crm_numbers: ForecastNumbers; evidence_numbers: ForecastNumbers }

const ACTIVITY_WINDOW_DAYS = 14;
const MANAGER_ROLES: string[] = LEADER_ROLES;
const zero = (): ForecastNumbers => ({ worst: 0, commit: 0, best: 0 });
const add = (a: ForecastNumbers, b: ForecastNumbers): ForecastNumbers => ({ worst: a.worst + b.worst, commit: a.commit + b.commit, best: a.best + b.best });
const nums = (s: Sub): ForecastNumbers => ({ worst: Number(s.worst_case), commit: Number(s.commit_amount), best: Number(s.best_case) });

/**
 * Call accuracy: each person's final call in each of the last 4 quarters against what actually closed
 * for the people under them (or just themselves, for a rep).
 */
export async function loadAccuracy(db: Db, userIds: string[], ownerIds: string[], quarter: FiscalQuarter, fyStartMonth: number) {
  const firstPast = quarterBounds(quarter.fiscalYear - 1, quarter.quarter, fyStartMonth);
  const pastCalls = (await db.query<{ user_id: string; scope: string; fiscal_year: number; fiscal_quarter: number; commit_amount: string }>(
    `SELECT DISTINCT ON (user_id, scope, fiscal_year, fiscal_quarter) user_id, scope, fiscal_year, fiscal_quarter, commit_amount
     FROM forecast_submissions WHERE user_id = ANY($1::uuid[]) AND (fiscal_year, fiscal_quarter) <> ($2, $3)
       AND (fiscal_year, fiscal_quarter) >= ($4, $5)
     ORDER BY user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week DESC`,
    [userIds, quarter.fiscalYear, quarter.quarter, firstPast.fiscalYear, firstPast.quarter],
  )).rows;
  const pastWins = (await db.query<{ owner_id: string; amount: string; close_date: Date }>(
    "SELECT owner_id, amount, close_date FROM deals WHERE owner_id = ANY($1::uuid[]) AND is_won AND close_date >= $2 AND close_date < $3",
    [ownerIds, firstPast.start, quarter.start],
  )).rows.map((w) => ({ ...w, q: fiscalQuarterOf(new Date(w.close_date), fyStartMonth) }));
  return (id: string, scope: string, ids: string[]) => callAccuracy(
    pastCalls.filter((c) => c.user_id === id && c.scope === scope)
      .map((c) => ({ call: Number(c.commit_amount), actual: pastWins
        .filter((w) => ids.includes(w.owner_id) && w.q.fiscalYear === c.fiscal_year && w.q.quarter === c.fiscal_quarter)
        .reduce((a, w) => a + Number(w.amount), 0) })),
  );
}

export class TeamForecastError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/**
 * The roll-up for one manager: a row per direct report (a rep, or a manager with their whole team),
 * each with their own call, the CRM view, the evidence view, quota and Volume.
 * Row-level security limits everything to people the signed-in user may see.
 */
export async function teamForecast(db: Db, meId: string, managerId: string | undefined, now: Date) {
  const s = (await db.query<Settings>("SELECT fiscal_year_start_month, forecast_checkpoints, stages, commit_gap_note_threshold FROM tenant_settings")).rows[0]!;
  const { quarter, checkpoint } = openCheckpoint(now, s.fiscal_year_start_month, s.forecast_checkpoints);
  const people = (await db.query<Person>(
    "SELECT id, name, role, manager_id FROM users WHERE active AND NOT is_system AND id IN (SELECT app_visible_user_ids())",
  )).rows;
  const me = people.find((p) => p.id === meId);
  if (!me || !MANAGER_ROLES.includes(me.role)) throw new TeamForecastError(403, "The team forecast is for managers");
  const childrenOf = (id: string) => people.filter((p) => p.manager_id === id);
  // Admins and RevOps have no team of their own, so they open on the company's: whoever leads sales at the top.
  const lead = () => ["cro", "vp", "manager"].flatMap((r) => people.filter((p) => p.role === r && childrenOf(p.id).length)
    .sort((a, b) => Number(!!a.manager_id) - Number(!!b.manager_id) || childrenOf(b.id).length - childrenOf(a.id).length))[0];
  const target = managerId ? people.find((p) => p.id === managerId) : ["revops", "admin"].includes(me.role) && !childrenOf(meId).length ? lead() ?? me : me;
  if (!target) throw new TeamForecastError(404, "Person not found");
  const directs = childrenOf(target.id);
  if (!directs.length) throw new TeamForecastError(404, target.id === meId ? "Nobody reports to you yet, so there is no team forecast to show. An admin can set who reports to whom." : `No one reports to ${target.name}`);
  const subtree = (id: string): string[] => [id, ...childrenOf(id).flatMap((c) => subtree(c.id))];
  const allIds = directs.flatMap((d) => subtree(d.id));

  const rows = (await db.query(
    `SELECT id, name, owner_id, amount, stage, is_closed, is_won, rep_category FROM deals
     WHERE owner_id = ANY($1::uuid[]) AND close_date >= $2 AND close_date < $3`, [allIds, quarter.start, quarter.end],
  )).rows;
  const truth = await truthForDeals(db, rows.map((r) => r.id), await loadWeights(db), now);
  const since = new Date(now.getTime() - ACTIVITY_WINDOW_DAYS * 86_400_000);
  const actByDeal = new Map((await db.query<{ deal_id: string; n: number }>(
    "SELECT deal_id, count(*)::int AS n FROM activities WHERE deal_id = ANY($1::uuid[]) AND occurred_at > $2 AND occurred_at <= $3 GROUP BY deal_id",
    [rows.map((r) => r.id), since, now],
  )).rows.map((r) => [r.deal_id, r.n]));
  const actByOwner = new Map((await db.query<{ owner_id: string; n: number }>(
    "SELECT owner_id, count(*)::int AS n FROM activities WHERE owner_id = ANY($1::uuid[]) AND occurred_at > $2 AND occurred_at <= $3 GROUP BY owner_id",
    [allIds, since, now],
  )).rows.map((r) => [r.owner_id, r.n]));
  const quotaOf = new Map((await db.query<{ user_id: string; amount: string }>(
    "SELECT user_id, amount FROM quotas WHERE fiscal_year = $1 AND fiscal_quarter = $2", [quarter.fiscalYear, quarter.quarter],
  )).rows.map((r) => [r.user_id, Number(r.amount)]));
  const subs = (await db.query<Sub>(
    `SELECT user_id, scope, checkpoint_week, worst_case, commit_amount, best_case, note, submitted_at, per_rep_commits, crm_numbers, evidence_numbers FROM forecast_submissions
     WHERE fiscal_year = $1 AND fiscal_quarter = $2 AND user_id = ANY($3::uuid[]) ORDER BY checkpoint_week`,
    [quarter.fiscalYear, quarter.quarter, [target.id, ...directs.map((d) => d.id)]],
  )).rows;
  const nameOf = new Map(people.map((p) => [p.id, p.name]));

  const accuracyFor = await loadAccuracy(db, directs.map((d) => d.id), allIds, quarter, s.fiscal_year_start_month);

  const deals = rows.map((r) => {
    const t = truth.get(r.id)!;
    const d: ForecastDeal = {
      id: r.id, amount: Number(r.amount), stage: r.stage, isClosed: r.is_closed, isWon: r.is_won,
      truthScore: t.score, closePlanVerified: t.questions.find((q) => q.key === "process")?.status === "verified",
    };
    return {
      ...d, name: r.name as string, ownerId: r.owner_id as string, ownerName: nameOf.get(r.owner_id) ?? "",
      repCategory: r.rep_category ?? (r.is_closed ? (r.is_won ? "closed" : "omit") : null),
      crmCategory: crmCategory(d, s.stages), evidenceCategory: evidenceCategory(d), recentActivities: actByDeal.get(r.id) ?? 0,
    };
  });

  const quotaFor = (id: string): number | null => {
    if (quotaOf.has(id)) return quotaOf.get(id)!;
    const kids = childrenOf(id).map((c) => quotaFor(c.id)).filter((q): q is number => q !== null);
    return kids.length ? kids.reduce((a, b) => a + b, 0) : null;
  };
  const openCount = (ids: string[]) => deals.filter((d) => ids.includes(d.ownerId) && !d.isClosed).length;
  const teamMedian = median(directs.map((d) => openCount(subtree(d.id))));

  const reports = directs.map((p) => {
    const ids = subtree(p.id);
    const mine = deals.filter((d) => ids.includes(d.ownerId));
    const isManager = childrenOf(p.id).length > 0;
    const history = subs.filter((x) => x.user_id === p.id && x.scope === (isManager ? "team" : "self"))
      .map((x) => ({ week: x.checkpoint_week, ...nums(x), note: x.note, submittedAt: x.submitted_at, crm: x.crm_numbers, evidence: x.evidence_numbers }));
    const current = history.find((h) => h.week === checkpoint) ?? null;
    const latest = history[history.length - 1] ?? null;
    const closedWon = mine.filter((d) => d.isClosed && d.isWon).reduce((a, d) => a + d.amount, 0);
    const quota = quotaFor(p.id);
    const volume = computeVolume({
      quota, closedWon, teamMedianDealCount: teamMedian, windowDays: ACTIVITY_WINDOW_DAYS,
      openDeals: mine.filter((d) => !d.isClosed).map((d) => ({ amount: d.amount, recentActivities: d.recentActivities })),
    });
    return {
      user: { id: p.id, name: p.name, role: p.role }, isManager, history, call: current,
      latestCall: latest, crm: crmForecast(mine, s.stages), evidence: evidenceForecast(mine),
      closedWon, quota, volume, accuracy: accuracyFor(p.id, isManager ? "team" : "self", ids), activities: ids.reduce((a, id) => a + (actByOwner.get(id) ?? 0), 0),
    };
  });

  const callOrLatest = (r: (typeof reports)[number]) => r.call ?? r.latestCall;
  const totals = {
    repCalls: reports.reduce((a, r) => (r.call ? add(a, r.call) : a), zero()),
    submitted: reports.filter((r) => r.call).length,
    teamCommitTotal: reports.reduce((a, r) => a + (callOrLatest(r)?.commit ?? 0), 0),
    crm: crmForecast(deals, s.stages),
    evidence: evidenceForecast(deals),
    closedWon: deals.filter((d) => d.isClosed && d.isWon).reduce((a, d) => a + d.amount, 0),
    quota: quotaFor(target.id),
  };
  const myCalls = subs.filter((x) => x.user_id === target.id && x.scope === "team")
    .map((x) => ({ week: x.checkpoint_week, ...nums(x), note: x.note, submittedAt: x.submitted_at, perRep: x.per_rep_commits, crm: x.crm_numbers, evidence: x.evidence_numbers }));
  const rollsUpTo = target.manager_id
    ? (await db.query<{ name: string }>("SELECT name FROM users WHERE id = $1", [target.manager_id])).rows[0]?.name ?? null : null;
  const atRisk = deals
    .filter((d) => d.repCategory === "commit" && d.evidenceCategory !== "commit")
    .sort((a, b) => b.amount - a.amount)
    .map((d) => ({ id: d.id, name: d.name, ownerName: d.ownerName, amount: d.amount, truthScore: d.truthScore, evidenceCategory: d.evidenceCategory, crmCategory: d.crmCategory, recentActivities: d.recentActivities }));

  return {
    quarter, checkpoint, noteThreshold: Number(s.commit_gap_note_threshold), activityWindowDays: ACTIVITY_WINDOW_DAYS,
    manager: { id: target.id, name: target.name, role: target.role }, rollsUpTo, isMe: target.id === meId,
    canSubmit: target.id === meId && ["manager", "vp", "cro"].includes(me.role) && !myCalls.some((c) => c.week === checkpoint),
    reports, totals, myCalls, atRisk, deals,
  };
}

const teamCall = z.object({
  worst: z.number().nonnegative(), commit: z.number().nonnegative(), best: z.number().nonnegative(),
  perRep: z.record(z.string().uuid(), z.number().nonnegative()).optional(),
  note: z.string().max(2000).optional(),
});

export const teamForecastRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  app.get<{ Querystring: { managerId?: string } }>("/forecast/team", (req, reply) =>
    inContext(req, async (db) => {
      const managerId = req.query.managerId;
      if (managerId && !z.string().uuid().safeParse(managerId).success) return reply.code(400).send({ error: "Invalid person" });
      try {
        const t = await teamForecast(db, req.ctx.userId, managerId, now());
        const { deals: _deals, ...rest } = t;
        return rest;
      } catch (e) {
        if (e instanceof TeamForecastError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
    }),
  );

  /** A manager's (or VP's) call for their whole team at the open checkpoint. Locked once submitted. */
  app.post("/forecast/team-submissions", (req, reply) =>
    inContext(req, async (db) => {
      const body = teamCall.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: "Invalid forecast", details: body.error.issues });
      let t;
      try { t = await teamForecast(db, req.ctx.userId, undefined, now()); } catch (e) {
        if (e instanceof TeamForecastError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
      if (!["manager", "vp", "cro"].includes((await db.query("SELECT role FROM users WHERE id = app_user_id()")).rows[0]?.role)) {
        return reply.code(403).send({ error: "Only managers and VPs submit a team call" });
      }
      const directIds = new Set(t.reports.map((r) => r.user.id));
      if (body.data.perRep && Object.keys(body.data.perRep).some((id) => !directIds.has(id))) {
        return reply.code(400).send({ error: "Per-person calls can only be for your direct reports" });
      }
      const call = { worst: body.data.worst, commit: body.data.commit, best: body.data.best };
      const check = checkTeamCall(call, body.data.perRep, t.totals.teamCommitTotal, t.totals.evidence.commit, body.data.note, t.noteThreshold);
      if (!check.ok) return reply.code(422).send({ error: "Team call can't be submitted yet", problems: check.problems });
      try {
        const row = (await db.query(
          `INSERT INTO forecast_submissions (tenant_id, user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week,
             worst_case, commit_amount, best_case, crm_numbers, evidence_numbers, per_rep_commits, note, deal_snapshot)
           VALUES ($1, app_user_id(), 'team', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id, submitted_at`,
          [req.ctx.tenantId, t.quarter.fiscalYear, t.quarter.quarter, t.checkpoint, call.worst, call.commit, call.best,
           JSON.stringify(t.totals.crm), JSON.stringify(t.totals.evidence), body.data.perRep ? JSON.stringify(body.data.perRep) : null,
           body.data.note ?? null, JSON.stringify(t.deals)],
        )).rows[0];
        await audit(db, req.ctx, { actorType: "user", action: "forecast.team_submit", entityType: "forecast_submission", entityId: row.id,
          details: { ...call, checkpoint: t.checkpoint, aboveTeamBy: Math.max(call.commit - t.totals.teamCommitTotal, 0) } });
        return reply.code(201).send({ id: row.id, checkpoint: t.checkpoint, submittedAt: row.submitted_at });
      } catch (err) {
        if ((err as { code?: string }).code === "23505") return reply.code(409).send({ error: "This checkpoint is already submitted and locked" });
        throw err;
      }
    }),
  );
};
