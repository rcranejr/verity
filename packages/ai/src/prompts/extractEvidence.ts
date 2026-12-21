import { z } from "zod";
import { QUESTIONS, QUESTION_KEYS, type QuestionKey } from "@verity/core";
import type { PromptDef } from "../types.js";

export interface TranscriptLine {
  at: string;       // timestamp in the recording, e.g. "12:41"
  speaker: string;
  side: "buyer" | "seller";
  text: string;
}

export interface ExtractEvidenceInput {
  dealName: string;
  sourceRef: string;
  lines: TranscriptLine[];
  repEntries: Partial<Record<QuestionKey, string>>; // what the rep typed into the CRM, for the reality check
}

const item = z.object({
  questionKey: z.enum(QUESTION_KEYS as [QuestionKey, ...QuestionKey[]]),
  status: z.enum(["verified", "contradicted"]),
  quote: z.string().min(1),
  speaker: z.string(),
  at: z.string(),
  summary: z.string().min(1),
});
const output = z.object({ evidence: z.preprocess((v) => v ?? [], z.array(item)) });
export type ExtractEvidenceOutput = z.infer<typeof output>;

/** v1: finds buyer statements that answer (or contradict) each Deal Proof question. */
export const extractEvidenceV1: PromptDef<ExtractEvidenceInput, ExtractEvidenceOutput> = {
  id: "extract_evidence",
  version: 2,
  maxTokens: 4000,
  system: [
    "You extract sales deal evidence from a conversation transcript.",
    "Only buyer-side speakers can verify anything. Seller statements are never evidence.",
    "Mark an item 'verified' when a buyer clearly states something that answers a question.",
    "Mark an item 'contradicted' when a buyer says something that conflicts with what the rep entered in the CRM.",
    "Every quote must be copied exactly from a single transcript line, with that line's speaker and timestamp.",
    "If nothing in the transcript answers a question, leave it out. Never infer, guess or paraphrase into a quote.",
    "If nothing in the transcript is evidence, return an empty list.",
    "Reply with one JSON object only, no other text, in exactly this shape:",
    JSON.stringify({ evidence: [{ questionKey: "why_now", status: "verified", quote: "exact words from one buyer line", speaker: "Dana Ortiz", at: "12:41", summary: "..." }] }),
    `questionKey is one of ${QUESTION_KEYS.join(", ")}. status is verified or contradicted.`,
  ].join("\n"),
  render(input) {
    const questions = QUESTIONS.map((q) => `- ${q.key}: ${q.label}`).join("\n");
    const rep = Object.entries(input.repEntries).map(([k, v]) => `- ${k}: ${v}`).join("\n") || "(none)";
    const transcript = input.lines.map((l) => `[${l.at}] ${l.speaker} (${l.side}): ${l.text}`).join("\n");
    return `Deal: ${input.dealName}\nSource: ${input.sourceRef}\n\nQuestions:\n${questions}\n\nWhat the rep entered in the CRM:\n${rep}\n\nTranscript:\n${transcript}`;
  },
  output,
};

/** Drops any quote that does not appear word for word in a buyer line. The model is never trusted blindly. */
export function keepOnlyRealBuyerQuotes(input: ExtractEvidenceInput, out: ExtractEvidenceOutput): ExtractEvidenceOutput {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return {
    evidence: out.evidence.filter((e) =>
      input.lines.some((l) => l.side === "buyer" && l.at === e.at && l.speaker === e.speaker && norm(l.text).includes(norm(e.quote))),
    ),
  };
}
