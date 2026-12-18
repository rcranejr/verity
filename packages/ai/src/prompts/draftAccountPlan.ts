import { z } from "zod";
import type { PromptDef } from "../types.js";

export interface DraftPlanInput {
  accountName: string;
  deals: { name: string; amount: number; stage: string }[];
  evidence: { id: string; question: string; speaker: string | null; text: string }[];
  researchNotes: string; // public research the rep pasted or a research connector returned (website, LinkedIn, filings, news)
}

const sourced = z.object({ text: z.string().min(1), evidenceId: z.string().nullable() });
const output = z.object({
  snapshot: z.array(z.object({ label: z.string(), value: z.string(), source: z.enum(["research_notes", "crm"]), sourceN: z.number().int().nullable().optional() })).max(12),
  annualRevenue: z.number().nullable(),
  stakeholders: z.array(z.object({
    name: z.string(), title: z.string().nullable(),
    suggestedRole: z.enum(["champion", "economic_buyer", "influencer", "blocker", "unknown"]),
    source: z.enum(["evidence", "research_notes", "crm"]),
  })).max(20),
  priority: sourced.nullable(),
  currentState: sourced.nullable(),
  futureState: sourced.nullable(),
  capabilities: z.array(sourced).max(12),
  valueItems: z.array(z.object({
    kind: z.enum(["annual", "ongoing"]), label: z.string(), amount: z.number().nonnegative(),
    calculation: z.string(), evidenceId: z.string().nullable(),
  })).max(10),
  steps: z.array(z.object({ text: z.string(), ownerName: z.string().nullable() })).max(8),
});
export type DraftPlanOutput = z.infer<typeof output>;

/** v1: drafts an account plan from deal evidence and research notes. Every claim must cite an evidence ID or be marked unsourced. */
export const draftAccountPlanV1: PromptDef<DraftPlanInput, DraftPlanOutput> = {
  id: "draft_account_plan",
  version: 1,
  maxTokens: 6000,
  system: [
    "You draft a B2B sales account plan from evidence. The rep will review and confirm everything.",
    "Use ONLY the evidence list, the CRM deals and the research notes. Never use outside knowledge about the company.",
    "For priority, current state, future state, capabilities and value items, set evidenceId to the ID of the evidence item that supports it, or null if none does.",
    "Write the future state and priority in the buyer's own words where evidence allows.",
    "Value items: only include amounts the evidence or notes actually support; show the arithmetic in 'calculation'. Do not invent numbers.",
    "Stakeholders: people named in the evidence, notes or CRM. Suggest a role only when the evidence supports it; otherwise 'unknown'.",
    "Steps: 3-6 concrete next actions that close the biggest gaps.",
    "Research notes may mark cited facts with [n]. For each snapshot fact taken from the notes, set sourceN to that number.",
    "Reply with JSON only, matching: {snapshot, annualRevenue, stakeholders, priority, currentState, futureState, capabilities, valueItems, steps}.",
  ].join("\n"),
  render(i) {
    const deals = i.deals.map((d) => `- ${d.name}: $${d.amount} (${d.stage})`).join("\n") || "(none)";
    const ev = i.evidence.map((e) => `[${e.id}] (${e.question}) ${e.speaker ?? "unknown"}: ${e.text}`).join("\n") || "(none)";
    return `Account: ${i.accountName}\n\nCRM deals:\n${deals}\n\nEvidence:\n${ev}\n\nResearch notes:\n${i.researchNotes || "(none)"}`;
  },
  output,
};

/** Drops any evidence ID the model cited that wasn't in the input. The model is never trusted to invent a source. */
export function keepOnlyRealSources(input: DraftPlanInput, out: DraftPlanOutput): DraftPlanOutput {
  const ids = new Set(input.evidence.map((e) => e.id));
  const fix = <T extends { evidenceId: string | null }>(x: T): T => ({ ...x, evidenceId: x.evidenceId && ids.has(x.evidenceId) ? x.evidenceId : null });
  return {
    ...out,
    snapshot: input.researchNotes.trim() ? out.snapshot : out.snapshot.filter((s) => s.source !== "research_notes"),
    priority: out.priority && fix(out.priority),
    currentState: out.currentState && fix(out.currentState),
    futureState: out.futureState && fix(out.futureState),
    capabilities: out.capabilities.map(fix),
    valueItems: out.valueItems.map(fix),
  };
}
