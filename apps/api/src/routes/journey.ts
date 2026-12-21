import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { CORE_RULES, EXTENSION_PUBLISHERS, GATE_ROLES, journeyMoves, journeyProblems, type GateDef, type JourneyDeal } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { loadOntologyWithJourney } from "../ontology.js";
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
const body = z.object({ gates, basedOn: z.string().max(40).default("custom"), note: z.string().max(500).default("") });

/** Open deals as the journey sees them: where each stands on the eight questions and the deal facts. */
export async function openDeals(db: Db): Promise<JourneyDeal[]> {
  const rows = (await db.query<{ id: string; name: string; amount: string; buyer: boolean; sent: boolean }>(
    `SELECT d.id, d.name, d.amount,
       EXISTS (SELECT 1 FROM evidence e WHERE e.deal_id = d.id AND e.source_type <> 'rep_entry') AS buyer,
       EXISTS (SELECT 1 FROM proposals p JOIN proposal_versions v ON v.proposal_id = p.id JOIN proposal_recipients r ON r.version_id = v.id WHERE p.deal_id = d.id) AS sent
     FROM deals d WHERE NOT d.is_closed`)).rows;
  const truth = await truthForDeals(db, rows.map((r) => r.id), await loadWeights(db));
  return rows.map((r) => ({ id: r.id, name: r.name, amount: Number(r.amount),
    state: { statuses: Object.fromEntries(truth.get(r.id)!.questions.map((q) => [q.key, q.status])), buyerEvidence: r.buyer, proposalSent: r.sent, isWon: false } }));
}

/** Both checks must pass: the code's plain-English rules and the SHACL core rules. */
export async function problemsWith(g: GateDef[]) {
  const code = journeyProblems(g);
  return code.length ? code : await checkJourney(g);
}

/**
 * The customer's own buyer journey (layer 3). Everyone can read it; admins and RevOps change it, starting from a
 * Verity template, and every change is checked against the core rules and previewed against real deals first.
 * The Claude builder will call these same routes.
 */
/** Only admins and RevOps change the journey, by hand or with Claude. */
export const canEdit = async (db: Db) =>
  (EXTENSION_PUBLISHERS as string[]).includes((await db.query<{ r: string }>("SELECT app_user_role()::text AS r")).rows[0]!.r);

export const journeyRoutes: FastifyPluginAsync<{ inContext: InContext }> = async (app, { inContext }) => {

  app.get("/journey", (req) =>
    inContext(req, async (db) => {
      const { doc, verityGates, journey } = await loadOntologyWithJourney(db);
      const saved = journey.kind === "custom"
        ? (await db.query<{ gates: GateDef[] }>("SELECT gates FROM tenant_journey_versions ORDER BY version DESC LIMIT 1")).rows[0]!.gates : doc.gates;
      const history = (await db.query(`SELECT j.version, j.based_on AS "basedOn", j.note, j.created_at AS "savedAt", u.name AS "savedBy", jsonb_array_length(j.gates) AS gates
        FROM tenant_journey_versions j LEFT JOIN users u ON u.id = j.created_by ORDER BY j.version DESC LIMIT 20`)).rows;
      return {
        ontologyVersion: doc.version, gates: saved, live: doc.gates, journey, canEdit: await canEdit(db),
        coreRules: CORE_RULES, roles: GATE_ROLES,
        templates: [{ key: "default", label: "Verity standard", description: "Verity's default journey.", gates: verityGates }, ...(doc.templates ?? [])],
        history,
      };
    }),
  );

  /** What a change would do, before anything is saved: broken rules, and which open deals would move. */
  app.post("/journey/preview", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await canEdit(db))) return reply.code(403).send({ error: "Only admins and RevOps can change the journey" });
      const b = body.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "That isn't a journey Verity can read", details: b.error.issues });
      const next = b.data.gates as GateDef[];
      const problems = await problemsWith(next);
      const { doc } = await loadOntologyWithJourney(db);
      const impact = problems.length ? null : journeyMoves(doc.gates, next, await openDeals(db));
      return { problems, impact: impact && { ...impact, moves: impact.moves.slice(0, 25) } };
    }),
  );

  app.put("/journey", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await canEdit(db))) return reply.code(403).send({ error: "Only admins and RevOps can change the journey" });
      const b = body.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "That isn't a journey Verity can read", details: b.error.issues });
      const next = b.data.gates as GateDef[];
      const problems = await problemsWith(next);
      if (problems.length) return reply.code(422).send({ error: "This journey breaks Verity's core rules", problems });
      const { doc } = await loadOntologyWithJourney(db);
      const impact = journeyMoves(doc.gates, next, await openDeals(db));
      const version = (await db.query<{ v: number }>("SELECT coalesce(max(version), 0) + 1 AS v FROM tenant_journey_versions")).rows[0]!.v;
      await db.query("INSERT INTO tenant_journey_versions (tenant_id, version, gates, based_on, note, created_by) VALUES ($1, $2, $3, $4, $5, $6)",
        [req.ctx.tenantId, version, JSON.stringify(next), b.data.basedOn, b.data.note, req.ctx.userId]);
      await audit(db, req.ctx, { actorType: "user", action: "journey.save", entityType: "journey", entityId: String(version),
        details: { version, basedOn: b.data.basedOn, gates: next.map((g) => g.label), movedBack: impact.back, movedForward: impact.forward } });
      return { version, impact: { back: impact.back, forward: impact.forward, unchanged: impact.unchanged } };
    }),
  );
};
