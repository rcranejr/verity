import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { callGoal, seatsFor, buyerNow, sidesApart, buyerStepFor, whoToAsk, questionLabel, buildActions, dayKey, leaderTip, meetingBrief, QUESTION_KEYS, truthStreak, whatWouldItTake, zonedDayBounds, type QuestionKey, type TruthQuestion } from "@verity/core";
import { runwayFor, verifiedDays } from "../momentum.js";
import type pg from "pg";
import { audit, withContext, type Db, type RequestContext } from "@verity/db";
import { runSync, type Provider } from "@verity/crm";
import type { CrmConfig } from "./integrations.js";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { currentForecast, forecastContext } from "./forecast.js";
import { stopsForDeals } from "../stopping.js";
import { openClaims } from "./confirm.js";
import { closeLabelOf, openStages, pathsForDeals } from "../buyerPath.js";

const MEETING_MINUTES = 45;
const kfmt = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M` : `$${Math.round(n / 1000)}K`);
const FIELD_LABELS: Record<string, string> = { close_date: "Close date", stage: "Stage", amount: "Amount", next_step: "Next step" };

export const validZone = (tz: string | undefined) => {
  if (!tz) return "UTC";
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return "UTC"; }
};

async function planStatusByAccount(db: Db, accountIds: string[]) {
  return new Map((await db.query<{ account_id: string; status: "draft" | "ready" }>(
    "SELECT account_id, status FROM account_plans WHERE account_id = ANY($1::uuid[])", [accountIds],
  )).rows.map((r) => [r.account_id, r.status]));
}

/** Builds the brief for one meeting: goal, people, questions to ask, risks. */
export async function briefFor(db: Db, dealId: string, now: Date) {
  const deal = (await db.query<{ id: string; name: string; stage: string; amount: string; account_id: string | null; close_date: Date | null; next_step: string | null; is_closed: boolean; is_won: boolean; mine: boolean }>(
    "SELECT id, name, stage, amount, account_id, close_date, next_step, is_closed, is_won, owner_id = app_user_id() AS mine FROM deals WHERE id = $1", [dealId])).rows[0];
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
  const asked = deal.account_id ? (await db.query<{ title: string }>(
    "SELECT title FROM account_initiatives WHERE account_id = $1 AND asked_at IS NOT NULL AND status = 'ask'", [deal.account_id])).rows : [];
  for (const a of asked) brief.risks.push(`Ask about their initiative: ${a.title}`);
  const buyer = (await pathsForDeals(db, [{ id: deal.id, accountId: deal.account_id, isClosed: deal.is_closed, isWon: deal.is_won, statuses: Object.fromEntries(truth.questions.map((q) => [q.key, q.status])) }])).get(deal.id)!;
  return {
    leave: callGoal(brief.questions[0]?.key ?? null, deal.is_won), asking: buyer.path.steps.find((s) => s.key === buyer.path.current)?.question ?? null, seats: seatsFor(buyer.people, buyer.path.current),
    isClosed: deal.is_closed, mine: deal.mine,
    deal: { id: deal.id, name: deal.name, stage: deal.stage, amount: Number(deal.amount), closeDate: deal.close_date, nextStep: deal.next_step, accountId: deal.account_id, truthScore: truth.score },
    ...brief,
    // Heard from the buyer but never confirmed: the meeting is the easiest place to settle it.
    toConfirm: (await openClaims(db, deal.id)).slice(0, 5).map((c) => ({ label: questionLabel(c.questionKey), statement: c.statement, sentAt: c.sentAt })),
    people: stakeholders.map((s) => ({ name: s.name, title: s.title, role: s.confirmed_role, visionConfirmed: s.vision_confirmed })),
    steps,
    lastHeard: ev.filter((e) => e.quote).slice(0, 3).map((e) => ({ quote: e.quote, speaker: e.speaker, at: e.occurred_at })),
  };
}

const questionKey = z.enum(QUESTION_KEYS as [QuestionKey, ...QuestionKey[]]);
const moveOutcome = z.object({
  dealId: z.string().uuid().nullable().optional(), actionKind: z.string().min(1).max(40), questionKey: questionKey.nullable().optional(),
  outcome: z.enum(["answered", "not_yet", "new_risk"]), worth: z.number().min(0).max(1e10).optional(), note: z.string().max(1000).optional(),
});
const debrief = z.object({ outcome: z.enum(["yes", "not_yet", "new_risk"]), questionKey: questionKey.nullable().optional(), note: z.string().max(1000).optional() });

/** The rep's word that a buyer answered: saved as the rep's claim. It counts as verified only when the buyer's own words back it. */
async function recordClaim(db: Db, ctx: RequestContext, dealId: string, key: QuestionKey, summary: string, at: Date) {
  await db.query(
    `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, summary, occurred_at, created_by)
     VALUES ($1, $2, $3, 'claimed', 'rep_entry', $4, $5, $6, 'user')`,
    [ctx.tenantId, dealId, key, `user:${ctx.userId}`, summary, at]);
}

const basics = z.object({
  nextStep: z.string().trim().min(3).max(500).optional(), closeDate: z.string().date().optional(), category: z.enum(["commit", "best_case", "pipeline", "omit"]).optional(),
}).refine((x) => Object.values(x).some((v) => v !== undefined));
const decide = z.object({ ids: z.array(z.string().uuid()).min(1).max(100) });
const draftEdit = z.object({ subject: z.string().min(1).max(200).optional(), body: z.string().min(1).max(20_000).optional(), status: z.enum(["draft", "sent", "dismissed"]).optional() });

/** The owner's changes to their open deal, recorded for the CRM the same way as an approved update. Null when it isn't theirs or isn't open. */
export async function saveBasics(db: Db, ctx: RequestContext, dealId: string, b: z.infer<typeof basics>): Promise<string[] | null> {
  const deal = (await db.query<{ id: string; next_step: string | null; close_date: string | null; rep_category: string | null }>(
    "SELECT id, next_step, close_date::text AS close_date, rep_category FROM deals WHERE id = $1 AND owner_id = app_user_id() AND NOT is_closed FOR UPDATE", [dealId])).rows[0];
  if (!deal) return null;
  const changed: string[] = [];
  for (const [field, value, was] of [["next_step", b.nextStep, deal.next_step], ["close_date", b.closeDate, deal.close_date]] as const) {
    if (value === undefined || value === was) continue;
    await db.query(`UPDATE deals SET ${field} = $1, updated_at = now() WHERE id = $2`, [value, deal.id]);
    await db.query(
      `INSERT INTO crm_update_proposals (tenant_id, deal_id, field, current_value, proposed_value, reason, source_ref, quote, status, decided_by, decided_at)
       VALUES ($1, $2, $3, $4, $5, 'Changed by the deal owner in Selverity', $6, '', 'approved', app_user_id(), now())`,
      [ctx.tenantId, deal.id, field, was, value, `user:${ctx.userId}`]);
    changed.push(field);
  }
  if (b.category && b.category !== deal.rep_category) {
    await db.query("UPDATE deals SET rep_category = $1 WHERE id = $2", [b.category, deal.id]);
    changed.push("category");
  }
  if (changed.length) await audit(db, ctx, { actorType: "user", action: "deal.update", entityType: "deal", entityId: deal.id, details: { changed } });
  return changed;
}

/** After a rep approves CRM updates, write them to the CRM right away instead of waiting for the next scheduled sync. */
export async function writeBackNow(pool: pg.Pool, crm: CrmConfig | undefined, ctx: RequestContext) {
  if (!crm) return;
  const target = await withContext(pool, ctx, async (db) => {
    const c = (await db.query<{ provider: Provider }>("SELECT provider FROM crm_connections WHERE status IN ('connected','error') AND encrypted_tokens IS NOT NULL LIMIT 1")).rows[0];
    const sys = (await db.query<{ id: string }>("SELECT id FROM users WHERE is_system AND active LIMIT 1")).rows[0];
    return c && sys ? { provider: c.provider, systemUserId: sys.id } : null;
  });
  if (target) await runSync(pool, { tenantId: ctx.tenantId, ...target }, crm.deps, "manual");
}

/** The rep's home screen for one person: also used by the morning digest. */
export async function todayFor(db: Db, userId: string, at: Date, tz: string) {
  const day = zonedDayBounds(at, tz);
  const me = (await db.query<{ name: string; role: string }>("SELECT name, role FROM users WHERE id = app_user_id()")).rows[0]!;
  const f = await currentForecast(db, at);
  const ctx = await forecastContext(db, userId, f, at);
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

  // A deal that was let go, or that it's time to let go, isn't a move for today.
  const resting = new Set((await db.query<{ id: string }>("SELECT id FROM deals WHERE owner_id = app_user_id() AND let_go_at IS NOT NULL")).rows.map((r) => r.id));
  const keeping = new Set((await db.query<{ id: string }>("SELECT id FROM deals WHERE owner_id = app_user_id() AND keep_until > $1::date", [at])).rows.map((r) => r.id));
  for (const [id, s] of await stopsForDeals(db, open.map((d) => d.id), at)) if (s.advice === "let_go" && !keeping.has(id)) resting.add(id);

  const actions = buildActions({
    now: at,
    deals: open.filter((d) => !resting.has(d.id)).map((d) => {
      const m = meta.get(d.id)!;
      return {
        id: d.id, name: d.name, amount: d.amount, closeDate: m.close_date ? new Date(m.close_date).toISOString().slice(0, 10) : null,
        repCategory: d.repCategory, evidenceCategory: d.evidenceCategory,
        questions: truth.get(d.id)!.questions.map((q) => ({ key: q.key as QuestionKey, status: q.status, value: q.value })),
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
  const debriefs = new Map((await db.query<{ activity_id: string; outcome: string }>(
    "SELECT activity_id, outcome FROM meeting_debriefs WHERE activity_id = ANY($1::uuid[])", [meetings.map((m) => m.id)])).rows.map((r) => [r.activity_id, r.outcome]));
  const withGoals = [];
  for (const m of meetings) {
    const b = m.deal_id ? await briefFor(db, m.deal_id, at) : null;
    const ended = new Date(m.occurred_at).getTime() + MEETING_MINUTES * 60_000 <= at.getTime();
    const top = b?.questions[0];
    withGoals.push({ id: m.id, title: m.subject ?? "Meeting", at: m.occurred_at, dealId: m.deal_id, dealName: m.deal_name, amount: m.amount ? Number(m.amount) : null,
      goal: b?.goal ?? null, questionCount: b?.questions.length ?? 0,
      ended, debrief: debriefs.get(m.id) ?? null, debriefKey: top?.key ?? null,
      debriefQuestion: top ? `Did the buyer answer "${top.label}"?` : "Did you get a next step with a date?" });
  }

  // Momentum: moves already logged today, the proof streak, next quarter's runway, the leader tip and the end-of-day wrap.
  const logged = (await db.query<{ deal_id: string | null; action_kind: string; question_key: string | null; outcome: string; worth: string }>(
    "SELECT deal_id, action_kind, question_key, outcome, worth FROM move_outcomes WHERE user_id = app_user_id() AND created_at >= $1 AND created_at < $2",
    [day.start, day.end])).rows;
  const moveKey = (a: { kind?: string; action_kind?: string; dealId?: string | null; deal_id?: string | null; questionKey?: string | null; question_key?: string | null }) =>
    `${a.kind ?? a.action_kind}|${a.dealId ?? a.deal_id ?? ""}|${a.questionKey ?? a.question_key ?? ""}`;
  const done = new Map(logged.map((l) => [moveKey(l), l.outcome]));
  const movedToday = logged.filter((l) => l.outcome === "answered").reduce((a, l) => a + Number(l.worth), 0);
  const streak = truthStreak(await verifiedDays(db, userId, at, tz), dayKey(at, tz));
  const runway = await runwayFor(db, userId, at);

  const speakers = new Map((await db.query<{ deal_id: string; n: number }>(
    "SELECT deal_id, count(DISTINCT speaker)::int AS n FROM evidence WHERE deal_id = ANY($1::uuid[]) AND speaker IS NOT NULL AND status <> 'claimed' GROUP BY deal_id",
    [open.map((d) => d.id)])).rows.map((r) => [r.deal_id, r.n]));
  const unmet = new Map((await db.query<{ account_id: string; who: string }>(
    `SELECT p.account_id, s.name || ', ' || s.title AS who FROM plan_stakeholders s JOIN account_plans p ON p.id = s.plan_id
     WHERE s.confirmed_role IS NULL AND s.title ILIKE '%joined%' AND p.account_id = ANY($1::uuid[])`,
    [[...meta.values()].map((m) => m.account_id).filter((x): x is string => !!x)])).rows.map((r) => [r.account_id, r.who]));
  const lastTouch = new Map((await db.query<{ deal_id: string; at: Date }>(
    "SELECT deal_id, max(occurred_at) AS at FROM activities WHERE deal_id = ANY($1::uuid[]) AND occurred_at <= $2 GROUP BY deal_id",
    [open.map((d) => d.id), at])).rows.map((r) => [r.deal_id, new Date(r.at)]));
  const quiet = (id: string) => { const t = lastTouch.get(id); return t ? Math.floor((at.getTime() - t.getTime()) / 86_400_000) : 99; };
  const tip = leaderTip({ deals: open.map((d) => ({
    name: d.name, amount: d.amount, repCategory: d.repCategory, buyerVoices: speakers.get(d.id) ?? 0,
    unmetExecutive: unmet.get(meta.get(d.id)!.account_id ?? "") ?? null, quietDays: quiet(d.id),
  })) });
  const forecastDeals = open.filter((d) => d.repCategory === "commit" || d.repCategory === "best_case");
  const slipped = forecastDeals.map((d) => ({ name: d.name, days: quiet(d.id) })).filter((d) => d.days >= 7).sort((a, b) => b.days - a.days)[0] ?? null;
  const take = open.filter((d) => d.evidenceCategory !== "commit" && d.repCategory !== "omit")
    .sort((a, b) => b.amount - a.amount)
    .map((d) => whatWouldItTake({ id: d.id, name: d.name, amount: d.amount, evidenceCategory: d.evidenceCategory,
      questions: truth.get(d.id)!.questions.map((q) => ({ key: q.key as QuestionKey, status: q.status, value: q.value })) }));
  const visionCount = forecastDeals.filter((d) => truth.get(d.id)!.questions.find((q) => q.key === "why_change")?.status === "verified").length;
  const closingSoon = open.filter((d) => { const c = meta.get(d.id)!.close_date; return c && new Date(c).getTime() - at.getTime() <= 30 * 86_400_000; }).length;
  const withDone = actions.map((a) => ({ ...a, done: done.get(moveKey(a)) ?? null }));
  // Three moves with a buyer come first. The forecast call, recaps and CRM fields are paperwork and wait in one list.
  const buyerMoves = withDone.filter((a) => a.kind === "close_gap" || a.kind === "re_engage").slice(0, 3);
  const paths = await pathsForDeals(db, [...new Set(buyerMoves.map((a) => a.dealId))].filter((x): x is string => !!x).map((id) => ({
    id, accountId: meta.get(id)!.account_id, isClosed: false, isWon: false, statuses: Object.fromEntries(truth.get(id)!.questions.map((q) => [q.key, q.status])) })));
  /** Who to help on a move, and the question that person is working through. */
  const buyerOf = (a: { dealId: string | null; questionKey: string | null }) => {
    const p = a.dealId ? paths.get(a.dealId) : undefined;
    if (!p) return null;
    const who = whoToAsk(p.people, a.questionKey), step = buyerStepFor(a.questionKey);
    return { name: who?.name ?? null, question: step?.question ?? null, changed: !!step && truth.get(a.dealId!)!.questions.find((q) => q.key === a.questionKey)?.status === "at_risk",
      matters: who?.matters?.text ?? null, mattersConfirmed: who?.matters?.confirmed ?? false };
  };
  const stages = await openStages(db);
  /** Where our call or stage is ahead of this buyer. */
  const apartOf = (id: string | null) => {
    const p = id ? paths.get(id) : undefined, d = open.find((x) => x.id === id), c = id ? meta.get(id)?.close_date : null;
    return p && d ? sidesApart({ call: d.repCategory ?? null, stage: d.stage, stages, closeLabel: closeLabelOf(c ? new Date(c).toISOString().slice(0, 10) : null) }, buyerNow(p)) : null;
  };
  const nextUp = withDone.find((a) => !a.done);
  const evidenceBacked = Math.max(f.evidence.commit - ctx.closedWon, 0);

  return {
    name: me.name, dateLabel: day.label, timeZone: tz,
    actions: buyerMoves.map((a) => ({ ...a, buyer: buyerOf(a), apart: apartOf(a.dealId) })), alsoToday: withDone.filter((a) => a.kind === "submit_forecast" || a.kind === "plan").slice(0, 4),
    meetings: withGoals,
    momentum: {
      dial: { quota: ctx.quota, closedWon: ctx.closedWon, evidenceBacked, toGo: ctx.quota === null ? null : Math.max(ctx.quota - ctx.closedWon - evidenceBacked, 0) },
      movedToday, streak, runway, tip, take,
      fourVs: {
        value: `${kfmt(evidenceBacked)} backed`,
        vision: `${visionCount} of ${forecastDeals.length} in their words`,
        velocity: `${closingSoon} closing in 30 days`,
        volume: runway ? `${runway.meetingsThisWeek} of ${runway.weeklyGoal} meetings` : `${open.length} open deals`,
      },
      wrap: {
        moved: movedToday > 0 ? `${kfmt(movedToday)} of evidence across ${new Set(logged.filter((l) => l.outcome === "answered").map((l) => l.deal_id)).size} deal(s)` : null,
        slipped: slipped ? `${slipped.name}, no buyer contact in ${slipped.days} days` : null,
        tomorrow: nextUp ? `${nextUp.title} (${nextUp.context})` : null,
      },
    },
    quarter: {
      quota: ctx.quota, closedWon: ctx.closedWon, evidenceBacked: Math.max(f.evidence.commit - ctx.closedWon, 0),
      coverage: ctx.volume.coverage, checkpoint: f.checkpoint, submitted,
      called: ctx.closedWon + open.filter((d) => d.repCategory === "commit").reduce((a, d) => a + d.amount, 0),
    },
    crmUpdates: proposals.map((p) => ({ id: p.id, dealId: p.deal_id, dealName: p.deal_name, field: p.field, fieldLabel: FIELD_LABELS[p.field], current: p.current_value,
      proposed: p.proposed_value, reason: p.reason, quote: p.quote, speaker: p.speaker, sourceRef: p.source_ref })),
    followUps: followUps.map((x) => ({ id: x.id, dealName: x.deal_name, meetingTitle: x.meeting_title, subject: x.subject })),
  };
}

export const todayRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date; pool?: pg.Pool; crm?: CrmConfig }> = async (app, { inContext, now, pool, crm }) => {
  /** The rep's home screen. `tz` is the browser's time zone, so "today" means the rep's today. */
  app.get<{ Querystring: { tz?: string } }>("/today", (req) =>
    inContext(req, (db) => todayFor(db, req.ctx.userId, now(), validZone(req.query.tz))),
  );

  /**
   * The owner changes their open deal's next step, close date or forecast category. The first two also go to the CRM,
   * recorded the same way as an approved update.
   */
  app.put<{ Params: { id: string } }>("/deals/:id/basics", async (req, reply) => {
    const result = await inContext(req, async (db) => {
      const b = basics.safeParse(req.body);
      if (!b.success || !z.string().uuid().safeParse(req.params.id).success) return reply.code(400).send({ error: "Choose at least one thing to change" });
      const changed = await saveBasics(db, req.ctx, req.params.id, b.data);
      if (!changed) return reply.code(404).send({ error: "Open deal not found, or it isn't yours" });
      return { changed };
    });
    if (result && "changed" in result && result.changed.some((c) => c !== "category")) void writeBackNow(pool!, crm, req.ctx).catch((e) => req.log.error(e));
    return result;
  });

  /** Approve CRM updates: the deal changes in Selverity now, and the CRM sync writes it back. Only the deal's owner can approve. */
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

  /** One-tap outcome on a Today move. "They answered" also saves the rep's claim on the deal. */
  app.post("/moves/outcome", (req, reply) =>
    inContext(req, async (db) => {
      const b = moveOutcome.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid outcome" });
      const at = now();
      if (b.data.dealId) {
        const mine = (await db.query("SELECT 1 FROM deals WHERE id = $1 AND owner_id = app_user_id()", [b.data.dealId])).rowCount;
        if (!mine) return reply.code(404).send({ error: "Deal not found, or it isn't yours" });
      }
      const row = (await db.query<{ id: string }>(
        `INSERT INTO move_outcomes (tenant_id, user_id, deal_id, action_kind, question_key, outcome, worth, note, created_at)
         VALUES ($1, app_user_id(), $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [req.ctx.tenantId, b.data.dealId ?? null, b.data.actionKind, b.data.questionKey ?? null, b.data.outcome, b.data.outcome === "answered" ? b.data.worth ?? 0 : 0, b.data.note ?? null, at])).rows[0]!;
      if (b.data.outcome === "answered" && b.data.dealId && b.data.questionKey) {
        await recordClaim(db, req.ctx, b.data.dealId, b.data.questionKey, b.data.note?.trim() || "Rep logged that the buyer answered. Waiting for the buyer's own words.", at);
      }
      await audit(db, req.ctx, { actorType: "user", action: "move.outcome", entityType: "move_outcome", entityId: row.id, details: { ...b.data } });
      return reply.code(201).send({ id: row.id });
    }),
  );

  /** The 3-tap debrief after a meeting. Once per meeting, by the meeting's owner. */
  app.post<{ Params: { id: string } }>("/meetings/:id/debrief", (req, reply) =>
    inContext(req, async (db) => {
      const b = debrief.safeParse(req.body);
      if (!b.success || !z.string().uuid().safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid debrief" });
      const m = (await db.query<{ id: string; deal_id: string | null }>(
        "SELECT id, deal_id FROM activities WHERE id = $1 AND kind = 'meeting' AND owner_id = app_user_id()", [req.params.id])).rows[0];
      if (!m) return reply.code(404).send({ error: "Meeting not found, or it isn't yours" });
      const at = now();
      try {
        await db.query(
          "INSERT INTO meeting_debriefs (tenant_id, activity_id, user_id, question_key, outcome, note) VALUES ($1, $2, app_user_id(), $3, $4, $5)",
          [req.ctx.tenantId, m.id, b.data.questionKey ?? null, b.data.outcome, b.data.note ?? null]);
      } catch (err) {
        if ((err as { code?: string }).code === "23505") return reply.code(409).send({ error: "This meeting already has a debrief" });
        throw err;
      }
      if (b.data.outcome === "yes" && m.deal_id && b.data.questionKey) {
        await recordClaim(db, req.ctx, m.deal_id, b.data.questionKey, "Rep's meeting debrief: the buyer answered. Waiting for the buyer's own words.", at);
      }
      await audit(db, req.ctx, { actorType: "user", action: "meeting.debrief", entityType: "activity", entityId: m.id, details: { ...b.data } });
      return reply.code(201).send({ ok: true });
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

  /** Edit a recap draft, or mark it sent or dismissed. Selverity doesn't send email itself; the rep sends it from their own mail. */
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
