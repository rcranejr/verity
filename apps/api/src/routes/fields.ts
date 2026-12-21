import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { fieldValue, type FieldConcept } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { loadOntologyWithJourney } from "../ontology.js";

const concepts = { deal: "deals", account: "accounts" } as const satisfies Record<FieldConcept, string>;
const setBody = z.object({ value: z.unknown(), evidenceId: z.string().uuid().nullable().optional() });

/** The record, if the signed-in user can see it (row-level security decides). */
async function visible(db: Db, concept: FieldConcept, id: string) {
  if (!z.string().uuid().safeParse(id).success) return false;
  return (await db.query(`SELECT 1 FROM ${concepts[concept]} WHERE id = $1`, [id])).rowCount === 1;
}

/** Buyer evidence on a deal that can back a value: verified, and not a rep's own entry. */
async function buyerEvidence(db: Db, dealId: string) {
  return (await db.query<{ id: string; summary: string; quote: string | null; source_type: string; occurred_at: Date; question_key: string }>(
    `SELECT id, summary, quote, source_type, occurred_at, question_key FROM evidence
     WHERE deal_id = $1 AND status = 'verified' AND source_type <> 'rep_entry' ORDER BY occurred_at DESC LIMIT 50`, [dealId])).rows;
}

/**
 * Custom field values on deals and accounts. Anyone who can see the record can fill them in. A value counts as
 * verified only while it points to verified buyer evidence on the deal; everything else is claimed.
 */
export const fieldRoutes: FastifyPluginAsync<{ inContext: InContext }> = async (app, { inContext }) => {
  app.get<{ Params: { concept: string; id: string } }>("/records/:concept/:id/fields", (req, reply) =>
    inContext(req, async (db) => {
      const concept = req.params.concept as FieldConcept;
      if (!(concept in concepts) || !(await visible(db, concept, req.params.id))) return reply.code(404).send({ error: "Not found" });
      const { fields } = await loadOntologyWithJourney(db);
      const mine = fields.filter((f) => f.concept === concept);
      const values = (await db.query<{ field_key: string; value: unknown; evidence_id: string | null; verified: boolean; summary: string | null; quote: string | null; set_at: Date; set_by: string | null }>(
        `SELECT v.field_key, v.value, v.evidence_id, v.set_at, u.name AS set_by, e.summary, e.quote,
           (e.id IS NOT NULL AND e.status = 'verified' AND e.source_type <> 'rep_entry') AS verified
         FROM custom_field_values v LEFT JOIN evidence e ON e.id = v.evidence_id LEFT JOIN users u ON u.id = v.set_by
         WHERE v.concept = $1 AND v.record_id = $2`, [concept, req.params.id])).rows;
      const byKey = new Map(values.map((v) => [v.field_key, v]));
      return {
        fields: mine.map((f) => {
          const v = byKey.get(f.key);
          return { ...f, value: v?.value ?? null, status: v ? (v.verified ? "verified" : "claimed") : null,
            evidence: v?.verified ? { id: v.evidence_id, summary: v.summary, quote: v.quote } : null, setBy: v?.set_by ?? null, setAt: v?.set_at ?? null };
        }),
        evidence: concept === "deal" && mine.some((f) => f.needsProof) ? await buyerEvidence(db, req.params.id) : [],
      };
    }),
  );

  app.put<{ Params: { concept: string; id: string; key: string } }>("/records/:concept/:id/fields/:key", (req, reply) =>
    inContext(req, async (db) => {
      const concept = req.params.concept as FieldConcept;
      if (!(concept in concepts) || !(await visible(db, concept, req.params.id))) return reply.code(404).send({ error: "Not found" });
      const field = (await loadOntologyWithJourney(db)).fields.find((f) => f.concept === concept && f.key === req.params.key);
      if (!field) return reply.code(404).send({ error: "No such field" });
      const b = setBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid value" });
      const v = fieldValue(field, b.data.value);
      if (!v.ok) return reply.code(400).send({ error: v.problem });
      if (v.value === null) {
        await db.query("DELETE FROM custom_field_values WHERE concept = $1 AND record_id = $2 AND field_key = $3", [concept, req.params.id, field.key]);
        await audit(db, req.ctx, { actorType: "user", action: "field.clear", entityType: concept, entityId: req.params.id, details: { field: field.key } });
        return { value: null, status: null };
      }
      let evidenceId: string | null = null;
      if (b.data.evidenceId) {
        if (concept !== "deal") return reply.code(400).send({ error: "Only deal fields can point to buyer evidence" });
        if (!(await buyerEvidence(db, req.params.id)).some((e) => e.id === b.data.evidenceId))
          return reply.code(400).send({ error: "That isn't verified buyer evidence on this deal" });
        evidenceId = b.data.evidenceId;
      }
      await db.query(
        `INSERT INTO custom_field_values (tenant_id, concept, record_id, field_key, value, evidence_id, set_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, concept, record_id, field_key) DO UPDATE SET value = EXCLUDED.value, evidence_id = EXCLUDED.evidence_id, set_by = EXCLUDED.set_by, set_at = now()`,
        [req.ctx.tenantId, concept, req.params.id, field.key, JSON.stringify(v.value), evidenceId, req.ctx.userId]);
      const status = evidenceId ? "verified" : "claimed";
      await audit(db, req.ctx, { actorType: "user", action: "field.set", entityType: concept, entityId: req.params.id, details: { field: field.key, status, evidenceId } });
      return { value: v.value, status };
    }),
  );
};
