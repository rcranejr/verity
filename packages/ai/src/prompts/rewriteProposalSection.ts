import { z } from "zod";
import type { PromptDef } from "../types.js";

export interface RewriteSectionInput {
  heading: string;
  current: string;
  instruction: string;
  facts: { text: string; buyerSaid: boolean }[];
}

const output = z.object({ text: z.string().min(1).max(1500) });
export type RewriteSectionOutput = z.infer<typeof output>;

/** v1: rewrites one proposal section as the rep asks, using only the deal's facts. Numbers and quotes are never changed or added. */
export const rewriteProposalSectionV1: PromptDef<RewriteSectionInput, RewriteSectionOutput> = {
  id: "rewrite_proposal_section",
  version: 1,
  maxTokens: 800,
  system: [
    "You rewrite one section of a B2B sales proposal that a buyer will read.",
    "Use ONLY the current text and the facts given. Never add a number, name, date, claim or quote that isn't in them.",
    "Keep every number exactly as written. Keep quotes word for word, in quotation marks, with who said it.",
    "Facts marked buyerSaid=false are the seller's estimates: if you use one, keep it clearly an estimate.",
    "Write plainly and briefly, for a busy executive. No hype, no filler, no headings, no bullet characters.",
    'Reply with one JSON object only: {"text": "..."}',
  ].join("\n"),
  render(i) {
    const facts = i.facts.map((f) => `- ${f.buyerSaid ? "(buyer said)" : "(our estimate)"} ${f.text}`).join("\n") || "(none)";
    return `Section: ${i.heading}\n\nCurrent text:\n${i.current || "(empty)"}\n\nFacts:\n${facts}\n\nThe rep asks: ${i.instruction}`;
  },
  output,
};
