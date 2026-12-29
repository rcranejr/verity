import type { FastifyPluginAsync } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { LEADER_ROLES } from "@verity/core";
import { crmChoices, makeCustomer, queueForCrm } from "@verity/crm";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { linkDeal, placeDeal } from "../accountMap.js";
import { canEdit } from "./cockpit.js";
import { openStages } from "../buyerPath.js";
import type { CrmConfig } from "./integrations.js";
import { writeBackNow } from "./today.js";

const uuid = z.string().uuid();
const choicesBody = z.object({ dealStart: z.enum(["crm", "both"]), wonCustomer: z.boolean(), wonPromises: z.boolean(), wonToCrm: z.boolean(), peopleToCrm: z.boolean() }).partial().strict();
const COLUMN = { dealStart: "deal_start", wonCustomer: "won_customer", wonPromises: "won_promises", wonToCrm: "won_to_crm", peopleToCrm: "people_to_crm" } as const;
const day = z.string().date();
const dealBody = z.object({ name: z.string().trim().min(2).max(200), amount: z.number().min(0).max(1e10), closeDate: day, /** The play or the square on the account it came from. */ betId: uuid.nullish(), square: z.object({ unit: z.string().trim().min(1).max(80), productId: uuid.nullable(), product: z.string().trim().max(120).nullable() }).nullish() });
const customerBody = z.object({ arr: z.number().min(0).max(1e10), renewalDate: day.nullable(), csmId: uuid.nullable() }).partial().strict();
const SELLERS: string[] = ["rep", ...LEADER_ROLES];
const roleOf = async (db: Db) => (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]?.role ?? "";

/** The CRM a company uses, if one is connected. */
export const connectedCrm = async (db: Db): Promise<string | null> => {
  const p = (await db.query<{ provider: string }>("SELECT provider FROM crm_connections WHERE status <> 'disconnected' ORDER BY connected_at NULLS LAST, provider LIMIT 1")).rows[0]?.provider;
  return p ? { hubspot: "HubSpot", salesforce: "Salesforce" }[p] ?? p : null;
};
export const canStartDeal = async (db: Db): Promise<boolean> => SELLERS.includes(await roleOf(db)) && (await crmChoices(db)).dealStart === "both";
export const canEditCustomer = async (db: Db): Promise<boolean> => ["csm", ...LEADER_ROLES].includes(await roleOf(db));
/** Who a leader can put in charge of a customer. Empty for everyone else. */
export const csmChoices = async (db: Db): Promise<{ id: string; name: string }[]> => ((LEADER_ROLES as string[]).includes(await roleOf(db))
  ? (await db.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE role = 'csm' AND active AND NOT is_system ORDER BY name")).rows : []);

/** What the admin decided about the CRM, and what follows from it: starting a deal here, closing it here, and the customer it becomes. */
export const crmChoiceRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date; pool: pg.Pool; crm?: CrmConfig }> = async (app, { inContext, now, pool, crm }) => {
  app.get("/crm-choices", (req, reply) =>
    inContext(req, async (db) => {
      const role = await roleOf(db);
      if (!["admin", "revops"].includes(role)) return reply.code(403).send({ error: "Only admins and RevOps can see these settings" });
      return { ...(await crmChoices(db)), canEdit: role === "admin", crm: await connectedCrm(db) };
    }));

  app.put("/crm-choices", (req, reply) =>
    inContext(req, async (db) => {
      if ((await roleOf(db)) !== "admin") return reply.code(403).send({ error: "Only an admin can change these settings" });
      const b = choicesBody.safeParse(req.body);
      const set = b.success ? (Object.entries(b.data) as [keyof typeof COLUMN, unknown][]).filter(([, v]) => v !== undefined) : [];
      if (!set.length) return reply.code(400).send({ error: "Choose what to change" });
      await db.query(`UPDATE tenant_settings SET ${set.map(([k], i) => `${COLUMN[k]} = $${i + 1}`).join(", ")}, updated_at = now()`, set.map(([, v]) => v));
      await audit(db, req.ctx, { actorType: "user", action: "crm.choices", entityType: "tenant", entityId: req.ctx.tenantId, details: Object.fromEntries(set) });
      return { ...(await crmChoices(db)), canEdit: true, crm: await connectedCrm(db) };
    }));

  /** A new deal on a company, when the admin allows it. It goes to the CRM straight away if one is connected. */
  app.post<{ Params: { id: string } }>("/accounts/:id/deals", async (req, reply) => {
    const made = await inContext(req, async (db) => {
      const b = dealBody.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return void reply.code(400).send({ error: "Add a name, an amount and a close date" });
      if (!(await canStartDeal(db))) return void reply.code(403).send({ error: "Deals start in your CRM. An admin can change that under CRM connection." });
      const today = new Date(now().getTime() - 86_400_000).toISOString().slice(0, 10);
      if (b.data.closeDate < today) return void reply.code(400).send({ error: "Pick a close date that hasn't passed" });
      const a = (await db.query<{ id: string }>("SELECT id FROM accounts WHERE id = $1", [req.params.id])).rows[0];
      if (!a) return void reply.code(404).send({ error: "Company not found" });
      const twin = (await db.query<{ id: string }>("SELECT id FROM deals WHERE account_id = $1 AND NOT is_closed AND lower(name) = lower($2)", [a.id, b.data.name])).rows[0];
      if (twin) return void reply.code(409).send({ error: "This company already has an open deal with that name" });
      const stage = (await openStages(db))[0]!.key;
      const id = (await db.query<{ id: string }>(
        "INSERT INTO deals (tenant_id, account_id, owner_id, name, amount, stage, close_date) VALUES ($1, $2, app_user_id(), $3, $4, $5, $6) RETURNING id", [req.ctx.tenantId, a.id, b.data.name, b.data.amount, stage, b.data.closeDate])).rows[0]!.id;
      const { betId, square } = b.data;
      if ((betId || square) && (await canEdit(db, a.id))) {
        const bet = betId ? (await db.query<{ id: string }>("SELECT id FROM account_bets WHERE id = $1 AND account_id = $2 AND dropped_at IS NULL", [betId, a.id])).rows[0]?.id
          : (await db.query<{ id: string }>("SELECT id FROM account_bets WHERE account_id = $1 AND unit = $2 AND (product_id = $3 OR ($3::uuid IS NULL AND product_name = $4)) AND dropped_at IS NULL", [a.id, square!.unit, square!.productId, square!.product])).rows[0]?.id;
        if (bet) await linkDeal(db, req.ctx, a.id, bet, id);
        if (square) await placeDeal(db, req.ctx.tenantId, a.id, id, square);
      }
      const toCrm = await queueForCrm(db, req.ctx, "deal", id);
      await audit(db, req.ctx, { actorType: "user", action: "deal.start", entityType: "deal", entityId: id, details: { accountId: a.id, toCrm } });
      return { id, toCrm };
    });
    if (!made) return reply;
    if (made.toCrm) void writeBackNow(pool, crm, req.ctx).catch((e) => req.log.error(e));
    return reply.code(201).send(made);
  });

  /** Won or lost, for a deal that no connected CRM keeps. The rest are closed in the CRM and arrive with the next sync. */
  app.post<{ Params: { id: string } }>("/deals/:id/close", async (req, reply) => {
    const done = await inContext(req, async (db) => {
      const b = z.object({ won: z.boolean() }).safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return void reply.code(400).send({ error: "Say if you won or lost it" });
      const d = (await db.query<{ id: string; crm_id: string | null }>("SELECT id, crm_id FROM deals WHERE id = $1 AND owner_id = app_user_id() AND NOT is_closed FOR UPDATE", [req.params.id])).rows[0];
      if (!d) return void reply.code(404).send({ error: "Open deal not found, or it isn't yours" });
      const name = await connectedCrm(db);
      if (d.crm_id && name) return void reply.code(409).send({ error: `Close this one in ${name}. Selverity picks it up from there.` });
      const at = now();
      await db.query("UPDATE deals SET is_closed = true, is_won = $2, stage = $3, close_date = $4, updated_at = now() WHERE id = $1", [d.id, b.data.won, b.data.won ? "closed_won" : "closed_lost", at.toISOString().slice(0, 10)]);
      await audit(db, req.ctx, { actorType: "user", action: b.data.won ? "deal.won" : "deal.lost", entityType: "deal", entityId: d.id, details: {} });
      if (!b.data.won) return { accountId: null, promises: 0, created: false };
      // A rep can't pick who looks after a customer, so the record is made the way a CRM sync makes it: by the company's system user.
      const sys = (await db.query<{ id: string }>("SELECT id FROM users WHERE is_system AND active LIMIT 1")).rows[0]?.id;
      if (!sys) return { accountId: null, promises: 0, created: false };
      await db.query("SELECT set_config('app.user_id', $1, true)", [sys]);
      const c = await makeCustomer(db, { ...req.ctx, userId: sys }, d.id, at);
      await db.query("SELECT set_config('app.user_id', $1, true)", [req.ctx.userId]);
      return c ?? { accountId: null, promises: 0, created: false };
    });
    if (!done) return reply;
    if (done.accountId) void writeBackNow(pool, crm, req.ctx).catch((e) => req.log.error(e));
    return done;
  });

  /** Correct what a won deal filled in: the yearly amount, the renewal date and who looks after them. */
  app.put<{ Params: { id: string } }>("/customers/:id", (req, reply) =>
    inContext(req, async (db) => {
      const b = customerBody.safeParse(req.body), id = req.params.id;
      if (!b.success || !Object.keys(b.data).length || !uuid.safeParse(id).success) return reply.code(400).send({ error: "Check the amount and the renewal date" });
      if (!(await canEditCustomer(db))) return reply.code(403).send({ error: "Only customer success and leaders change a customer" });
      const now = (await db.query<{ csm_id: string | null }>("SELECT csm_id FROM customer_profiles WHERE account_id = $1 FOR UPDATE", [id])).rows[0];
      if (!now) return reply.code(404).send({ error: "Customer not found" });
      const { arr, renewalDate, csmId } = b.data;
      const moving = csmId !== undefined && csmId !== now.csm_id;
      if (moving) {
        if (!(LEADER_ROLES as string[]).includes(await roleOf(db))) return reply.code(403).send({ error: "Only leaders change who looks after a customer" });
        if (csmId && !(await db.query("SELECT 1 FROM users WHERE id = $1 AND role = 'csm' AND active AND NOT is_system", [csmId])).rowCount) return reply.code(400).send({ error: "Pick someone in customer success" });
        await db.query("DELETE FROM account_team WHERE account_id = $1 AND role = 'csm' AND user_id = $2", [id, now.csm_id]);
        if (csmId) await db.query("INSERT INTO account_team (tenant_id, account_id, user_id, role) VALUES ($1, $2, $3, 'csm') ON CONFLICT DO NOTHING", [req.ctx.tenantId, id, csmId]);
      }
      await db.query(`UPDATE customer_profiles SET arr = coalesce($2, arr), renewal_date = CASE WHEN $3 THEN $4::date ELSE renewal_date END, csm_id = CASE WHEN $5 THEN $6::uuid ELSE csm_id END WHERE account_id = $1`,
        [id, arr ?? null, renewalDate !== undefined, renewalDate ?? null, moving, csmId ?? null]);
      await audit(db, req.ctx, { actorType: "user", action: "customer.edit", entityType: "account", entityId: id, details: b.data });
      return { ok: true };
    }));
};

/** People added to a company's plan go to the CRM too, when the admin turned that on. Returns whether any are waiting to go. */
export async function peopleToCrm(db: Db, ctx: { tenantId: string; userId: string }, accountId: string, names: string[]): Promise<boolean> {
  if (!names.length || !(await crmChoices(db)).peopleToCrm) return false;
  const rows = (await db.query<{ id: string }>("SELECT s.id FROM plan_stakeholders s JOIN account_plans p ON p.id = s.plan_id WHERE p.account_id = $1 AND lower(s.name) = ANY($2::text[])", [accountId, names.map((n) => n.toLowerCase())])).rows;
  let any = false;
  for (const r of rows) any = (await queueForCrm(db, ctx, "person", r.id)) || any;
  return any;
}
