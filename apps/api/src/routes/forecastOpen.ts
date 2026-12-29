import type { FastifyPluginAsync } from "fastify";
import { buyerNow, callGap, coachFor, fiscalQuarterOf, GRID_STEPS, gridRow, LEADER_ROLES, oneToWorkOn, sidesApart, type GridDeal } from "@verity/core";
import type { Db } from "@verity/db";
import type { InContext } from "../app.js";
import { closeLabelOf, openStages, pathsForDeals } from "../buyerPath.js";
import { loadOntology } from "../ontology.js";
import { askedByMe, dealsFor, numbers, type Person } from "./orgToday.js";

const DAY = 86_400_000;
const LEADS: string[] = LEADER_ROLES;
const SELLS = ["rep", "manager", "vp", "cro"];

const visible = async (db: Db) => (await db.query<Person>("SELECT id, name, role, manager_id FROM users WHERE active AND NOT is_system AND id IN (SELECT app_visible_user_ids()) ORDER BY name")).rows;
const whoAmI = async (db: Db) => (await db.query<{ id: string; role: string; name: string }>("SELECT id, role, name FROM users WHERE id = app_user_id()")).rows[0]!;

/** The top of the forecast for a rep or a leader: the call, how much of it buyers back, and the deals in between. The same figures as Today. */
export const forecastOpenRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  app.get<{ Querystring: { scope?: string; managerId?: string } }>("/forecast/open", (req, reply) =>
    inContext(req, async (db) => {
      const at = now(), me = await whoAmI(db), team = req.query.scope === "team";
      if (team && !LEADS.includes(me.role)) return reply.code(403).send({ error: "The team forecast is for managers and leaders" });
      const people = await visible(db), lead = req.query.managerId ? people.find((p) => p.id === req.query.managerId) : null;
      if (req.query.managerId && !lead) return reply.code(404).send({ error: "Person not found" });
      const below = (id: string): Person[] => people.filter((p) => p.manager_id === id).flatMap((p) => [p, ...below(p.id)]);
      const who = !team ? people.filter((p) => p.id === me.id) : (lead ? [lead, ...below(lead.id)] : people).filter((p) => SELLS.includes(p.role));
      const fy = (await db.query<{ m: number }>("SELECT fiscal_year_start_month AS m FROM tenant_settings")).rows[0]?.m ?? 1;
      const q = fiscalQuarterOf(at, fy), start = new Date(q.start).getTime();
      const deals = await dealsFor(db, who.map((p) => p.id), q, at, (await loadOntology(db)).gates), n = numbers(deals);
      const quota = Number((await db.query<{ v: string | null }>("SELECT sum(amount) AS v FROM quotas WHERE user_id = ANY($1::uuid[]) AND fiscal_year = $2 AND fiscal_quarter = $3",
        [(team ? who.filter((p) => p.role === "rep") : who).map((p) => p.id), q.fiscalYear, q.quarter])).rows[0]!.v ?? 0);

      const g = callGap(deals), show = [...g.ourWord, ...g.uncalled, ...g.could];
      const paths = await pathsForDeals(db, show.map((d) => ({ id: d.id, accountId: d.accountId, statuses: d.statuses, isClosed: false, isWon: false })));
      const stages = await openStages(db), asked = await askedByMe(db, at);
      const row = (d: (typeof deals)[number]) => {
        const b = buyerNow(paths.get(d.id)!)!, c = coachFor(b.step);
        return { id: d.id, name: d.name, amount: d.amount, ownerId: d.ownerId, owner: people.find((p) => p.id === d.ownerId)?.name ?? "", mine: d.ownerId === me.id, call: d.call, truth: d.truth, closes: closeLabelOf(d.closeDate), late: !!d.closeDate && d.closeDate < at.toISOString().slice(0, 10),
          question: b.question, changed: b.changed, who: b.who?.name ?? null, help: b.help, ask: c.ask, task: c.task(d.name).slice(0, 300), asked: asked.get(`${d.id}|${d.ownerId}`) ?? null,
          apart: sidesApart({ call: d.call, stage: d.stage, stages, closeLabel: closeLabelOf(d.closeDate) }, b) };
      };
      return {
        meId: me.id, scope: team ? "team" : "mine", lead: lead && lead.id !== me.id ? lead.name : null, quota, won: n.won, call: n.call, backed: n.backed, best: n.best, openCount: n.openCount,
        quarter: { label: `Q${q.quarter} FY${String(q.fiscalYear).slice(-2)}`, week: Math.floor((at.getTime() - start) / (7 * DAY)) + 1, daysLeft: Math.max(0, Math.ceil((new Date(q.end).getTime() - at.getTime()) / DAY)) },
        ourWord: g.ourWord.map(row), uncalled: g.uncalled.map(row), could: g.could.slice(0, 8).map(row),
      };
    }),
  );

  /** Where each rep's buyers get stuck, across every open deal, and one thing to work on with each rep. */
  app.get("/coaching/grid", (req, reply) =>
    inContext(req, async (db) => {
      const at = now(), me = await whoAmI(db);
      if (!LEADS.includes(me.role)) return reply.code(403).send({ error: "Coaching is for managers and leaders" });
      const reps = (await visible(db)).filter((p) => p.role === "rep" && p.id !== me.id);
      const all = await dealsFor(db, reps.map((p) => p.id), null, at, (await loadOntology(db)).gates);
      const gone = new Set((await db.query<{ id: string }>("SELECT id FROM deals WHERE id = ANY($1::uuid[]) AND let_go_at IS NOT NULL", [all.map((d) => d.id)])).rows.map((r) => r.id));
      const deals = all.filter((d) => !gone.has(d.id));
      const paths = await pathsForDeals(db, deals.map((d) => ({ id: d.id, accountId: d.accountId, statuses: d.statuses, isClosed: false, isWon: false })));
      const asked = await askedByMe(db, at);
      return {
        meId: me.id, steps: GRID_STEPS,
        reps: reps.map((p) => {
          const mine: GridDeal[] = deals.filter((d) => d.ownerId === p.id).map((d) => { const x = paths.get(d.id)!.path; return { id: d.id, name: d.name, amount: d.amount, at: x.current, steps: x.steps }; });
          const one = oneToWorkOn(mine), c = one && coachFor(one.step);
          return { id: p.id, name: p.name, deals: mine.length, cells: gridRow(mine),
            one: one && c && { step: one.step, question: GRID_STEPS.find((s) => s.key === one.step)!.question, answered: one.answered, of: one.of, see: c.see, ask: c.ask, task: c.task(one.deal.name).slice(0, 300),
              deal: { id: one.deal.id, name: one.deal.name, amount: one.deal.amount }, asked: asked.get(`${one.deal.id}|${p.id}`) ?? null } };
        }),
      };
    }),
  );
};
