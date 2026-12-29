import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { LEADER_ROLES } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";

const uuid = z.string().uuid();
const add = z.object({
  dealId: uuid.optional().nullable(), /** The play in an account plan this moves along. */ betId: uuid.optional().nullable(), ownerId: uuid.optional().nullable(), buyerName: z.string().trim().min(1).max(120).optional().nullable(), withId: uuid.optional().nullable(),
  text: z.string().trim().min(3).max(300), due: z.string().date(), onPage: z.boolean().default(false),
}).refine((x) => !(x.ownerId && x.buyerName) && (!(x.buyerName || x.onPage) || x.dealId));
const change = z.object({ kept: z.boolean().optional(), due: z.string().date().optional(), onPage: z.boolean().optional(), dropped: z.literal(true).optional(), answer: z.string().trim().min(1).max(500).optional() })
  .refine((x) => Object.keys(x).length === (x.answer === undefined ? 1 : 2) && (x.answer === undefined || x.kept === true));

const FIELDS = `p.id, p.deal_id AS "dealId", d.name AS deal, p.bet_id AS "betId", (SELECT a.name FROM account_bets b JOIN accounts a ON a.id = b.account_id WHERE b.id = p.bet_id) AS account, (SELECT b.account_id FROM account_bets b WHERE b.id = p.bet_id) AS "accountId", p.owner_id AS "ownerId", coalesce(p.buyer_name, u.name) AS who, p.buyer_name IS NOT NULL AS buyer, p.with_id AS "withId", p.text,
  p.due::text AS due, p.first_due::text AS "firstDue", (p.kept_at AT TIME ZONE 'UTC')::date::text AS "keptOn", p.kept_by AS "keptBy", p.on_page AS "onPage", p.created_at AS "createdAt",
  p.answer, p.owner_id IS NOT DISTINCT FROM app_user_id() AS mine, CASE WHEN p.with_id = p.created_by AND p.owner_id <> p.with_id THEN (SELECT name FROM users a WHERE a.id = p.with_id) END AS "askedBy",
  coalesce(p.owner_id = app_user_id() OR p.created_by = app_user_id() OR d.owner_id = app_user_id() OR p.owner_id IN (SELECT app_visible_user_ids()), false) AS "canChange"`;
const FROM = "FROM promises p LEFT JOIN users u ON u.id = p.owner_id LEFT JOIN deals d ON d.id = p.deal_id WHERE p.dropped_at IS NULL";

export const promiseRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  app.get<{ Params: { id: string } }>("/deals/:id/promises", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success || !(await db.query("SELECT 1 FROM deals WHERE id = $1", [req.params.id])).rowCount) return reply.code(404).send({ error: "Deal not found" });
      return (await db.query(`SELECT ${FIELDS} ${FROM} AND p.deal_id = $1 ORDER BY p.kept_at IS NOT NULL, p.due LIMIT 50`, [req.params.id])).rows;
    }),
  );

  /** What this person owes and is owed: their own open promises, their manager's to them, and their buyers'. */
  app.get("/promises/mine", (req) =>
    inContext(req, async (db) => (await db.query(
      `SELECT ${FIELDS} ${FROM} AND p.kept_at IS NULL AND (p.owner_id = app_user_id() OR p.with_id = app_user_id() OR (p.buyer_name IS NOT NULL AND d.owner_id = app_user_id() AND NOT d.is_closed)) ORDER BY p.due LIMIT 30`)).rows),
  );

  /** For a leader: the last month of promises by the people they lead, their own to those people, and the team's buyers. */
  app.get("/promises/team", (req, reply) =>
    inContext(req, async (db) => {
      const role = (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role;
      if (!(LEADER_ROLES as string[]).includes(role)) return reply.code(403).send({ error: "This is for managers and leaders" });
      return (await db.query(`SELECT ${FIELDS} ${FROM} AND (p.kept_at IS NULL OR p.due > $1::date - 35) AND (p.owner_id IN (SELECT app_visible_user_ids()) OR p.owner_id = app_user_id() OR p.buyer_name IS NOT NULL) ORDER BY p.due DESC LIMIT 300`, [now()])).rows;
    }),
  );

  app.post("/promises", (req, reply) =>
    inContext(req, async (db: Db) => {
      const b = add.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "A promise needs what, who and a date" });
      const x = b.data, today = now().toISOString().slice(0, 10);
      // A day's grace, because the person's own today can be behind the server's.
      if (x.due < new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10)) return reply.code(400).send({ error: "Pick a date that hasn't passed" });
      const owner = x.buyerName ? null : x.ownerId ?? req.ctx.userId;
      if (x.dealId && !(await db.query("SELECT 1 FROM deals WHERE id = $1", [x.dealId])).rowCount) return reply.code(404).send({ error: "Deal not found" });
      if (x.betId && !(await db.query("SELECT 1 FROM account_bets WHERE id = $1 AND dropped_at IS NULL", [x.betId])).rowCount) return reply.code(404).send({ error: "That play isn't in the plan any more" });
      if (owner && owner !== req.ctx.userId && !(await db.query("SELECT 1 FROM app_visible_user_ids() v WHERE v = $1::uuid", [owner])).rowCount) return reply.code(404).send({ error: "That person isn't on your team" });
      if (x.withId && !(await db.query("SELECT 1 FROM users WHERE id = $1 AND active", [x.withId])).rowCount) return reply.code(404).send({ error: "Person not found" });
      const row = (await db.query<{ id: string }>(
        `INSERT INTO promises (tenant_id, deal_id, owner_id, buyer_name, with_id, text, due, first_due, on_page, created_by, created_at, bet_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11) RETURNING id`,
        [req.ctx.tenantId, x.dealId ?? null, owner, x.buyerName ?? null, x.withId ?? null, x.text, x.due, x.onPage, req.ctx.userId, now(), x.betId ?? null])).rows[0]!;
      await audit(db, req.ctx, { actorType: "user", action: "promise.add", entityType: "promise", entityId: row.id, details: { dealId: x.dealId ?? null, due: x.due } });
      return reply.code(201).send({ id: row.id });
    }),
  );

  app.post<{ Params: { id: string } }>("/promises/:id", (req, reply) =>
    inContext(req, async (db) => {
      const b = change.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid change" });
      const x = b.data, at = now();
      const [set, args] = x.kept !== undefined ? ["kept_at = $2, kept_by = $3, answer = $4", [x.kept ? at : null, x.kept ? "us" : null, x.answer ?? null]] as const
        : x.due ? ["due = $2", [x.due]] as const : x.onPage !== undefined ? ["on_page = $2 AND deal_id IS NOT NULL", [x.onPage]] as const : ["dropped_at = $2", [at]] as const;
      const r = await db.query(`UPDATE promises SET ${set} WHERE id = $1 AND dropped_at IS NULL`, [req.params.id, ...args]);
      if (!r.rowCount) return reply.code(404).send({ error: "Promise not found, or it isn't yours to change" });
      await audit(db, req.ctx, { actorType: "user", action: "promise.change", entityType: "promise", entityId: req.params.id, details: x.answer === undefined ? x : { kept: true, answered: true } });
      return { ok: true };
    }),
  );
};
