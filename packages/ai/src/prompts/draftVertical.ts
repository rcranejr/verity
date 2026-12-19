import { z } from "zod";
import type { PromptDef } from "../types.js";

export interface DraftVerticalInput {
  name: string;
  parentPath: string;                 // e.g. "Transportation & logistics > Trucking"
  naics: string[];
  synonyms: string[];
  sizeUnit: string | null;
  inherited: { kind: string; text: string }[];   // what the parent already says
  terms: { kind: string; name: string }[];       // the shared vocabulary to use
}

const kind = z.enum(["role", "buying", "step", "calendar", "trigger", "measure", "proof", "objection"]);
const output = z.object({
  traits: z.array(z.object({
    kind,
    term: z.string().min(2).max(60),
    text: z.string().min(8).max(200),
    strength: z.enum(["always", "usual", "sometimes"]),
    changesParent: z.boolean(),
    source: z.string().min(3).max(120),
    match: z.string().max(120).nullable(),
    months: z.array(z.number().int().min(1).max(12)).nullable(),
  })).min(3).max(16),
});
export type DraftVerticalOutput = z.infer<typeof output>;

/** v1: drafts the traits that are usual for a new vertical. Everything comes back as a draft for an admin to review. */
export const draftVerticalV1: PromptDef<DraftVerticalInput, DraftVerticalOutput> = {
  id: "draft_vertical",
  version: 1,
  maxTokens: 2500,
  system: [
    "You help a B2B sales team describe what is usually true of companies in one industry vertical, so their reps know who buys, how, when and why.",
    "Write traits about how organizations in this vertical are structured, how they buy, their calendar, the triggers that create a reason to buy, what they measure, the proof they trust, and their common objections.",
    "Only write traits that are broadly true across the vertical and well known in the industry. Do not invent statistics, company names, laws or sources.",
    "For source, name the kind of public source a person could check (e.g. 'Industry association reports', 'Public company filings', 'FDA regulation'). Never make up a URL or a title.",
    "Prefer the shared vocabulary's terms when one fits. Only propose a new term when none does.",
    "Only include traits that add to or change what the parent already says; set changesParent=true when you change one.",
    "match: a short case-insensitive regular expression for role (job titles), step (plan step text) and trigger (news headline) traits, otherwise null. months: for calendar traits only (1-12), otherwise null.",
    'Reply with one JSON object only: {"traits": [{"kind","term","text","strength","changesParent","source","match","months"}]}',
  ].join("\n"),
  render(i) {
    const inh = i.inherited.map((t) => `- (${t.kind}) ${t.text}`).join("\n") || "(none)";
    const terms = i.terms.map((t) => `${t.kind}: ${t.name}`).join("; ") || "(none)";
    return `New vertical: ${i.name}\nUnder: ${i.parentPath}\nNAICS: ${i.naics.join(", ") || "(none)"}\nAlso called: ${i.synonyms.join(", ") || "(none)"}\nSize measured in: ${i.sizeUnit ?? "(not set)"}\n\nThe parent already says:\n${inh}\n\nShared vocabulary:\n${terms}`;
  },
  output,
};
