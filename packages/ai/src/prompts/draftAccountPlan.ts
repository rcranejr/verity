import { z } from "zod";
import type { PromptDef } from "../types.js";

export interface DraftPlanInput {
  accountName: string;
  deals: { name: string; amount: number; stage: string }[];
  evidence: { id: string; question: string; speaker: string | null; text: string }[];
  researchNotes: string; // public research the rep pasted or a research connector returned (website, LinkedIn, filings, news)
}

// Claude's JSON is read leniently where a variation is harmless (a number written as text, a missing optional field,
// a plain string where text-plus-source was asked for), and strictly where it matters (roles, sources, kinds).
const num = z.preprocess((v) => (typeof v === "string" ? Number(v.replace(/[^0-9.\-]/g, "")) : v), z.number());
const optStr = z.preprocess((v) => (v === undefined || v === "" ? null : v), z.string().nullable());
const sourced = z.preprocess(
  (v) => (typeof v === "string" ? { text: v, evidenceId: null } : v),
  z.object({ text: z.string().min(1), evidenceId: optStr }),
);
const optSourced = z.preprocess((v) => (v === undefined || v === "" ? null : v), sourced.nullable());
const list = <T extends z.ZodTypeAny>(item: T, max: number) =>
  z.preprocess((v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v.slice(0, max) : v), z.array(item));
const oneOf = <T extends string>(values: readonly [T, ...T[]], fallback: T) =>
  z.preprocess((v) => (typeof v === "string" && (values as readonly string[]).includes(v) ? v : fallback), z.enum(values));

const output = z.object({
  companyName: optStr.optional(),
  snapshot: list(z.object({
    label: z.string(), value: z.string(),
    source: oneOf(["research_notes", "crm"] as const, "research_notes"),
    sourceN: z.preprocess((v) => (v === undefined || v === "" ? null : v), num.nullable()).optional(),
  }), 12),
  annualRevenue: z.preprocess((v) => (v === undefined || v === "" ? null : v), num.nullable()),
  stakeholders: list(z.object({
    name: z.string(), title: optStr,
    suggestedRole: oneOf(["champion", "economic_buyer", "influencer", "blocker", "unknown"] as const, "unknown"),
    source: oneOf(["evidence", "research_notes", "crm"] as const, "research_notes"),
    sourceN: z.preprocess((v) => (v === undefined || v === "" ? null : v), num.nullable()).optional(),
  }), 20),
  priority: optSourced,
  currentState: optSourced,
  futureState: optSourced,
  capabilities: list(sourced, 12),
  valueItems: list(z.object({
    kind: oneOf(["annual", "ongoing"] as const, "annual"), label: z.string(), amount: num.pipe(z.number().nonnegative()),
    calculation: z.preprocess((v) => v ?? "", z.string()), evidenceId: optStr,
  }), 10),
  steps: list(z.preprocess((v) => (typeof v === "string" ? { text: v, ownerName: null } : v), z.object({ text: z.string(), ownerName: optStr })), 8),
});
export type DraftPlanOutput = z.infer<typeof output>;

/** v1: drafts an account plan from deal evidence and research notes. Every claim must cite an evidence ID or be marked unsourced. */
export const draftAccountPlanV1: PromptDef<DraftPlanInput, DraftPlanOutput> = {
  id: "draft_account_plan",
  version: 3,
  maxTokens: 16000,
  system: [
    "You draft a B2B sales account plan from evidence. The rep will review and confirm everything.",
    "Use ONLY the evidence list, the CRM deals and the research notes. Never use outside knowledge about the company.",
    "For priority, current state, future state, capabilities and value items, set evidenceId to the ID of the evidence item that supports it, or null if none does.",
    "Write the future state and priority in the buyer's own words where evidence allows.",
    "Value items: only include amounts the evidence or notes actually support; show the arithmetic in 'calculation'. Do not invent numbers.",
    "Stakeholders: people named in the evidence, notes or CRM. Suggest a role only when the evidence supports it; otherwise 'unknown'.",
    "Steps: 3-6 concrete next actions that close the biggest gaps.",
    "Research notes may mark cited facts with [n]. For each snapshot fact and each person taken from the notes, set sourceN to that number.",
    "companyName is the name the company uses for itself, from the notes, or null.",
    "If the sources say little about something, leave it empty (null or []). An empty field is better than a guess.",
    "Reply with one JSON object only, no other text, in exactly this shape:",
    JSON.stringify({
      companyName: "Example Freight",
      snapshot: [{ label: "Revenue", value: "$1.4B (2025)", source: "research_notes", sourceN: 1 }],
      annualRevenue: 1400000000,
      stakeholders: [{ name: "Dana Ortiz", title: "VP Operations", suggestedRole: "champion", source: "evidence", sourceN: null }],
      priority: { text: "...", evidenceId: "ev-id-or-null" },
      currentState: { text: "...", evidenceId: null },
      futureState: { text: "...", evidenceId: null },
      capabilities: [{ text: "...", evidenceId: null }],
      valueItems: [{ kind: "annual", label: "...", amount: 114400, calculation: "40 hrs x 52 weeks x $55", evidenceId: null }],
      steps: [{ text: "...", ownerName: null }],
    }),
    "source is one of research_notes or crm (snapshot), evidence, research_notes or crm (stakeholders). suggestedRole is champion, economic_buyer, influencer, blocker or unknown. kind is annual or ongoing.",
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
