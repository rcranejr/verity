import { COMPANY_ROLES, LEADER_ROLES } from "@verity/core";
import type { FastifyPluginAsync } from "fastify";
import { BUYER_PATH, buyerNow, sidesApart, type BuyerNow, currentGate, evidenceCategory, gateWithRole, fiscalQuarterOf, quarterBounds, type FiscalQuarter, type GateDef } from "@verity/core";
import { loadOntology } from "../ontology.js";
import type { Db } from "@verity/db";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { closeLabelOf, openStages, pathsForDeals } from "../buyerPath.js";
import { runwayFor } from "../momentum.js";

const DAY = 86_400_000;
const LEADS: string[] = LEADER_ROLES;
const COMPANY: string[] = COMPANY_ROLES;
const money = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M` : `$${Math.round(n / 1000)}K`);
const first = (n: string) => n.split(" ")[0] ?? n;

export type Person = { id: string; name: string; role: string; manager_id: string | null };

/** The deals of a set of people in one quarter, or every open one when no quarter is given, each with its truth, its evidence forecast and the buyer gate it's working on. */
export async function dealsFor(db: Db, ids: string[], q: FiscalQuarter | null, at: Date, journey: GateDef[]) {
  const rows = (await db.query<{ id: string; name: string; owner_id: string; account_id: string | null; amount: string; stage: string; is_closed: boolean; is_won: boolean; rep_category: string | null; close_date: string | null; entered: Date | null; buyer: boolean; sent: boolean }>(
    `SELECT d.id, d.name, d.owner_id, d.account_id, d.amount, d.stage, d.is_closed, d.is_won, d.rep_category, d.close_date::text AS close_date,
       (SELECT max(h.entered_at) FROM deal_stage_history h WHERE h.deal_id = d.id) AS entered,
       EXISTS (SELECT 1 FROM evidence e WHERE e.deal_id = d.id AND e.source_type <> 'rep_entry') AS buyer,
       EXISTS (SELECT 1 FROM proposals p JOIN proposal_versions v ON v.proposal_id = p.id JOIN proposal_recipients r ON r.version_id = v.id WHERE p.deal_id = d.id) AS sent
     FROM deals d WHERE d.owner_id = ANY($1::uuid[]) AND ${q ? "d.close_date >= $2 AND d.close_date < $3" : "NOT d.is_closed"}`, q ? [ids, q.start, q.end] : [ids])).rows;
  const truth = await truthForDeals(db, rows.map((r) => r.id), await loadWeights(db), at);
  return rows.map((r) => {
    const t = truth.get(r.id)!;
    const statuses = Object.fromEntries(t.questions.map((x) => [x.key, x.status]));
    const amount = Number(r.amount);
    const ev = r.is_closed ? (r.is_won ? "won" : "lost") : evidenceCategory({ id: r.id, amount, stage: r.stage, isClosed: false, isWon: false, truthScore: t.score, closePlanVerified: statuses.process === "verified" });
    return { id: r.id, name: r.name, ownerId: r.owner_id, accountId: r.account_id, stage: r.stage, amount, isClosed: r.is_closed, isWon: r.is_won, call: r.rep_category ?? "pipeline", evidence: ev, truth: t.score, statuses,
      gate: currentGate({ statuses, buyerEvidence: r.buyer, proposalSent: r.sent, isWon: r.is_won }, journey),
      daysInStage: r.entered ? Math.floor((at.getTime() - new Date(r.entered).getTime()) / DAY) : null, closeDate: r.close_date };
  });
}
type Deal = Awaited<ReturnType<typeof dealsFor>>[number];

/** The call, what buyers back and what's won. One calculation for Today and the forecast. */
export function numbers(deals: Deal[]) {
  const won = deals.filter((d) => d.isWon).reduce((a, d) => a + d.amount, 0);
  const open = deals.filter((d) => !d.isClosed);
  const call = won + open.filter((d) => d.call === "commit").reduce((a, d) => a + d.amount, 0);
  const backed = won + open.filter((d) => d.evidence === "commit").reduce((a, d) => a + d.amount, 0);
  const best = won + open.filter((d) => d.call === "commit" || d.call === "best_case").reduce((a, d) => a + d.amount, 0);
  const truth = open.length ? Math.round(open.reduce((a, d) => a + d.truth, 0) / open.length) : null;
  return { won, call, backed, best, truth, open: open.reduce((a, d) => a + d.amount, 0), openCount: open.length };
}

/** Where open deals sit, by the gate the buyer hasn't cleared yet. */
function gates(deals: Deal[], journey: GateDef[]) {
  const open = deals.filter((d) => !d.isClosed);
  return journey.slice(1).map(({ label: name }, i) => {
    const at = open.filter((d) => d.gate === i + 2);
    const days = at.map((d) => d.daysInStage).filter((x): x is number => x !== null).sort((a, b) => a - b);
    return { gate: i + 2, name, count: at.length, amount: at.reduce((a, d) => a + d.amount, 0), medianDays: days.length ? days[Math.floor(days.length / 2)]! : null,
      deals: [...at].sort((a, b) => b.amount - a.amount).slice(0, 12).map((d) => ({ id: d.id, name: d.name, amount: d.amount })) };
  });
}

type Placed = Deal & { buyer: BuyerNow };
/** Open deals grouped in order, each group with its money and how long deals have been in their stage. */
function grouped(deals: Placed[], groups: { name: string; has: (d: Placed) => boolean }[]) {
  return groups.map(({ name, has }, i) => {
    const at = deals.filter(has), days = at.map((d) => d.daysInStage).filter((x): x is number => x !== null).sort((a, b) => a - b);
    return { gate: i + 1, name, count: at.length, amount: at.reduce((a, d) => a + d.amount, 0), medianDays: days.length ? days[Math.floor(days.length / 2)]! : null,
      deals: [...at].sort((a, b) => b.amount - a.amount).slice(0, 12).map((d) => ({ id: d.id, name: d.name, amount: d.amount })) };
  });
}

/** The same open deals from both sides: by our sales stage, by the question the buyer is on, and where the two don't fit. */
async function bothSides(db: Db, all: Deal[]) {
  const open = all.filter((d) => !d.isClosed), stages = await openStages(db);
  const paths = await pathsForDeals(db, open.map((d) => ({ id: d.id, accountId: d.accountId, statuses: d.statuses, isClosed: false, isWon: false })));
  const deals: Placed[] = open.map((d) => ({ ...d, buyer: buyerNow(paths.get(d.id)!)! }));
  const apart = deals.flatMap((d) => { const x = sidesApart({ call: d.call, stage: d.stage, stages, closeLabel: closeLabelOf(d.closeDate) }, d.buyer); return x ? [{ id: d.id, name: d.name, amount: d.amount, line: x.line }] : []; })
    .sort((a, b) => b.amount - a.amount);
  return {
    stageSteps: grouped(deals, [...stages.map((s) => ({ name: s.label, has: (d: Placed) => d.stage === s.key })),
      ...(deals.some((d) => !stages.some((s) => s.key === d.stage)) ? [{ name: "Another stage", has: (d: Placed) => !stages.some((s) => s.key === d.stage) }] : [])]),
    buyerSteps: grouped(deals, BUYER_PATH.filter((s) => s.proof.length || deals.some((d) => d.buyer.step === s.key)).map((s) => ({ name: s.question, has: (d) => d.buyer.step === s.key }))),
    apart: { count: apart.length, amount: apart.reduce((a, d) => a + d.amount, 0), deals: apart.slice(0, 3) },
  };
}

/** What this leader already asked: still open, or answered in the last week. After that it can come up again. */
export async function askedByMe(db: Db, at: Date) {
  return new Map((await db.query<{ deal_id: string; owner_id: string; due: string; kept: boolean; answer: string | null }>(
    `SELECT DISTINCT ON (deal_id, owner_id) deal_id, owner_id, due::text AS due, kept_at IS NOT NULL AS kept, answer FROM promises
     WHERE created_by = app_user_id() AND with_id = app_user_id() AND owner_id <> app_user_id() AND deal_id IS NOT NULL AND dropped_at IS NULL AND (kept_at IS NULL OR kept_at > $1::timestamptz - interval '7 days')
     ORDER BY deal_id, owner_id, created_at DESC`, [at])).rows.map((r) => [`${r.deal_id}|${r.owner_id}`, { due: r.due, kept: r.kept, answer: r.answer }]));
}

/** Coaching moments: where a manager's question moves the most money, each with the question to ask. Never about the leader's own deals. */
function coaching(deals: Deal[], people: Person[], journey: GateDef[], meId: string) {
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "";
  const out: { repId: string; rep: string; dealId: string; deal: string; stake: number; headline: string; line: string; short: string; task: string }[] = [];
  for (const d of deals.filter((x) => !x.isClosed && x.ownerId !== meId).sort((a, b) => b.amount - a.amount)) {
    const rep = nameOf(d.ownerId), base = { repId: d.ownerId, rep, dealId: d.id, deal: d.name, stake: d.amount };
    if (d.call === "commit" && d.evidence !== "commit")
      out.push({ ...base, headline: `Ask ${first(rep)} who signs at ${d.name}`, line: "In Commit, but the buyer hasn\u2019t confirmed the close plan.",
        short: `Who signs at ${d.name}?`, task: `Find out who signs at ${d.name}, and in what order` });
    else if (d.daysInStage !== null && d.daysInStage >= 30 && d.gate >= 3 && d.gate < journey.length)
      out.push({ ...base, headline: `Ask ${first(rep)} what would move ${d.name}`, line: `At \u201c${journey[d.gate - 1]!.label}\u201d for ${d.daysInStage} days.`,
        short: `What would move ${d.name}?`, task: `Find out what the buyer at ${d.name} needs to move this week` });
  }
  const seen = new Set<string>();
  return out.filter((c) => (seen.has(c.repId) ? false : (seen.add(c.repId), true))).slice(0, 3);
}

export const orgTodayRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  /** A person's own open deals from both sides: the top of their Today. */
  app.get("/home/steps", (req) =>
    inContext(req, async (db) => {
      const open = await dealsFor(db, [req.ctx.userId], null, now(), (await loadOntology(db)).gates);
      return { open: open.reduce((a, d) => a + d.amount, 0), count: open.length, ...(await bothSides(db, open)) };
    }),
  );

  /** Today for leaders: the team (managers) or the whole company (VPs, RevOps, admins). */
  app.get<{ Querystring: { period?: string } }>("/home/org", (req, reply) =>
    inContext(req, async (db) => {
      const at = now();
      const me = (await db.query<{ id: string; role: string; name: string }>("SELECT id, role, name FROM users WHERE id = app_user_id()")).rows[0]!;
      if (!LEADS.includes(me.role)) return reply.code(403).send({ error: "This view is for managers and leaders" });
      const company = COMPANY.includes(me.role);
      const people = (await db.query<Person>("SELECT id, name, role, manager_id FROM users WHERE active AND NOT is_system AND id IN (SELECT app_visible_user_ids()) ORDER BY name")).rows;
      const s = (await db.query<{ fiscal_year_start_month: number; discount_limit: string | null }>(
        "SELECT t.fiscal_year_start_month, b.discount_limit FROM tenant_settings t LEFT JOIN tenant_branding b ON b.tenant_id = t.tenant_id")).rows[0]!;
      const cur = fiscalQuarterOf(at, s.fiscal_year_start_month);
      const next = quarterBounds(cur.quarter === 4 ? cur.fiscalYear + 1 : cur.fiscalYear, cur.quarter === 4 ? 1 : cur.quarter + 1, s.fiscal_year_start_month);
      const q = req.query.period === "next" ? next : cur;
      const sellers = people.filter((p) => p.role === "rep" || p.role === "manager" || p.role === "vp" || p.role === "cro");
      const ids = sellers.map((p) => p.id);
      const journey = (await loadOntology(db)).gates;
      const closePlan = gateWithRole(journey, "close_plan"); // where the buyer agrees how they'll sign, whatever this customer calls it
      const deals = await dealsFor(db, ids, q, at, journey);
      const quota = Number((await db.query<{ v: string | null }>("SELECT sum(amount) AS v FROM quotas WHERE user_id = ANY($1::uuid[]) AND fiscal_year = $2 AND fiscal_quarter = $3",
        [people.filter((p) => p.role === "rep").map((p) => p.id), q.fiscalYear, q.quarter])).rows[0]!.v ?? 0);
      const n = numbers(deals);
      const daysLeft = Math.max(0, Math.ceil((new Date(q.end).getTime() - at.getTime()) / DAY));

      // Each person, by role.
      const reps = [];
      for (const p of people.filter((x) => x.role === "rep")) {
        const mine = deals.filter((d) => d.ownerId === p.id);
        const nn = numbers(mine);
        const run = await runwayFor(db, p.id, at);
        const stuck = closePlan ? mine.filter((d) => !d.isClosed && d.gate === closePlan && (d.daysInStage ?? 0) >= 21) : [];
        const commitGap = mine.filter((d) => !d.isClosed && d.call === "commit" && d.evidence !== "commit");
        reps.push({ id: p.id, name: p.name, role: "AE", call: nn.call, backed: nn.backed, truth: nn.truth,
          pace: run ? { meetings: run.meetingsThisWeek, goal: run.weeklyGoal } : null,
          needs: commitGap[0] ? `${commitGap[0].name}: Commit with no buyer-confirmed close plan` : stuck.length ? `${stuck.length} deal${stuck.length === 1 ? "" : "s"} stuck at \u201c${journey[closePlan - 1]!.label}\u201d` : nn.openCount === 0 && !nn.won ? "No deals this quarter" : nn.call === nn.won && nn.openCount ? `${nn.openCount} open, nothing in Commit yet` : "On track",
          tag: commitGap[0] ? "Close plan" : stuck.length ? "Stuck deals" : nn.openCount === 0 && !nn.won ? "No deals" : nn.call === nn.won && nn.openCount ? "Nothing in Commit" : "On track" });
      }
      const others = [];
      for (const p of people.filter((x) => x.role === "se")) {
        const open = Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM se_requests WHERE status <> 'done' AND (assigned_to = $1 OR assigned_to IS NULL)", [p.id])).rows[0]!.n);
        others.push({ id: p.id, name: p.name, role: "SE", text: `${open} open request${open === 1 ? "" : "s"}` });
      }
      for (const p of people.filter((x) => x.role === "csm")) {
        const r = (await db.query<{ arr: string | null; n: string; soon: string }>(
          "SELECT sum(arr) AS arr, count(*) AS n, count(*) FILTER (WHERE renewal_date < $2) AS soon FROM customer_profiles WHERE csm_id = $1", [p.id, new Date(at.getTime() + 90 * DAY)])).rows[0]!;
        others.push({ id: p.id, name: p.name, role: "CSM", text: `${money(Number(r.arr ?? 0))} ARR across ${r.n} customers, ${r.soon} renewing in 90 days` });
      }

      // Waiting on a leader: discounts over the limit, not yet approved.
      const limit = Number(s.discount_limit ?? 15);
      const approvals = (await db.query<{ id: string; deal: string; owner: string; pct: string }>(
        `SELECT p.id, d.name AS deal, u.name AS owner, max(l.discount_pct) AS pct FROM proposals p JOIN deals d ON d.id = p.deal_id JOIN users u ON u.id = d.owner_id
         JOIN proposal_lines l ON l.proposal_id = p.id WHERE p.discount_approved_by IS NULL AND d.owner_id = ANY($1::uuid[]) AND NOT d.is_closed
         GROUP BY p.id, d.name, u.name HAVING max(l.discount_pct) > $2`, [ids, limit])).rows
        .map((a) => ({ proposalId: a.id, deal: a.deal, owner: a.owner, pct: Number(a.pct), title: `Discount: ${a.owner} \u00b7 ${a.deal}`, why: `${Number(a.pct)}% off, over the ${limit}% limit.` }));

      const renewals = (await db.query<{ arr: string | null; n: string }>("SELECT sum(arr) AS arr, count(*) AS n FROM customer_profiles WHERE renewal_date < $1", [new Date(at.getTime() + 90 * DAY)])).rows[0]!;
      const seOpen = Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM se_requests WHERE status <> 'done'")).rows[0]!.n);
      const handed = Number((await db.query<{ v: string | null }>("SELECT sum(value) AS v FROM expansion_signals WHERE status IN ('handed','drafted')")).rows[0]!.v ?? 0);

      // Company only: teams side by side, the biggest deals, and decisions for the top.
      let teams: unknown[] = [];
      let biggest: unknown[] = [];
      if (company) {
        const below = (id: string): string[] => [id, ...people.filter((p) => p.manager_id === id).flatMap((p) => below(p.id))];
        for (const m of people.filter((p) => p.role === "manager")) {
          const mids = below(m.id);
          const mq = Number((await db.query<{ v: string | null }>("SELECT sum(amount) AS v FROM quotas WHERE user_id = ANY($1::uuid[]) AND fiscal_year = $2 AND fiscal_quarter = $3", [mids, q.fiscalYear, q.quarter])).rows[0]!.v ?? 0);
          const nn = numbers(deals.filter((d) => mids.includes(d.ownerId)));
          const nq = Number((await db.query<{ v: string | null }>("SELECT sum(amount) AS v FROM quotas WHERE user_id = ANY($1::uuid[]) AND fiscal_year = $2 AND fiscal_quarter = $3", [mids, next.fiscalYear, next.quarter])).rows[0]!.v ?? 0);
          const np = Number((await db.query<{ v: string | null }>("SELECT sum(amount) AS v FROM deals WHERE owner_id = ANY($1::uuid[]) AND NOT is_closed AND close_date >= $2 AND close_date < $3", [mids, next.start, next.end])).rows[0]!.v ?? 0);
          teams.push({ id: m.id, name: `${first(m.name)}\u2019s team`, lead: m.name, quota: mq, call: nn.call, backed: nn.backed, coverage: nq ? Math.round((np / nq) * 10) / 10 : null, truth: nn.truth });
        }
        biggest = deals.filter((d) => !d.isClosed).sort((a, b) => b.amount - a.amount).slice(0, 5).map((d) => ({
          id: d.id, name: d.name, owner: people.find((p) => p.id === d.ownerId)?.name ?? "", amount: d.amount, truth: d.truth, gate: journey[Math.min(journey.length, d.gate) - 1]!.label }));
      }
      const asked = await askedByMe(db, at);
      const coach = coaching(deals, people, journey, me.id).map((c) => ({ ...c, asked: asked.get(`${c.dealId}|${c.repId}`) ?? null }));
      const g = gates(deals, journey);
      const worst = [...g].sort((a, b) => b.amount - a.amount)[0];
      return {
        me: { id: me.id, name: me.name, role: me.role }, scope: company ? "company" : "team", period: req.query.period === "next" ? "next" : "q",
        quarter: { label: `Q${q.quarter} FY${String(q.fiscalYear).slice(-2)}`, daysLeft, start: q.start, end: q.end },
        headline: n.call || n.backed ? `The ${company ? "company\u2019s" : "team\u2019s"} call is ${money(n.call)}. The evidence backs ${money(n.backed)}.` : `No deals close in this quarter yet.`,
        number: { quota, ...n, gap: n.call - n.backed },
        ...(await bothSides(db, deals)), gates: g, pattern: worst && worst.count ? { gate: worst.name, count: worst.count, amount: worst.amount } : null,
        coach, reps, others, approvals,
        beyond: { seOpen, renewalsArr: Number(renewals.arr ?? 0), renewalsN: Number(renewals.n), expansionHanded: handed },
        teams, biggest,
      };
    }),
  );
};
