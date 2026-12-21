import type { FastifyPluginAsync } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { QUESTION_KEYS } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";

const uuid = z.string().uuid();
const token = z.string().regex(/^[0-9a-f]{64}$/);
const qk = z.enum(QUESTION_KEYS as [string, ...string[]]);
const sendBody = z.object({
  buyerName: z.string().trim().min(1).max(120),
  buyerTitle: z.string().trim().max(120).optional().nullable(),
  buyerEmail: z.string().trim().email().max(200).optional().nullable().or(z.literal("")),
  intro: z.string().trim().max(1000).optional().nullable(),
  items: z.array(z.object({ questionKey: qk, statement: z.string().trim().min(3).max(500) })).min(1).max(10),
});
const answerBody = z.object({
  answers: z.array(z.object({ id: uuid, answer: z.enum(["confirmed", "corrected"]), correction: z.string().max(1000).optional().nullable() })).max(20),
  note: z.string().max(2000).optional().nullable(),
});

/**
 * What the rep would ask the buyer to confirm: the latest claim on each question no buyer has
 * verified yet (a rep entry, or a line Claude read that the buyer didn't say outright). Rules, no AI.
 */
export async function confirmDraft(db: Db, dealId: string) {
  const rows = (await db.query<{ question_key: string; summary: string; quote: string | null; status: string; source_type: string }>(
    `SELECT DISTINCT ON (e.question_key) e.question_key, e.summary, e.quote, e.status, e.source_type
     FROM evidence e
     WHERE e.deal_id = $1 AND e.status = 'claimed' AND e.summary NOT LIKE '%Waiting for the buyer''s own words.'   -- a placeholder, nothing to confirm
       AND NOT EXISTS (SELECT 1 FROM evidence v WHERE v.deal_id = e.deal_id AND v.question_key = e.question_key AND v.status = 'verified')
     ORDER BY e.question_key, e.occurred_at DESC, e.created_at DESC`, [dealId])).rows;
  const order = QUESTION_KEYS as string[];
  return rows.sort((a, b) => order.indexOf(a.question_key) - order.indexOf(b.question_key))
    .map((r) => ({ questionKey: r.question_key, statement: (r.summary.length <= 500 ? r.summary : `${r.summary.slice(0, 497)}...`) }));
}

/** The rep's side: draft, send, see answers, withdraw. */
export const confirmRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  app.get<{ Params: { id: string } }>("/deals/:id/confirm", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Deal not found" });
      const deal = (await db.query<{ id: string; owner_id: string }>("SELECT id, owner_id FROM deals WHERE id = $1", [req.params.id])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      const reqs = (await db.query<{ id: string; token: string; buyer_name: string; buyer_title: string | null; created_at: Date; opened_at: Date | null;
        completed_at: Date | null; expired: boolean; buyer_note: string | null; created_by: string }>(
        "SELECT *, expires_at <= now() AS expired FROM confirm_requests WHERE deal_id = $1 ORDER BY created_at DESC LIMIT 10", [deal.id])).rows;
      const items = reqs.length ? (await db.query<{ request_id: string; question_key: string; statement: string; answer: string | null; correction: string | null }>(
        "SELECT request_id, question_key, statement, answer, correction FROM confirm_items WHERE request_id = ANY($1::uuid[]) ORDER BY position", [reqs.map((r) => r.id)])).rows : [];
      const mine = deal.owner_id === req.ctx.userId;
      return {
        canSend: mine,
        draft: mine ? await confirmDraft(db, deal.id) : [],
        requests: reqs.map((r) => ({
          id: r.id, buyerName: r.buyer_name, buyerTitle: r.buyer_title, createdAt: r.created_at, openedAt: r.opened_at, completedAt: r.completed_at,
          expired: r.expired, note: r.buyer_note,
          // Only the sender gets the link back; anyone else who can see the deal sees the answers.
          link: r.created_by === req.ctx.userId ? `/c/${r.token}` : null,
          items: items.filter((i) => i.request_id === r.id).map((i) => ({ questionKey: i.question_key, statement: i.statement, answer: i.answer, correction: i.correction })),
        })),
      };
    }),
  );

  app.post<{ Params: { id: string } }>("/deals/:id/confirm", (req, reply) =>
    inContext(req, async (db) => {
      const b = sendBody.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Add the buyer's name and at least one thing to confirm", details: b.success ? undefined : b.error.issues });
      const deal = (await db.query<{ id: string; owner_id: string }>("SELECT id, owner_id FROM deals WHERE id = $1", [req.params.id])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      if (deal.owner_id !== req.ctx.userId) return reply.code(403).send({ error: "Only the deal owner sends Buyer Confirm links" });
      const x = b.data;
      const r = (await db.query<{ id: string; token: string }>(
        `INSERT INTO confirm_requests (tenant_id, deal_id, buyer_name, buyer_title, buyer_email, intro, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, token`,
        [req.ctx.tenantId, deal.id, x.buyerName, x.buyerTitle || null, x.buyerEmail || null, x.intro || null, req.ctx.userId, now()])).rows[0]!;
      for (const [i, it] of x.items.entries())
        await db.query("INSERT INTO confirm_items (tenant_id, request_id, position, question_key, statement) VALUES ($1,$2,$3,$4,$5)",
          [req.ctx.tenantId, r.id, i, it.questionKey, it.statement]);
      await audit(db, req.ctx, { actorType: "user", action: "confirm.send", entityType: "deal", entityId: deal.id, details: { items: x.items.length } });
      return reply.code(201).send({ id: r.id, link: `/c/${r.token}` });
    }),
  );

  app.post<{ Params: { id: string } }>("/confirm/:id/withdraw", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Not found" });
      const n = (await db.query("UPDATE confirm_requests SET expires_at = now() WHERE id = $1 AND created_by = app_user_id()", [req.params.id])).rowCount;
      if (!n) return reply.code(404).send({ error: "Not found" });
      await audit(db, req.ctx, { actorType: "user", action: "confirm.withdraw", entityType: "confirm_request", entityId: req.params.id });
      return { ok: true };
    }),
  );
};

/** The buyer's side. No sign-in: the private token is the key, and it only reaches its own request. */
export const publicConfirmRoutes: FastifyPluginAsync<{ pool: pg.Pool }> = async (app, { pool }) => {
  app.get<{ Params: { token: string } }>("/c/:token", async (req, reply) => {
    if (!token.safeParse(req.params.token).success) return reply.code(404).send({ error: "This link isn't valid" });
    const r = (await pool.query("SELECT confirm_for_token($1) AS c", [req.params.token])).rows[0]?.c;
    if (!r) return reply.code(404).send({ error: "This link isn't valid" });
    await pool.query("SELECT confirm_opened($1)", [req.params.token]);
    return r;
  });
  app.post<{ Params: { token: string } }>("/c/:token", async (req, reply) => {
    const b = answerBody.safeParse(req.body);
    if (!b.success || !token.safeParse(req.params.token).success) return reply.code(400).send({ error: "Invalid" });
    const r = (await pool.query("SELECT confirm_answer($1, $2::jsonb, $3) AS r", [req.params.token, JSON.stringify(b.data.answers), b.data.note ?? null])).rows[0]?.r;
    return r ?? reply.code(404).send({ error: "This link has expired or isn't valid" });
  });
};
