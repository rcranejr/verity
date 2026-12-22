import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  CORE_RULES, EXTENSION_PUBLISHERS, FIELD_CONCEPTS, FIELD_TYPES, GATE_ROLES, LAYER_RULES, VIBE_DRAFTERS, fieldChangeProblems, fieldChanges, journeyMoves, layerProblems,
  stageGaps, suggestStageGates, type CustomFieldDef, type CustomerLayer, type GateDef, type JourneyDeal, type SalesStage, type StageGates,
} from "@verity/core";
import { audit, type Db, type RequestContext } from "@verity/db";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { loadOntologyWithJourney, type LayerExtras } from "../ontology.js";
import { checkJourney } from "../shacl.js";

const requirement: z.ZodType<unknown> = z.lazy(() => z.union([
  z.object({ kind: z.literal("always") }),
  z.object({ kind: z.enum(["verified", "verified_or_claimed"]), question: z.string().max(40) }),
  z.object({ kind: z.literal("fact"), fact: z.string().max(40) }),
  z.object({ kind: z.enum(["all", "any"]), of: z.array(requirement).min(1).max(8) }),
]));
const gates = z.array(z.object({
  key: z.string().max(40), label: z.string().max(80), meaning: z.string().max(400).default(""),
  requires: requirement, role: z.enum(["start", "close_plan", "won"]).optional(), core: z.boolean().default(false),
})).max(20);
export const stageGatesSchema = z.record(z.string().max(40), z.string().max(40)).default({});
export const fieldsSchema = z.array(z.object({
  key: z.string().max(40), label: z.string().max(80), concept: z.enum(["deal", "account"]),
  type: z.enum(["text", "number", "date", "boolean", "choice"]), options: z.array(z.string().max(80)).max(40).optional(),
  help: z.string().max(400).optional(), needsProof: z.boolean().optional(),
})).max(60).default([]);
export const layerBody = z.object({ gates, stageGates: stageGatesSchema, fields: fieldsSchema, basedOn: z.string().max(40).default("custom"), note: z.string().max(500).default("") });

/** Open deals as the journey sees them: where each stands on the eight questions and the deal facts. */
export async function openDeals(db: Db): Promise<(JourneyDeal & { stage: string })[]> {
  const rows = (await db.query<{ id: string; name: string; amount: string; stage: string; buyer: boolean; sent: boolean }>(
    `SELECT d.id, d.name, d.amount, d.stage,
       EXISTS (SELECT 1 FROM evidence e WHERE e.deal_id = d.id AND e.source_type <> 'rep_entry') AS buyer,
       EXISTS (SELECT 1 FROM proposals p JOIN proposal_versions v ON v.proposal_id = p.id JOIN proposal_recipients r ON r.version_id = v.id WHERE p.deal_id = d.id) AS sent
     FROM deals d WHERE NOT d.is_closed`)).rows;
  const truth = await truthForDeals(db, rows.map((r) => r.id), await loadWeights(db));
  return rows.map((r) => ({ id: r.id, name: r.name, amount: Number(r.amount), stage: r.stage,
    state: { statuses: Object.fromEntries(truth.get(r.id)!.questions.map((q) => [q.key, q.status])), buyerEvidence: r.buyer, proposalSent: r.sent, isWon: false } }));
}

/** Both checks must pass: the code's plain-English rules and the SHACL core rules on the journey. */
export async function problemsWith(layer: CustomerLayer, stages: SalesStage[], valueCounts: Record<string, number> = {}, liveFields: CustomFieldDef[] = []) {
  const code = [...layerProblems(layer, stages), ...fieldChangeProblems(fieldChanges(liveFields, layer.fields, valueCounts))];
  return code.length ? code : await checkJourney(layer.gates);
}

/** How many records have a value in each custom field, keyed "concept.key". */
export async function fieldValueCounts(db: Db): Promise<Record<string, number>> {
  const rows = (await db.query<{ id: string; n: number }>("SELECT concept || '.' || field_key AS id, count(*)::int AS n FROM custom_field_values GROUP BY 1")).rows;
  return Object.fromEntries(rows.map((r) => [r.id, r.n]));
}

/** What a change would do: deals that move, deals whose stage is ahead of their evidence (before and after), fields touched. */
export async function layerImpact(db: Db, live: { doc: { gates: GateDef[] } } & LayerExtras, next: CustomerLayer, counts: Record<string, number>) {
  const deals = await openDeals(db);
  const moves = journeyMoves(live.doc.gates, next.gates, deals);
  const gaps = stageGaps(deals, next.stageGates, live.stages, next.gates);
  const gapsNow = stageGaps(deals, live.stageGates, live.stages, live.doc.gates);
  return {
    ...moves, moves: moves.moves.slice(0, 25),
    stageGaps: { count: gaps.length, amount: gaps.reduce((a, g) => a + g.amount, 0), before: gapsNow.length, deals: gaps.slice(0, 10) },
    fields: fieldChanges(live.fields, next.fields, counts),
  };
}

/** Makes a checked layer live as the next version, and records who did it and what moved. The caller has run problemsWith. */
export async function saveLayer(db: Db, ctx: RequestContext, live: { doc: { gates: GateDef[] } } & LayerExtras, next: CustomerLayer,
  o: { basedOn: string; note: string; counts: Record<string, number>; details?: Record<string, unknown> }) {
  const impact = await layerImpact(db, live, next, o.counts);
  const version = (await db.query<{ v: number }>("SELECT coalesce(max(version), 0) + 1 AS v FROM tenant_journey_versions")).rows[0]!.v;
  await db.query("INSERT INTO tenant_journey_versions (tenant_id, version, gates, stage_gates, fields, based_on, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    [ctx.tenantId, version, JSON.stringify(next.gates), JSON.stringify(next.stageGates), JSON.stringify(next.fields), o.basedOn, o.note, ctx.userId]);
  await audit(db, ctx, { actorType: "user", action: "journey.save", entityType: "journey", entityId: String(version),
    details: { version, basedOn: o.basedOn, gates: next.gates.map((g) => g.label), stageGates: next.stageGates, fields: next.fields.map((f) => `${f.concept}.${f.key}`),
      movedBack: impact.back, movedForward: impact.forward, stageGaps: impact.stageGaps.count, ...o.details } });
  return { version, impact };
}

/**
 * The customer's own buyer journey (layer 3). Everyone can read it; admins and RevOps change it, starting from a
 * Selverity template, and every change is checked against the core rules and previewed against real deals first.
 * The Claude builder will call these same routes.
 */
const roleIn = async (db: Db, roles: string[]) => roles.includes((await db.query<{ r: string }>("SELECT app_user_role()::text AS r")).rows[0]!.r);
/** Only admins and RevOps make a change live, by hand or with Claude. */
export const canEdit = (db: Db) => roleIn(db, EXTENSION_PUBLISHERS);
/** Every leader may draft a change in Vibe for them to publish. */
export const canDraft = (db: Db) => roleIn(db, VIBE_DRAFTERS);

export const journeyRoutes: FastifyPluginAsync<{ inContext: InContext }> = async (app, { inContext }) => {

  app.get("/journey", (req) =>
    inContext(req, async (db) => {
      const live = await loadOntologyWithJourney(db);
      const { doc, verityGates, journey, stages } = live;
      const savedRow = journey.kind === "custom"
        ? (await db.query<{ gates: GateDef[]; stage_gates: StageGates; fields: CustomFieldDef[] }>("SELECT gates, stage_gates, fields FROM tenant_journey_versions ORDER BY version DESC LIMIT 1")).rows[0]! : null;
      const saved = savedRow?.gates ?? doc.gates;
      const history = (await db.query(`SELECT j.version, j.based_on AS "basedOn", j.note, j.created_at AS "savedAt", u.name AS "savedBy", jsonb_array_length(j.gates) AS gates, jsonb_array_length(j.fields) AS fields
        FROM tenant_journey_versions j LEFT JOIN users u ON u.id = j.created_by ORDER BY j.version DESC LIMIT 20`)).rows;
      return {
        ontologyVersion: doc.version, gates: saved, live: doc.gates, journey, canEdit: await canEdit(db),
        // What's saved (shown in the editor), what's running (parts that break a core rule are set aside), and a
        // starting stage map for a customer who hasn't made one.
        stageGates: savedRow?.stage_gates ?? {}, fields: savedRow?.fields ?? [],
        running: { stageGates: live.stageGates, fields: live.fields }, suggestedStageGates: suggestStageGates(stages, saved), stages, fieldConcepts: FIELD_CONCEPTS, fieldTypes: FIELD_TYPES, fieldValues: await fieldValueCounts(db),
        coreRules: [...CORE_RULES, ...LAYER_RULES], roles: GATE_ROLES,
        templates: [{ key: "default", label: "Selverity standard", description: "Selverity's default journey.", gates: verityGates }, ...(doc.templates ?? [])],
        history,
      };
    }),
  );

  /** What a change would do, before anything is saved: broken rules, and which open deals would move. */
  app.post("/journey/preview", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await canEdit(db))) return reply.code(403).send({ error: "Only admins and RevOps can change the journey" });
      const b = layerBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "That isn't a journey Selverity can read", details: b.error.issues });
      const next: CustomerLayer = { gates: b.data.gates as GateDef[], stageGates: b.data.stageGates, fields: b.data.fields as CustomFieldDef[] };
      const live = await loadOntologyWithJourney(db);
      const counts = await fieldValueCounts(db);
      const problems = await problemsWith(next, live.stages, counts, live.fields);
      return { problems, impact: problems.length ? null : await layerImpact(db, live, next, counts) };
    }),
  );

  app.put("/journey", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await canEdit(db))) return reply.code(403).send({ error: "Only admins and RevOps can change the journey" });
      const b = layerBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "That isn't a journey Selverity can read", details: b.error.issues });
      const next: CustomerLayer = { gates: b.data.gates as GateDef[], stageGates: b.data.stageGates, fields: b.data.fields as CustomFieldDef[] };
      const live = await loadOntologyWithJourney(db);
      const counts = await fieldValueCounts(db);
      const problems = await problemsWith(next, live.stages, counts, live.fields);
      if (problems.length) return reply.code(422).send({ error: "This change breaks Selverity's core rules", problems });
      const { version, impact } = await saveLayer(db, req.ctx, live, next, { basedOn: b.data.basedOn, note: b.data.note, counts });
      return { version, impact: { back: impact.back, forward: impact.forward, unchanged: impact.unchanged, stageGaps: impact.stageGaps.count } };
    }),
  );
};
