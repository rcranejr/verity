import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { accountCockpit, leaderTip, type QuestionKey } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { canSetWebsite, loadPlan } from "./accounts.js";

const uuid = z.string().uuid();
const DAY = 86_400_000;
const step = z.object({ text: z.string().min(1).max(500), owners: z.string().max(300).nullable().optional(), dueDate: z.string().date().nullable().optional() });
const stepEdit = z.object({
  status: z.enum(["done", "in_progress", "proposed", "planned"]).optional(),
  dueDate: z.string().date().nullable().optional(),
  buyerAgreed: z.boolean().optional(),
  changedBy: z.string().max(200).nullable().optional(), // set when the buyer made the change
});

/** Can this person change the account's shared plans? The owner, anyone on the account team, and leaders. */
export async function canEdit(db: Db, accountId: string) {
  return (await db.query(
    `SELECT 1 FROM accounts a WHERE a.id = $1 AND (
       a.owner_id = app_user_id()
       OR EXISTS (SELECT 1 FROM account_team t WHERE t.account_id = a.id AND t.user_id = app_user_id())
       OR app_user_role() IN ('manager','vp','cro','cco','revops','admin'))`, [accountId])).rowCount! > 0;
}

/** Everything the cockpit shows for one account. Works with or without a plan: an account with no plan still has deals, evidence and signals. */
export async function buildCockpit(db: Db, accountId: string, at: Date) {
  const p = await loadPlan(db, accountId);
  if (!p) return null;
  const plan = p.plan ?? null;
  const open = p.deals.filter((d: { is_closed: boolean }) => !d.is_closed);
  const main = open[0] ?? null;
  const dealRow = main ? (await db.query<{ rep_category: string | null; close_date: Date | null }>(
    "SELECT rep_category, close_date FROM deals WHERE id = $1", [main.id])).rows[0] : null;
  const evidence = main ? (await db.query<{ question_key: QuestionKey; status: "verified" | "claimed" | "contradicted"; occurred_at: Date; speaker: string | null; quote: string | null; source_type: string }>(
    "SELECT question_key, status, occurred_at, speaker, quote, source_type FROM evidence WHERE deal_id = $1 ORDER BY occurred_at", [main.id])).rows : [];
  const voices = new Map<string, number>();
  for (const e of evidence) if (e.speaker && e.source_type !== "rep_entry") voices.set(e.speaker.toLowerCase(), (voices.get(e.speaker.toLowerCase()) ?? 0) + 1);
  const [steps, space, initiatives, signals] = await Promise.all([
    db.query("SELECT id, status, buyer_agreed FROM mutual_plan_steps WHERE account_id = $1", [p.account.id]),
    db.query<{ business_unit: string; unit_note: string | null; product: string; status: string; amount: string }>(
      "SELECT business_unit, unit_note, product, status, amount FROM white_space WHERE account_id = $1 AND (status IN ('owned', 'in_pipeline') OR profile_id IS NOT DISTINCT FROM (SELECT profile_id FROM white_space WHERE account_id = $1 AND profile_id = $2 LIMIT 1)) ORDER BY business_unit, product",
      // Once a plan has white space for a line of business, that's the one shown. Until then it's whatever was mapped before.
      [p.account.id, plan?.profile_id ?? null]),
    db.query("SELECT id, title, outside_quote, outside_source, inside_quote, inside_source, status, asked_at FROM account_initiatives WHERE account_id = $1 ORDER BY created_at", [p.account.id]),
    db.query<{ source: string; headline: string; occurred_at: Date }>(
      "SELECT source, headline, occurred_at FROM account_signals WHERE account_id = $1 AND dismissed_by IS NULL AND occurred_at > $2 ORDER BY occurred_at", [p.account.id, new Date(at.getTime() - 60 * DAY)]),
  ]);
  const annual = p.valueItems.filter((v: { kind: string }) => v.kind === "annual");
  const annualValue = annual.reduce((a: number, v: { amount: number }) => a + v.amount, 0);
  const confirmed = annual.filter((v: { buyer_confirmed: boolean }) => v.buyer_confirmed).reduce((a: number, v: { amount: number }) => a + v.amount, 0);
  const cockpit = accountCockpit({
    accountName: p.account.name,
    deal: main ? { id: main.id, name: main.name, amount: main.amount, closeDate: dealRow?.close_date ? new Date(dealRow.close_date).toISOString().slice(0, 10) : null, repCategory: dealRow?.rep_category ?? null } : null,
    evidence: evidence.map((e) => ({ questionKey: e.question_key, status: e.status, occurredAt: new Date(e.occurred_at) })),
    priorityText: plan?.priority_text ?? null, prioritySource: plan?.priority_source ?? null,
    annualValue, valueConfirmedShare: annualValue ? confirmed / annualValue : 0,
    hasSnapshot: Array.isArray(plan?.snapshot) && plan.snapshot.length > 0,
    stakeholders: p.stakeholders.map((s: { name: string; title: string | null; confirmed_role: string | null; contacted: boolean }) => ({
      name: s.name, title: s.title, confirmedRole: s.confirmed_role, contacted: s.contacted, voices: voices.get(s.name.toLowerCase()) ?? 0 })),
    committedSteps: p.steps.filter((s: { committed: boolean }) => s.committed).length, totalSteps: p.steps.length,
    mutualSteps: steps.rows.map((s) => ({ status: s.status, buyerAgreed: s.buyer_agreed })),
    capabilities: p.capabilities.map((c: { coverage: string }) => c.coverage),
    whiteSpace: space.rows.map((w) => ({ businessUnit: w.business_unit, product: w.product, status: w.status, amount: Number(w.amount) })),
    initiatives: initiatives.rows.map((x) => ({ title: x.title, status: x.status })),
  }, at);
  const lastTouch = main ? (await db.query<{ at: Date | null }>("SELECT max(occurred_at) AS at FROM activities WHERE deal_id = $1 AND occurred_at <= $2", [main.id, at])).rows[0]?.at : null;
  const tip = leaderTip({ deals: main ? [{
    name: p.account.name, amount: main.amount, repCategory: "commit", buyerVoices: voices.size,
    unmetExecutive: (() => { const s = p.stakeholders.find((x: { contacted: boolean; title: string | null; confirmed_role: string | null }) => !x.contacted && !x.confirmed_role && /joined/i.test(x.title ?? "")); return s ? `${s.name}, ${s.title}` : null; })(),
    quietDays: lastTouch ? Math.floor((at.getTime() - new Date(lastTouch).getTime()) / DAY) : 99,
  }] : [] });
  // Biggest business units and products first.
  const total = (key: "business_unit" | "product", v: string) => space.rows.filter((w) => w[key] === v).reduce((a, w) => a + Number(w.amount), 0);
  const units = [...new Set(space.rows.map((w) => w.business_unit))].sort((a, b) => total("business_unit", b) - total("business_unit", a));
  const products = [...new Set(space.rows.map((w) => w.product))].sort((a, b) => total("product", b) - total("product", a));
  return {
    account: p.account, plan: plan ? { status: plan.status, updatedAt: plan.updated_at } : null,
    deal: main ? { id: main.id, name: main.name, amount: main.amount } : null,
    openAmount: open.reduce((a: number, d: { amount: number }) => a + d.amount, 0), openDeals: open.length,
    cockpit, tip,
    initiatives: initiatives.rows,
    timeline: [
      ...signals.rows.map((s) => ({ source: s.source, label: s.headline, at: s.occurred_at })),
      ...evidence.filter((e) => e.speaker && e.source_type !== "rep_entry" && new Date(e.occurred_at).getTime() > at.getTime() - 60 * DAY)
        .map((e) => ({ source: "call", label: `${e.speaker}${e.quote ? `: "${e.quote.slice(0, 60)}${e.quote.length > 60 ? "…" : ""}"` : ""}`, at: e.occurred_at })),
    ],
    whiteSpace: { units: units.map((u) => ({ name: u, note: space.rows.find((w) => w.business_unit === u)?.unit_note ?? null })), products,
      cells: space.rows.map((w) => ({ unit: w.business_unit, product: w.product, status: w.status, amount: Number(w.amount) })) },
  };
}

export const cockpitRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  /** The account cockpit: thesis, account evidence, chapters, gaps, outside-in, relationships, white space. */
  app.get<{ Params: { id: string } }>("/accounts/:id/cockpit", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Account not found" });
      const c = await buildCockpit(db, req.params.id, now());
      return c ? { ...c, canSetWebsite: await canSetWebsite(db, req.params.id) } : reply.code(404).send({ error: "Account not found" });
    }),
  );

  /** The accounts list as cockpits in miniature: account evidence, story progress, the biggest gap and what's new outside. */
  app.get("/accounts/overview", (req) =>
    inContext(req, async (db) => {
      const at = now();
      const rows = (await db.query<{ id: string; owner_name: string | null; new_signals: number }>(
        `SELECT a.id, u.name AS owner_name,
                (SELECT count(*)::int FROM account_signals s WHERE s.account_id = a.id AND s.dismissed_by IS NULL AND s.occurred_at > $1) AS new_signals
         FROM accounts a LEFT JOIN users u ON u.id = a.owner_id`, [new Date(at.getTime() - 7 * DAY)])).rows;
      const out = [];
      for (const r of rows) {
        const c = await buildCockpit(db, r.id, at);
        if (!c) continue;
        out.push({
          id: r.id, name: c.account.name, ownerName: r.owner_name, planStatus: c.plan?.status ?? "none",
          openAmount: c.openAmount, openDeals: c.openDeals, truth: c.cockpit.truth, gained4w: c.cockpit.gained4w,
          chapters: c.cockpit.chapters.map((ch) => ({ short: ch.short, pct: ch.pct, public: ch.public })),
          topGap: c.cockpit.gaps[0] ? { title: c.cockpit.gaps[0].title, gain: c.cockpit.gaps[0].gain } : null,
          whiteSpaceOpen: c.whiteSpace.cells.filter((x) => x.status === "open").reduce((a, x) => a + x.amount, 0),
          newSignals: r.new_signals, forecastable: c.cockpit.finish[0]!.done,
        });
      }
      return out.sort((a, b) => b.openAmount - a.openAmount || b.whiteSpaceOpen - a.whiteSpaceOpen || a.name.localeCompare(b.name));
    }),
  );

  /** Put an outside-in initiative on the next meeting brief as a question for the buyer. */
  app.post<{ Params: { id: string; iid: string } }>("/accounts/:id/initiatives/:iid/ask", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success || !uuid.safeParse(req.params.iid).success) return reply.code(404).send({ error: "Not found" });
      if (!(await canEdit(db, req.params.id))) return reply.code(404).send({ error: "Account not found, or it isn't yours" });
      const r = await db.query("UPDATE account_initiatives SET asked_at = $3, asked_by = app_user_id() WHERE id = $2 AND account_id = $1 RETURNING id", [req.params.id, req.params.iid, now()]);
      if (!r.rowCount) return reply.code(404).send({ error: "Initiative not found" });
      await audit(db, req.ctx, { actorType: "user", action: "initiative.ask", entityType: "account", entityId: req.params.id, details: { initiativeId: req.params.iid } });
      return { ok: true };
    }),
  );

  /** The mutual plan: the buyer's goal, success criteria and the dated steps both sides agreed. */
  app.get<{ Params: { id: string } }>("/accounts/:id/mutual-plan", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Account not found" });
      const account = (await db.query("SELECT id, name FROM accounts WHERE id = $1", [req.params.id])).rows[0];
      if (!account) return reply.code(404).send({ error: "Account not found" });
      const plan = (await db.query("SELECT priority_text, future_state, ttv_days, ttv_milestone, ttv_buyer_confirmed FROM account_plans WHERE account_id = $1", [req.params.id])).rows[0] ?? null;
      const steps = (await db.query("SELECT id, position, text, owners, due_date::text AS due_date, previous_due_date::text AS previous_due_date, status, buyer_agreed, changed_by FROM mutual_plan_steps WHERE account_id = $1 ORDER BY position, due_date NULLS LAST", [req.params.id])).rows;
      const people = (await db.query<{ name: string; title: string | null }>(
        "SELECT s.name, s.title FROM plan_stakeholders s JOIN account_plans p ON p.id = s.plan_id WHERE p.account_id = $1 AND s.confirmed_role IS NOT NULL ORDER BY s.name", [req.params.id])).rows;
      return { account, plan, steps, sharedWith: people, canEdit: await canEdit(db, req.params.id) };
    }),
  );

  app.post<{ Params: { id: string } }>("/accounts/:id/mutual-plan/steps", (req, reply) =>
    inContext(req, async (db) => {
      const b = step.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid step" });
      if (!(await canEdit(db, req.params.id))) return reply.code(404).send({ error: "Account not found, or it isn't yours" });
      const pos = (await db.query<{ n: number }>("SELECT coalesce(max(position), -1)::int + 1 AS n FROM mutual_plan_steps WHERE account_id = $1", [req.params.id])).rows[0]!.n;
      const row = (await db.query("INSERT INTO mutual_plan_steps (tenant_id, account_id, position, text, owners, due_date) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [req.ctx.tenantId, req.params.id, pos, b.data.text, b.data.owners ?? null, b.data.dueDate ?? null])).rows[0];
      await audit(db, req.ctx, { actorType: "user", action: "mutual_plan.add", entityType: "account", entityId: req.params.id, details: b.data });
      return reply.code(201).send(row);
    }),
  );

  /** Change a step. When the buyer made the change, it's recorded as theirs and counts as their agreement. */
  app.patch<{ Params: { id: string; sid: string } }>("/accounts/:id/mutual-plan/steps/:sid", (req, reply) =>
    inContext(req, async (db) => {
      const b = stepEdit.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success || !uuid.safeParse(req.params.sid).success) return reply.code(400).send({ error: "Invalid change" });
      if (!(await canEdit(db, req.params.id))) return reply.code(404).send({ error: "Account not found, or it isn't yours" });
      const cur = (await db.query<{ due_date: Date | null }>("SELECT due_date FROM mutual_plan_steps WHERE id = $1 AND account_id = $2", [req.params.sid, req.params.id])).rows[0];
      if (!cur) return reply.code(404).send({ error: "Step not found" });
      const dateChanged = b.data.dueDate !== undefined && (b.data.dueDate ?? null) !== (cur.due_date ? new Date(cur.due_date).toISOString().slice(0, 10) : null);
      await db.query(
        `UPDATE mutual_plan_steps SET status = coalesce($3, status),
           previous_due_date = CASE WHEN $4 THEN due_date ELSE previous_due_date END,
           due_date = CASE WHEN $4 THEN $5::date ELSE due_date END,
           buyer_agreed = CASE WHEN $6::text IS NOT NULL THEN true ELSE coalesce($7, buyer_agreed) END,
           changed_by = coalesce($6, changed_by), updated_at = now()
         WHERE id = $1 AND account_id = $2`,
        [req.params.sid, req.params.id, b.data.status ?? null, dateChanged, b.data.dueDate ?? null, b.data.changedBy ?? null, b.data.buyerAgreed ?? null]);
      await audit(db, req.ctx, { actorType: "user", action: "mutual_plan.edit", entityType: "account", entityId: req.params.id, details: { stepId: req.params.sid, ...b.data } });
      return { ok: true };
    }),
  );
};
