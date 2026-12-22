import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import Anthropic from "@anthropic-ai/sdk";
import { CORE_RULES, LAYER_RULES, QUESTIONS, changeFromWords, describeChange, effectiveFeatures, sameLayerPart, type CustomFieldDef, type CustomerLayer, type GateDef } from "@verity/core";
import { buildJourneyV2, OutputError, type AiGateway, type BuildJourneyOutput } from "@verity/ai";
import type { Db } from "@verity/db";
import type { InContext } from "../app.js";
import { loadOntologyWithJourney } from "../ontology.js";
import { canDraft, fieldValueCounts, fieldsSchema, layerImpact, problemsWith, stageGatesSchema } from "./journey.js";

const turn = z.object({
  message: z.string().trim().min(1).max(2000),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) })).max(20).default([]),
  /** What's being discussed: the last proposal the person hasn't applied yet, or omitted for what's live. */
  working: z.object({ gates: z.array(z.any()).max(20), stageGates: stageGatesSchema, fields: fieldsSchema }).optional(),
});

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "g_$1").slice(0, 40) || "gate";

/** Claude's gates, tidied: missing keys made from labels, duplicates made unique, the code-only flag set. */
type Proposal = NonNullable<BuildJourneyOutput["proposal"]>;
type ProposedGate = NonNullable<Proposal["gates"]>[number];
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

/** Claude's fields, tidied the same way: keys made from labels, options only on pick-one fields. */
function tidyFields(fields: NonNullable<Proposal["fields"]>): CustomFieldDef[] {
  return fields.map((f) => {
    const key = /^[a-z][a-z0-9_]{1,39}$/.test(f.key) ? f.key : slug(f.label);
    return { key, label: f.label.trim(), concept: f.concept, type: f.type,
      ...(f.type === "choice" ? { options: (f.options ?? []).map((o) => o.trim()).filter(Boolean) } : {}),
      ...(f.help?.trim() ? { help: f.help.trim() } : {}), ...(f.needsProof && f.concept === "deal" ? { needsProof: true } : {}) };
  });
}

/** The whole layer a proposal describes: the parts Claude changed, and what's being discussed for the rest. */
function apply(p: Proposal, current: CustomerLayer): CustomerLayer {
  return {
    gates: p.gates ? tidy(p.gates) : current.gates,
    stageGates: p.stageGates ?? current.stageGates,
    fields: p.fields ? tidyFields(p.fields) : current.fields,
  };
}

export async function hasBuilder(db: Db) {
  const plan = (await db.query<{ plan: string }>("SELECT plan FROM tenants WHERE id = app_tenant_id()")).rows[0]?.plan ?? "starter";
  const overrides = Object.fromEntries((await db.query<{ feature: string; enabled: boolean }>("SELECT feature, enabled FROM tenant_feature_overrides")).rows.map((r) => [r.feature, r.enabled]));
  return effectiveFeatures(plan, overrides).includes("claude_builder");
}

/**
 * The Claude builder (layer 3, by conversation). A leader says what they want; Claude proposes changes to their
 * journey, stage map and custom fields; Selverity checks them against the core rules (in code and with SHACL), gives
 * Claude one chance to fix a broken proposal, and previews what it would do to open deals. Nothing is saved here:
 * an admin applies a proposal with the same PUT /journey a hand edit uses, or it goes through Vibe (routes/vibe.ts),
 * where a manager's draft waits for an admin or RevOps to publish it.
 */
export const builderRoutes: FastifyPluginAsync<{ inContext: InContext; gateway?: AiGateway }> = async (app, { inContext, gateway }) => {
  app.post("/builder/journey", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await canDraft(db))) return reply.code(403).send({ error: "Only managers, admins and RevOps can propose a change" });
      if (!(await hasBuilder(db))) return reply.code(403).send({ error: "The Claude builder isn't part of your plan" });
      const b = turn.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Say what you'd like to change" });

      const live = await loadOntologyWithJourney(db);
      const { doc, verityGates, stages } = live;
      const current: CustomerLayer = b.data.working
        ? { gates: b.data.working.gates as GateDef[], stageGates: b.data.working.stageGates, fields: b.data.working.fields as CustomFieldDef[] }
        : { gates: doc.gates, stageGates: live.stageGates, fields: live.fields };
      const input = {
        request: b.data.message, conversation: b.data.history, journey: current.gates, stages, stageGates: current.stageGates, fields: current.fields,
        templates: [{ key: "default", label: "Selverity standard", description: "Selverity's default journey.", gates: verityGates.map((g) => g.label) },
          ...(doc.templates ?? []).map((t) => ({ key: t.key, label: t.label, description: t.description, gates: t.gates.map((g) => g.label) }))],
        coreRules: [...CORE_RULES, ...LAYER_RULES], questions: QUESTIONS.map((q) => ({ key: q.key, label: q.label })),
      };

      const baseVersion = live.journey.version ?? 0;
      const counts = await fieldValueCounts(db);
      const check = (l: CustomerLayer) => problemsWith(l, stages, counts, live.fields);
      // What the change comes to against what's live, whoever worded it.
      const against = (l: CustomerLayer) => describeChange({ gates: doc.gates, stageGates: live.stageGates, fields: live.fields }, l, stages);
      /** The common changes, read from the words alone: used when Claude isn't connected or can't answer right now. */
      const inWords = async (notice: string | null) => {
        const w = changeFromWords(b.data.message, current, stages, [{ key: "default", label: "Selverity standard", description: "", gates: verityGates }, ...(doc.templates ?? [])]);
        const problems = w.layer ? await check(w.layer) : [];
        const reply = problems.length ? "That breaks one of Selverity's core rules, so it can't be used." : w.reply;
        return { by: "app" as const, baseVersion, notice, reply, rule: w.rule ?? null, proposal: w.layer ? {
          summary: w.summary!, ...w.layer, problems, attempts: 1, impact: problems.length ? null : await layerImpact(db, live, w.layer, counts), changes: against(w.layer),
          changed: { gates: !sameLayerPart(w.layer.gates, current.gates), stageGates: !sameLayerPart(w.layer.stageGates, current.stageGates), fields: !sameLayerPart(w.layer.fields, current.fields) } } : null };
      };
      if (!gateway) return inWords(null);

      let out: BuildJourneyOutput;
      try { out = (await gateway.run(db, req.ctx, buildJourneyV2, input, [])).output; }
      catch (e) { if (e instanceof OutputError || e instanceof Anthropic.APIError) return inWords("Claude couldn't answer just now, so Selverity read this from your words alone."); throw e; }

      let layer = out.proposal ? apply(out.proposal, current) : null;
      let problems = layer ? await check(layer) : [];
      let attempts = layer ? 1 : 0;
      // One chance to fix a proposal that breaks a core rule, with the rules it broke word for word.
      if (layer && problems.length) {
        try {
          const retry = (await gateway.run(db, req.ctx, buildJourneyV2, { ...input, problems, previous: layer }, [])).output;
          attempts++;
          if (retry.proposal) {
            const l2 = apply(retry.proposal, current);
            const p2 = await check(l2);
            if (p2.length < problems.length || !p2.length) { out = retry; layer = l2; problems = p2; }
          }
        } catch (e) { if (!(e instanceof OutputError)) throw e; }
      }
      const impact = layer && !problems.length ? await layerImpact(db, live, layer, counts) : null;
      const p = out.proposal;
      return {
        by: "claude" as const, baseVersion, notice: null, reply: out.reply, rule: null,
        proposal: layer && p ? {
          summary: p.summary, ...layer, problems, attempts, impact, changes: against(layer),
          changed: { gates: !!p.gates, stageGates: !!p.stageGates, fields: !!p.fields },
        } : null,
      };
    }),
  );
};
