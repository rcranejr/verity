import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { CORE_RULES, QUESTIONS, effectiveFeatures, journeyMoves, type GateDef } from "@verity/core";
import { buildJourneyV1, OutputError, type AiGateway, type BuildJourneyOutput } from "@verity/ai";
import type { Db } from "@verity/db";
import type { InContext } from "../app.js";
import { loadOntologyWithJourney } from "../ontology.js";
import { canEdit, openDeals, problemsWith } from "./journey.js";

const turn = z.object({
  message: z.string().trim().min(1).max(2000),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) })).max(20).default([]),
  /** The journey being discussed: the last proposal the admin hasn't applied yet, or omitted for the live one. */
  working: z.array(z.any()).max(20).optional(),
});

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "g_$1").slice(0, 40) || "gate";

/** Claude's gates, tidied: missing keys made from labels, duplicates made unique, the code-only flag set. */
type ProposedGate = NonNullable<BuildJourneyOutput["proposal"]>["gates"][number];
function tidy(gates: ProposedGate[]): GateDef[] {
  const seen = new Set<string>();
  return gates.map((g) => {
    let key = /^[a-z][a-z0-9_]{1,39}$/.test(g.key) ? g.key : slug(g.label);
    if (key.length < 2) key = `${key}_gate`;
    while (seen.has(key)) key = `${key.slice(0, 36)}_${seen.size}`;
    seen.add(key);
    return { key, label: g.label.trim(), meaning: g.meaning.trim(), requires: g.requires as GateDef["requires"], core: false, ...(g.role ? { role: g.role } : {}) };
  });
}

async function hasBuilder(db: Db) {
  const plan = (await db.query<{ plan: string }>("SELECT plan FROM tenants WHERE id = app_tenant_id()")).rows[0]?.plan ?? "starter";
  const overrides = Object.fromEntries((await db.query<{ feature: string; enabled: boolean }>("SELECT feature, enabled FROM tenant_feature_overrides")).rows.map((r) => [r.feature, r.enabled]));
  return effectiveFeatures(plan, overrides).includes("claude_builder");
}

/**
 * The Claude builder (layer 3, by conversation). An admin says what they want; Claude proposes a whole journey;
 * Verity checks it against the core rules (in code and with SHACL), gives Claude one chance to fix a broken
 * proposal, and previews what it would do to open deals. Nothing is saved here: the admin applies a proposal
 * with the same PUT /journey a hand edit uses.
 */
export const builderRoutes: FastifyPluginAsync<{ inContext: InContext; gateway?: AiGateway }> = async (app, { inContext, gateway }) => {
  app.post("/builder/journey", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await canEdit(db))) return reply.code(403).send({ error: "Only admins and RevOps can change the journey" });
      if (!(await hasBuilder(db))) return reply.code(403).send({ error: "The Claude builder isn't part of your plan" });
      if (!gateway) return reply.code(503).send({ error: "Claude isn't connected on this server" });
      const b = turn.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Say what you'd like to change" });

      const { doc, verityGates } = await loadOntologyWithJourney(db);
      const current = (b.data.working as GateDef[] | undefined) ?? doc.gates;
      const input = {
        request: b.data.message, conversation: b.data.history, journey: current,
        templates: [{ key: "default", label: "Verity standard", description: "Verity's default journey.", gates: verityGates.map((g) => g.label) },
          ...(doc.templates ?? []).map((t) => ({ key: t.key, label: t.label, description: t.description, gates: t.gates.map((g) => g.label) }))],
        coreRules: CORE_RULES, questions: QUESTIONS.map((q) => ({ key: q.key, label: q.label })),
      };

      let out: BuildJourneyOutput;
      try { out = (await gateway.run(db, req.ctx, buildJourneyV1, input, [])).output; }
      catch (e) { if (e instanceof OutputError) return reply.code(502).send({ error: "Claude's answer didn't come back in a form Verity could check. Try saying it another way." }); throw e; }

      let gates = out.proposal ? tidy(out.proposal.gates) : null;
      let problems = gates ? await problemsWith(gates) : [];
      let attempts = gates ? 1 : 0;
      // One chance to fix a proposal that breaks a core rule, with the rules it broke word for word.
      if (gates && problems.length) {
        try {
          const retry = (await gateway.run(db, req.ctx, buildJourneyV1, { ...input, problems, previous: gates }, [])).output;
          attempts++;
          if (retry.proposal) {
            const g2 = tidy(retry.proposal.gates);
            const p2 = await problemsWith(g2);
            if (p2.length < problems.length || !p2.length) { out = retry; gates = g2; problems = p2; }
          }
        } catch (e) { if (!(e instanceof OutputError)) throw e; }
      }
      const impact = gates && !problems.length ? journeyMoves(doc.gates, gates, await openDeals(db)) : null;
      return {
        reply: out.reply,
        proposal: gates && out.proposal ? {
          summary: out.proposal.summary, gates, problems, attempts,
          impact: impact && { ...impact, moves: impact.moves.slice(0, 25) },
        } : null,
      };
    }),
  );
};
