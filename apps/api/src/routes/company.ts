import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { datesApart, domainOfWebsite, signingStep, websiteProblem, type SharedStep } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { ourDomains } from "./confirm.js";
import { canEditCustomer, canStartDeal, connectedCrm, csmChoices } from "./crmChoices.js";
import { customerView } from "./csm.js";
import { openDealsOf } from "./homes.js";
import { openStages } from "../buyerPath.js";

const uuid = z.string().uuid();

/** What to ask a customer next: whatever is pressing, else whether they got what they were promised. */
function askNext(c: Awaited<ReturnType<typeof customerView>>) {
  const m = c.moves[0], p = c.promises.find((x) => x.status === "at_risk") ?? c.promises.find((x) => x.status === "open");
  const ask = m?.action === "ask_sponsor" ? "Who on your side owns the results with us now?" : m?.action === "ask_outside" ? "I saw the news. How does it change your plans?"
    : p ? `We said: ${p.text}. Where is that today?` : "Did you get what you hoped for when you bought this?";
  return { title: m?.title ?? (p ? "Check on what we promised" : "Ask if it paid off"), why: m?.why ?? (p?.today ? `Last we heard: ${p.today}.` : "Only they can say if it paid off."), ask };
}

/** One company: every deal, the customer record, the shared dates and the proposals. A deal with no company yet stands on its own. */
async function company(db: Db, accountId: string | null, dealId: string | null, at: Date) {
  const account = accountId ? (await db.query<{ id: string; name: string; website: string | null; owner: string | null }>(
    "SELECT a.id, a.name, a.website, u.name AS owner FROM accounts a LEFT JOIN users u ON u.id = a.owner_id WHERE a.id = $1", [accountId])).rows[0] ?? null : null;
  const rows = (await db.query<{ id: string; name: string; amount: string; stage: string; is_closed: boolean; is_won: boolean; owner: string; mine: boolean; close_date: string | null; crm_id: string | null }>(
    `SELECT d.id, d.name, d.amount, d.stage, d.is_closed, d.is_won, u.name AS owner, d.owner_id = app_user_id() AS mine, d.close_date::text AS close_date, d.crm_id FROM deals d JOIN users u ON u.id = d.owner_id
     WHERE ${account ? "d.account_id = $1" : "d.id = $1"} ORDER BY d.is_closed, d.amount DESC, d.name`, [account?.id ?? dealId])).rows;
  if (!account && !rows.length) return null;
  const open = account ? (await openDealsOf(db, [account.id], at)).get(account.id) ?? [] : [], stages = await openStages(db);
  const deals = rows.map((d) => ({ id: d.id, name: d.name, amount: Number(d.amount), isClosed: d.is_closed, isWon: d.is_won, owner: d.owner, mine: d.mine, inCrm: !!d.crm_id, closeDate: d.close_date,
    stageLabel: d.is_closed ? (d.is_won ? "Won" : "Lost") : stages.find((s) => s.key === d.stage)?.label ?? d.stage, question: open.find((o) => o.id === d.id)?.question ?? null }));
  const profile = account ? (await db.query(
    `SELECT c.*, c.renewal_date::text AS renewal_text, c.customer_since::text AS since_text, a.name, o.name AS ae_name, u.name AS csm_name FROM customer_profiles c JOIN accounts a ON a.id = c.account_id
     LEFT JOIN users o ON o.id = a.owner_id LEFT JOIN users u ON u.id = c.csm_id WHERE c.account_id = $1`, [account.id])).rows[0] : null;
  const c = profile ? await customerView(db, profile, at) : null;
  const steps = account ? (await db.query<SharedStep>("SELECT text, due_date::text AS due_date, status, buyer_agreed FROM mutual_plan_steps WHERE account_id = $1 ORDER BY due_date NULLS LAST, position", [account.id])).rows : [];
  // The shared dates belong to the company, so they're held against its biggest open deal.
  const main = rows.find((d) => !d.is_closed), next = steps.find((s) => s.status !== "done");
  // The play each deal grew from, so the deal can point back to the plan.
  const plays = (await db.query<{ deal_id: string; id: string }>("SELECT deal_id, id FROM account_bets WHERE deal_id = ANY($1::uuid[]) AND dropped_at IS NULL", [rows.map((r) => r.id)])).rows;
  return {
    account, name: account?.name ?? rows[0]!.name, deals,
    customer: c && { arr: c.arr, renewalDate: c.renewalDate, daysToRenewal: c.daysToRenewal, csm: c.csm, pulse: c.pulse, band: c.band, promises: c.promises, next: askNext(c), since: profile.since_text, because: profile.bought_because, csmId: profile.csm_id, canEdit: await canEditCustomer(db), csms: await csmChoices(db) },
    dates: steps.length ? { total: steps.length, done: steps.filter((s) => s.status === "done").length, next: next ? { text: next.text, due: next.due_date } : null, dealId: main?.id ?? null, steps, apart: main ? datesApart(main.close_date, signingStep(steps)) : null } : null,
    proposals: (await db.query<{ id: string; dealId: string; sent: boolean }>(
      `SELECT p.id, p.deal_id AS "dealId", EXISTS (SELECT 1 FROM proposal_versions v WHERE v.proposal_id = p.id) AS sent FROM proposals p WHERE p.deal_id = ANY($1::uuid[])`, [rows.map((r) => r.id)])).rows,
    plays: plays.map((p) => ({ id: p.id, dealId: p.deal_id })),
    canLink: !account && !!rows[0]?.mine,
    canStart: !!account && (await canStartDeal(db)), crm: await connectedCrm(db),
  };
}

const link = z.object({ website: z.string().trim().max(300).nullish() });

export const companyRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  app.get<{ Params: { id: string } }>("/accounts/:id/company", (req, reply) =>
    inContext(req, async (db) => (uuid.safeParse(req.params.id).success && (await company(db, req.params.id, null, now()))) || reply.code(404).send({ error: "Company not found" })));

  app.get<{ Params: { id: string } }>("/deals/:id/company", (req, reply) =>
    inContext(req, async (db) => {
      const d = uuid.safeParse(req.params.id).success ? (await db.query<{ account_id: string | null }>("SELECT account_id FROM deals WHERE id = $1", [req.params.id])).rows[0] : null;
      return (d && (await company(db, d.account_id, req.params.id, now()))) || reply.code(404).send({ error: "Deal not found" });
    }));

  /** Give a deal its company, so it has research, people and a plan. A company that's already here is used, never added twice. */
  app.post<{ Params: { id: string } }>("/deals/:id/account", (req, reply) =>
    inContext(req, async (db) => {
      const b = link.safeParse(req.body ?? {});
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Enter their website, like ridgeline.com." });
      const deal = (await db.query<{ id: string; name: string; account_id: string | null }>("SELECT id, name, account_id FROM deals WHERE id = $1 AND owner_id = app_user_id() FOR UPDATE", [req.params.id])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found, or it isn't yours" });
      if (deal.account_id) return { id: deal.account_id };
      const problem = b.data.website ? websiteProblem(b.data.website, await ourDomains(db)) : null;
      if (problem) return reply.code(400).send({ error: problem });
      const website = domainOfWebsite(b.data.website);
      const known = (await db.query<{ id: string; name: string; website: string | null }>("SELECT id, name, website FROM accounts")).rows;
      const have = known.find((a) => website && domainOfWebsite(a.website) === website) ?? known.find((a) => !website && a.name.toLowerCase() === deal.name.toLowerCase());
      const id = have?.id ?? (await db.query<{ id: string }>("INSERT INTO accounts (tenant_id, name, owner_id, website) VALUES ($1, $2, app_user_id(), $3) RETURNING id", [req.ctx.tenantId, deal.name, website])).rows[0]!.id;
      await db.query("UPDATE deals SET account_id = $2, updated_at = now() WHERE id = $1", [deal.id, id]);
      await audit(db, req.ctx, { actorType: "user", action: "deal.company", entityType: "deal", entityId: deal.id, details: { accountId: id, created: !have } });
      return reply.code(have ? 200 : 201).send({ id });
    }));
};
