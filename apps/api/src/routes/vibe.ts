import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { CORE_RULES, LAYER_RULES, VIBE_EXAMPLES, describeChange, mergeChange, type CustomFieldDef, type CustomerLayer, type GateDef, type StageGates } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { loadOntologyWithJourney } from "../ontology.js";
import { hasBuilder } from "./builder.js";
import { canDraft, canEdit, fieldValueCounts, layerBody, layerImpact, problemsWith, saveLayer } from "./journey.js";

type Live = Awaited<ReturnType<typeof loadOntologyWithJourney>>;
const liveLayer = (l: Live): CustomerLayer => ({ gates: l.doc.gates, stageGates: l.stageGates, fields: l.fields });

const draftBody = layerBody.omit({ basedOn: true, note: true }).extend({
  title: z.string().trim().min(1).max(300),
  reason: z.string().trim().max(500).default(""),
  /** The version this was drafted from, as GET /vibe or the proposal gave it: 0 when the customer had none yet. */
  baseVersion: z.number().int().min(0),
  /** Admins and RevOps can publish straight away; the change is still recorded. */
  publish: z.boolean().default(false),
});
const decision = z.object({ note: z.string().trim().max(500).default("") });

interface Row { id: string; title: string; reason: string; base: CustomerLayer; layer: CustomerLayer; status: string; created_by: string; author: string; created_at: Date;
  reviewer: string | null; reviewed_at: Date | null; review_note: string; published_version: number | null; mine: boolean }
const SELECT = `SELECT c.id, c.title, c.reason, c.base, c.layer, c.status, c.created_by, a.name AS author, c.created_at, r.name AS reviewer, c.reviewed_at, c.review_note, c.published_version,
  c.created_by = app_user_id() AS mine FROM vibe_changes c JOIN users a ON a.id = c.created_by LEFT JOIN users r ON r.id = c.reviewed_by`;

/** A waiting change against what's live now: what it does, what it breaks, and what changed underneath it. */
async function review(db: Db, live: Live, row: Pick<Row, "base" | "layer">, counts: Record<string, number>) {
  const { layer, conflicts } = mergeChange(row.base, row.layer, liveLayer(live));
  const problems = conflicts.length
    ? [`Someone changed the ${conflicts.join(" and ")} after this was drafted, so publishing it would undo their change. Draft it again from what's live now.`]
    : await problemsWith(layer, live.stages, counts, live.fields);
  return { layer, problems, changes: describeChange(liveLayer(live), layer, live.stages), impact: problems.length ? null : await layerImpact(db, live, layer, counts) };
}

/**
 * Selverity Vibe: a leader shapes Selverity to how their business works, by describing it (POST /builder/journey
 * proposes, and saves nothing). Here a proposal becomes a change that waits for an admin or RevOps, who see what it
 * does to real deals before publishing. The core rules are checked when it's drafted and again when it's published.
 */
export const vibeRoutes: FastifyPluginAsync<{ inContext: InContext; claude: boolean }> = async (app, { inContext, claude }) => {
  const NOT_YOURS = { error: "Only managers, admins and RevOps can use Vibe" };
  const NOT_PUBLISHER = { error: "Only admins and RevOps can decide a change" };

  app.get("/vibe", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await canDraft(db))) return reply.code(403).send(NOT_YOURS);
      if (!(await hasBuilder(db))) return reply.code(403).send({ error: "Vibe isn't part of your plan" });
      const live = await loadOntologyWithJourney(db);
      const counts = await fieldValueCounts(db);
      const rows = [
        ...(await db.query<Row>(`${SELECT} WHERE c.status = 'waiting' ORDER BY c.created_at LIMIT 25`)).rows,
        ...(await db.query<Row>(`${SELECT} WHERE c.status <> 'waiting' ORDER BY c.reviewed_at DESC LIMIT 10`)).rows,
      ];
      const changes = [];
      for (const r of rows) {
        const base = { id: r.id, title: r.title, reason: r.reason, status: r.status, author: r.author, mine: r.mine, at: r.created_at,
          reviewer: r.reviewer, reviewedAt: r.reviewed_at, reviewNote: r.review_note, version: r.published_version };
        if (r.status !== "waiting") { changes.push({ ...base, changes: describeChange(r.base, r.layer, live.stages), problems: [], impact: null }); continue; }
        const { layer: _, ...now } = await review(db, live, r, counts);
        changes.push({ ...base, ...now });
      }
      const versions = (await db.query(`SELECT j.version, j.note, j.created_at AS at, u.name AS by FROM tenant_journey_versions j LEFT JOIN users u ON u.id = j.created_by ORDER BY j.version DESC LIMIT 10`)).rows;
      return {
        canPublish: await canEdit(db), claude, version: live.journey.version ?? 0, examples: VIBE_EXAMPLES,
        live: { gates: live.doc.gates.map((g) => g.label), stages: Object.keys(live.stageGates).length, fields: live.fields.map((f) => f.label) },
        rules: [...CORE_RULES, ...LAYER_RULES], changes, versions,
      };
    }),
  );

  /** How many changes wait for the signed-in person to decide, for the menu. */
  app.get("/vibe/waiting", (req) =>
    inContext(req, async (db) => ({ count: (await canEdit(db)) && (await hasBuilder(db)) ? (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM vibe_changes WHERE status = 'waiting'")).rows[0]!.n : 0 })));

  app.post("/vibe/changes", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await canDraft(db))) return reply.code(403).send(NOT_YOURS);
      if (!(await hasBuilder(db))) return reply.code(403).send({ error: "Vibe isn't part of your plan" });
      const b = draftBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "That isn't a change Selverity can read", details: b.error.issues });
      if (b.data.publish && !(await canEdit(db))) return reply.code(403).send(NOT_PUBLISHER);
      const live = await loadOntologyWithJourney(db);
      if (b.data.baseVersion !== (live.journey.version ?? 0)) return reply.code(409).send({ error: "Someone published a change while you were working. Ask for yours again, so it builds on what's live now." });
      const base = liveLayer(live);
      const layer: CustomerLayer = { gates: b.data.gates as GateDef[], stageGates: b.data.stageGates, fields: b.data.fields as CustomFieldDef[] };
      const counts = await fieldValueCounts(db);
      const problems = await problemsWith(layer, live.stages, counts, live.fields);
      if (problems.length) return reply.code(422).send({ error: "This change breaks Selverity's core rules", problems });
      if (!describeChange(base, layer, live.stages).length) return reply.code(400).send({ error: "That's how Selverity already works, so there's nothing to change" });
      const id = (await db.query<{ id: string }>("INSERT INTO vibe_changes (tenant_id, title, reason, base, layer, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        [req.ctx.tenantId, b.data.title, b.data.reason, JSON.stringify(base), JSON.stringify(layer), req.ctx.userId])).rows[0]!.id;
      await audit(db, req.ctx, { actorType: "user", action: "vibe.draft", entityType: "vibe_change", entityId: id, details: { title: b.data.title } });
      if (!b.data.publish) return { id, status: "waiting", version: null };
      const { version } = await saveLayer(db, req.ctx, live, layer, { basedOn: "vibe", note: b.data.title, counts, details: { vibeChange: id } });
      await db.query("UPDATE vibe_changes SET status = 'published', reviewed_by = $2, reviewed_at = now(), published_version = $3 WHERE id = $1", [id, req.ctx.userId, version]);
      return { id, status: "published", version };
    }),
  );

  app.post<{ Params: { id: string; act: string } }>("/vibe/changes/:id/:act", (req, reply) =>
    inContext(req, async (db) => {
      const { id, act } = req.params;
      const b = decision.safeParse(req.body ?? {});
      if (!z.string().uuid().safeParse(id).success || !["publish", "decline", "withdraw"].includes(act)) return reply.code(404).send({ error: "Change not found" });
      if (!b.success) return reply.code(400).send({ error: "Keep the note under 500 characters" });
      const row = (await db.query<Row>(`${SELECT} WHERE c.id = $1`, [id])).rows[0];
      if (!row) return reply.code(404).send({ error: "Change not found" });
      if (act === "withdraw" ? !row.mine : !(await canEdit(db))) return reply.code(403).send(act === "withdraw" ? { error: "Only the person who drafted a change can take it back" } : NOT_PUBLISHER);
      // Two people deciding at once: the second one waits here, then finds it's no longer waiting.
      const open = (await db.query("SELECT 1 FROM vibe_changes WHERE id = $1 AND status = 'waiting' FOR UPDATE", [id])).rowCount;
      if (!open) return reply.code(409).send({ error: "This change was already decided" });
      let version: number | null = null;
      if (act === "publish") {
        const live = await loadOntologyWithJourney(db);
        const counts = await fieldValueCounts(db);
        const now = await review(db, live, row, counts);
        if (now.problems.length) return reply.code(422).send({ error: "This change can't go live as it is", problems: now.problems });
        version = (await saveLayer(db, req.ctx, live, now.layer, { basedOn: "vibe", note: row.title, counts, details: { vibeChange: id, draftedBy: row.created_by } })).version;
      }
      const status = act === "publish" ? "published" : act === "decline" ? "declined" : "withdrawn";
      await db.query("UPDATE vibe_changes SET status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4, published_version = $5 WHERE id = $1", [id, status, req.ctx.userId, b.data.note, version]);
      if (act !== "publish") await audit(db, req.ctx, { actorType: "user", action: `vibe.${act}`, entityType: "vibe_change", entityId: id, details: { title: row.title, note: b.data.note } });
      return { id, status, version };
    }),
  );

  /** An earlier version as a proposal, so going back is reviewed like any other change. */
  app.get<{ Params: { version: string } }>("/vibe/versions/:version", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await canDraft(db))) return reply.code(403).send(NOT_YOURS);
      const v = Number(req.params.version);
      const row = Number.isInteger(v) && v > 0 && v < 1e6 ? (await db.query<{ gates: GateDef[]; stage_gates: StageGates; fields: CustomFieldDef[] }>("SELECT gates, stage_gates, fields FROM tenant_journey_versions WHERE version = $1", [v])).rows[0] : undefined;
      if (!row) return reply.code(404).send({ error: "Version not found" });
      const live = await loadOntologyWithJourney(db);
      const counts = await fieldValueCounts(db);
      const layer: CustomerLayer = { gates: row.gates, stageGates: row.stage_gates, fields: row.fields };
      const problems = await problemsWith(layer, live.stages, counts, live.fields);
      return { baseVersion: live.journey.version ?? 0, summary: `Go back to version ${v}`, ...layer, problems, changes: describeChange(liveLayer(live), layer, live.stages), impact: problems.length ? null : await layerImpact(db, live, layer, counts) };
    }),
  );
};
