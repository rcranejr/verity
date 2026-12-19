import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";

const uuid = z.string().uuid();
const LEADS = ["manager", "vp", "revops", "admin"];
const DAY = 86_400_000;
const techEdit = z.object({ status: z.enum(["verified", "claimed", "missing"]), detail: z.string().max(1000).nullable().optional() })
  .refine((b) => b.status !== "verified" || (b.detail ?? "").trim().length > 0, { message: "A verified item needs the buyer's words or the source" });
const seRequest = z.object({ dealId: uuid, kind: z.enum(["demo", "security", "integration", "poc", "rfp", "other"]), ask: z.string().min(3).max(500), dueDate: z.string().date().nullable().optional() });
const owner = z.object({ owner: z.enum(["ae", "csm"]) });
const act = z.object({ action: z.enum(["hand", "draft", "dismiss"]) });

const role = async (db: Db) => (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role;

export const teamRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  /** The SE Workbench: requests sorted by dollars at stake, technical wins, and the next demo's prep. */
  app.get("/se/workbench", (req, reply) =>
    inContext(req, async (db) => {
      const r = await role(db);
      if (r !== "se" && !LEADS.includes(r)) return reply.code(403).send({ error: "The SE Workbench is for solutions engineers and their leaders" });
      const at = now();
      const deals = (await db.query<{ id: string; name: string; amount: string; owner_name: string; rep_category: string | null; close_date: Date | null }>(
        `SELECT d.id, d.name, d.amount, u.name AS owner_name, d.rep_category, d.close_date FROM deals d JOIN users u ON u.id = d.owner_id
         WHERE NOT d.is_closed AND ($1 <> 'se' OR d.id IN (SELECT deal_id FROM deal_team WHERE user_id = app_user_id()))
         ORDER BY d.amount DESC`, [r])).rows;
      const ids = deals.map((d) => d.id);
      const requests = (await db.query(
        `SELECT q.id, q.deal_id, q.kind, q.ask, q.due_date::text AS due_date, q.status, q.assigned_to = app_user_id() AS mine, a.name AS assigned_name
         FROM se_requests q LEFT JOIN users a ON a.id = q.assigned_to WHERE q.deal_id = ANY($1::uuid[]) AND q.status <> 'done'`, [ids])).rows;
      const items = (await db.query("SELECT id, deal_id, key, label, status, detail FROM tech_win_items WHERE deal_id = ANY($1::uuid[]) ORDER BY position", [ids])).rows;
      const preps = (await db.query(
        `SELECT p.id, p.deal_id, p.title, p.closing_question, p.items, p.story, a.occurred_at AS meeting_at
         FROM demo_preps p LEFT JOIN activities a ON a.id = p.activity_id WHERE p.deal_id = ANY($1::uuid[]) ORDER BY a.occurred_at NULLS LAST`, [ids])).rows;
      const byId = new Map(deals.map((d) => [d.id, d]));
      const wins = deals.filter((d) => items.some((i) => i.deal_id === d.id)).map((d) => {
        const mine = items.filter((i) => i.deal_id === d.id);
        const verified = mine.filter((i) => i.status === "verified").length;
        return { dealId: d.id, name: d.name, amount: Number(d.amount), owner: d.owner_name, repCategory: d.rep_category, verified, total: mine.length, items: mine,
          atRisk: ["commit", "best_case"].includes(d.rep_category ?? "") && verified < mine.length };
      });
      return {
        supported: { pipeline: deals.reduce((a, d) => a + Number(d.amount), 0), deals: deals.length, aes: new Set(deals.map((d) => d.owner_name)).size },
        atRisk: wins.filter((w) => w.atRisk).map((w) => ({ name: w.name, amount: w.amount })),
        verifiedItems: items.filter((i) => i.status === "verified").length, totalItems: items.length,
        requests: requests.map((q) => { const d = byId.get(q.deal_id)!; return { ...q, dealName: d.name, owner: d.owner_name, amount: Number(d.amount), repCategory: d.rep_category }; })
          .sort((a, b) => b.amount - a.amount || String(a.due_date).localeCompare(String(b.due_date))),
        wins,
        preps: preps.map((p) => ({ ...p, dealName: byId.get(p.deal_id)?.name ?? null, upcoming: p.meeting_at ? new Date(p.meeting_at).getTime() > at.getTime() - DAY : false })),
      };
    }),
  );

  app.post<{ Params: { id: string } }>("/se/requests/:id/take", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Request not found" });
      if ((await role(db)) !== "se") return reply.code(403).send({ error: "Only solutions engineers take requests" });
      const r = await db.query("UPDATE se_requests SET assigned_to = app_user_id(), status = 'taken' WHERE id = $1 AND status = 'open' RETURNING deal_id", [req.params.id]);
      if (!r.rowCount) return reply.code(409).send({ error: "Already taken, or not found" });
      await audit(db, req.ctx, { actorType: "user", action: "se_request.take", entityType: "se_request", entityId: req.params.id, details: {} });
      return { ok: true };
    }),
  );

  /** A rep asks for SE help on their own deal. */
  app.post("/se/requests", (req, reply) =>
    inContext(req, async (db) => {
      const b = seRequest.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid request" });
      const mine = (await db.query("SELECT 1 FROM deals WHERE id = $1 AND owner_id = app_user_id()", [b.data.dealId])).rowCount;
      if (!mine) return reply.code(404).send({ error: "Deal not found, or it isn't yours" });
      const row = (await db.query("INSERT INTO se_requests (tenant_id, deal_id, kind, ask, requested_by, due_date) VALUES ($1,$2,$3,$4,app_user_id(),$5) RETURNING id",
        [req.ctx.tenantId, b.data.dealId, b.data.kind, b.data.ask, b.data.dueDate ?? null])).rows[0];
      await audit(db, req.ctx, { actorType: "user", action: "se_request.create", entityType: "deal", entityId: b.data.dealId, details: { kind: b.data.kind } });
      return reply.code(201).send(row);
    }),
  );

  /** An SE on the deal (or the deal's owner) updates a technical win item. "Verified" needs the buyer's words or the source. */
  app.patch<{ Params: { id: string } }>("/se/tech-win/:id", (req, reply) =>
    inContext(req, async (db) => {
      const b = techEdit.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? "Invalid change" });
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Item not found" });
      const r = await db.query(
        `UPDATE tech_win_items t SET status = $2, detail = coalesce($3, t.detail) FROM deals d
         WHERE t.id = $1 AND d.id = t.deal_id AND (d.owner_id = app_user_id() OR EXISTS (SELECT 1 FROM deal_team m WHERE m.deal_id = d.id AND m.user_id = app_user_id()))
         RETURNING t.deal_id`, [req.params.id, b.data.status, b.data.detail ?? null]);
      if (!r.rowCount) return reply.code(404).send({ error: "Item not found, or you're not on this deal" });
      await audit(db, req.ctx, { actorType: "user", action: "tech_win.update", entityType: "deal", entityId: r.rows[0].deal_id, details: b.data });
      return { ok: true };
    }),
  );

  /** Customers the person can see: their book for a CSM, their team's customers for leaders. */
  app.get("/customers", (req) =>
    inContext(req, async (db) => (await db.query(
      `SELECT c.account_id AS id, a.name, c.arr, c.seats, c.renewal_date::text AS renewal_date, c.health_source, c.health_score, c.health_label, u.name AS csm_name,
              (SELECT coalesce(sum(amount_at_risk), 0) FROM customer_promises p WHERE p.account_id = c.account_id AND p.status = 'at_risk') AS at_risk,
              (SELECT coalesce(sum(value), 0) FROM expansion_signals e WHERE e.account_id = c.account_id AND e.status = 'open') AS expansion
       FROM customer_profiles c JOIN accounts a ON a.id = c.account_id LEFT JOIN users u ON u.id = c.csm_id ORDER BY c.renewal_date NULLS LAST`)).rows
      .map((r) => ({ ...r, arr: Number(r.arr), at_risk: Number(r.at_risk), expansion: Number(r.expansion) }))),
  );

  /** One customer: the renewal three ways, the promise ledger, expansion signals, the team and the 4Vs. */
  app.get<{ Params: { id: string } }>("/customers/:id", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Customer not found" });
      const c = (await db.query(
        `SELECT c.*, c.renewal_date::text AS renewal_text, c.customer_since::text AS since_text, a.name, o.name AS ae_name, u.name AS csm_name FROM customer_profiles c JOIN accounts a ON a.id = c.account_id
         LEFT JOIN users o ON o.id = a.owner_id LEFT JOIN users u ON u.id = c.csm_id WHERE c.account_id = $1`, [req.params.id])).rows[0];
      if (!c) return reply.code(404).send({ error: "Customer not found" });
      const promises = (await db.query("SELECT id, promise, source, today, status, amount_at_risk FROM customer_promises WHERE account_id = $1 ORDER BY position", [req.params.id])).rows
        .map((p) => ({ ...p, amount_at_risk: Number(p.amount_at_risk) }));
      const signals = (await db.query("SELECT id, title, source, quote, value, status FROM expansion_signals WHERE account_id = $1 AND status <> 'dismissed' ORDER BY value DESC", [req.params.id])).rows
        .map((s) => ({ ...s, value: Number(s.value) }));
      const se = (await db.query<{ name: string }>("SELECT u.name FROM account_team t JOIN users u ON u.id = t.user_id WHERE t.account_id = $1 AND t.role = 'se'", [req.params.id])).rows[0]?.name ?? null;
      const arr = Number(c.arr);
      const atRisk = promises.filter((p) => p.status === "at_risk").reduce((a, p) => a + p.amount_at_risk, 0);
      const r = await role(db);
      const days = c.renewal_date ? Math.ceil((new Date(c.renewal_date).getTime() - now().getTime()) / DAY) : null;
      const proven = promises.filter((p) => p.status === "proven" || p.status === "delivered").length;
      return {
        id: c.account_id, name: c.name, arr, seats: c.seats, customerSince: c.since_text, renewalDate: c.renewal_text, daysToRenewal: days,
        team: { ae: c.ae_name, csm: c.csm_name, se },
        renewal: {
          csmCall: c.renewal_call === null ? null : Number(c.renewal_call),
          health: c.health_source ? { source: c.health_source, score: c.health_score, label: c.health_label } : null,
          evidence: Math.max(0, arr - atRisk), atRisk, disagreement: c.disagreement, nextMove: c.next_move,
        },
        promises, signals, expansionOwner: c.expansion_owner,
        canEditOwner: r === "csm" || LEADS.includes(r),
        fourVs: {
          value: `${proven} of ${promises.length} promises kept`,
          vision: c.next_move ? "Next business unit named" : "No expansion path yet",
          velocity: days === null ? "No renewal date" : `${days} days to renewal`,
          volume: `$${Math.round(signals.filter((s) => s.status === "open").reduce((a, s) => a + s.value, 0) / 1000)}K expansion open`,
        },
      };
    }),
  );

  app.put<{ Params: { id: string } }>("/customers/:id/expansion-owner", (req, reply) =>
    inContext(req, async (db) => {
      const b = owner.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Choose ae or csm" });
      const r = await role(db);
      if (r !== "csm" && !LEADS.includes(r)) return reply.code(403).send({ error: "Only customer success and leaders set who owns expansion" });
      const res = await db.query("UPDATE customer_profiles SET expansion_owner = $2 WHERE account_id = $1", [req.params.id, b.data.owner]);
      if (!res.rowCount) return reply.code(404).send({ error: "Customer not found" });
      await audit(db, req.ctx, { actorType: "user", action: "customer.expansion_owner", entityType: "account", entityId: req.params.id, details: b.data });
      return { ok: true };
    }),
  );

  /** Act on an expansion signal: hand it to the AE, save it as a draft expansion deal, or dismiss it. */
  app.post<{ Params: { id: string; sid: string } }>("/customers/:id/expansion/:sid", (req, reply) =>
    inContext(req, async (db) => {
      const b = act.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success || !uuid.safeParse(req.params.sid).success) return reply.code(400).send({ error: "Invalid action" });
      const status = { hand: "handed", draft: "drafted", dismiss: "dismissed" }[b.data.action];
      const res = await db.query("UPDATE expansion_signals SET status = $3, acted_by = app_user_id(), acted_at = $4 WHERE id = $2 AND account_id = $1 AND status = 'open'",
        [req.params.id, req.params.sid, status, now()]);
      if (!res.rowCount) return reply.code(409).send({ error: "Already acted on, or not found" });
      await audit(db, req.ctx, { actorType: "user", action: `expansion.${b.data.action}`, entityType: "account", entityId: req.params.id, details: { signalId: req.params.sid } });
      return { ok: true, status };
    }),
  );
};
