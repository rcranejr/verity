import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { QUESTION_KEYS } from "@verity/core";
import { audit } from "@verity/db";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";

export const dealRoutes: FastifyPluginAsync<{ inContext: InContext }> = async (app, { inContext }) => {
  /** Deals the user may see, each with its truth score. */
  app.get("/deals", (req) =>
    inContext(req, async (db) => {
      const deals = (await db.query(`SELECT d.id, d.name, d.owner_id, u.name AS owner_name, d.amount, d.stage, d.close_date, d.is_closed, d.is_won
        FROM deals d JOIN users u ON u.id = d.owner_id ORDER BY d.is_closed, d.amount DESC`)).rows;
      const truth = await truthForDeals(db, deals.map((d) => d.id), await loadWeights(db));
      return deals.map((d) => ({ ...d, amount: Number(d.amount), truthScore: truth.get(d.id)!.score }));
    }),
  );

  /** The Deal Room: truth per question, score per methodology, and every piece of evidence with its source. */
  app.get<{ Params: { id: string } }>("/deals/:id", (req, reply) =>
    inContext(req, async (db) => {
      const id = z.string().uuid().safeParse(req.params.id);
      if (!id.success) return reply.code(400).send({ error: "Invalid deal ID" });
      const deal = (await db.query("SELECT d.*, u.name AS owner_name FROM deals d JOIN users u ON u.id = d.owner_id WHERE d.id = $1", [id.data])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      const truth = (await truthForDeals(db, [deal.id], await loadWeights(db))).get(deal.id)!;
      const evidence = (await db.query(
        `SELECT id, question_key, status, source_type, source_ref, source_url, speaker, quote, summary, occurred_at, created_by
         FROM evidence WHERE deal_id = $1 ORDER BY occurred_at DESC`, [deal.id],
      )).rows;
      const calls = (await db.query("SELECT id, source, title, occurred_at FROM calls WHERE deal_id = $1 ORDER BY occurred_at DESC", [deal.id])).rows;
      await audit(db, req.ctx, { actorType: "user", action: "deal.view", entityType: "deal", entityId: deal.id });
      return { deal: { ...deal, amount: Number(deal.amount) }, truth, evidence, calls };
    }),
  );

  /** A rep's own entry. Saved as "claimed" until a buyer source backs it up. */
  const repEntry = z.object({ questionKey: z.enum(QUESTION_KEYS as [string, ...string[]]), summary: z.string().min(3).max(2000) });
  app.post<{ Params: { id: string } }>("/deals/:id/entries", (req, reply) =>
    inContext(req, async (db) => {
      const body = repEntry.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: "Invalid entry", details: body.error.issues });
      const deal = (await db.query("SELECT id FROM deals WHERE id = $1", [req.params.id])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      const row = (await db.query(
        `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, summary, occurred_at, created_by)
         VALUES ($1,$2,$3,'claimed','rep_entry',$4,$5,now(),'user') RETURNING id`,
        [req.ctx.tenantId, deal.id, body.data.questionKey, `user:${req.ctx.userId}`, body.data.summary],
      )).rows[0];
      await audit(db, req.ctx, { actorType: "user", action: "evidence.rep_entry", entityType: "deal", entityId: deal.id, details: { questionKey: body.data.questionKey } });
      return reply.code(201).send({ id: row.id, status: "claimed" });
    }),
  );
};
