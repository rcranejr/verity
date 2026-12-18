import { z } from "zod";
import type { PromptDef } from "../types.js";
import type { TranscriptLine } from "./extractEvidence.js";

export interface DraftFollowUpInput {
  dealName: string;
  repName: string;
  meetingTitle: string;
  meetingDate: string;                 // YYYY-MM-DD, so relative dates ("next Friday") can be resolved
  stages: { key: string; label: string }[];
  current: { closeDate: string | null; stage: string; amount: number; nextStep: string | null };
  lines: TranscriptLine[];
}

const optStr = z.preprocess((v) => (v === undefined || v === "" ? null : v), z.string().nullable());
const update = z.object({
  field: z.enum(["close_date", "stage", "amount", "next_step"]),
  value: z.string().min(1),
  reason: z.string().min(1),
  quote: z.string().min(1),
  speaker: z.string(),
  at: z.string(),
});
const output = z.object({
  recap: z.object({
    subject: z.string().min(1).max(200),
    body: z.string().min(1),
    nextSteps: z.preprocess((v) => v ?? [], z.array(z.preprocess(
      (x) => (typeof x === "string" ? { text: x } : x),
      z.object({ text: z.string().min(1), owner: z.preprocess((v) => v ?? "", z.string()), due: optStr }),
    ))),
  }),
  crmUpdates: z.preprocess((v) => v ?? [], z.array(z.preprocess(
    (x) => (x && typeof x === "object" && "value" in x && typeof (x as { value: unknown }).value === "number" ? { ...x, value: String((x as { value: number }).value) } : x),
    update,
  ))),
});
export type DraftFollowUpOutput = z.infer<typeof output>;

/** v1: drafts the recap email a rep sends after a meeting, and proposes CRM field updates backed by quotes. */
export const draftFollowUpV1: PromptDef<DraftFollowUpInput, DraftFollowUpOutput> = {
  id: "draft_follow_up",
  version: 2,
  maxTokens: 3000,
  system: [
    "You write the follow-up recap email a salesperson sends after a meeting, and propose CRM updates.",
    "The recap: short, plain, in the salesperson's voice, addressed to the buyer. Thank them, restate what they said matters in their words,",
    "list only the next steps that were actually agreed in the transcript, with owner and date when stated. No hype, no invented commitments.",
    "CRM updates: only when the transcript clearly supports a change to the close date, stage, amount or next step.",
    "Each update must quote, word for word, one transcript line that supports it, with that line's speaker and timestamp.",
    "Close dates are YYYY-MM-DD. Amounts are plain numbers. Stages must be one of the stage keys given.",
    "If nothing supports a CRM update, return an empty crmUpdates list.",
    "Reply with one JSON object only, no other text, in exactly this shape:",
    JSON.stringify({
      recap: { subject: "...", body: "Hi Tom,\n\n...", nextSteps: [{ text: "Send pricing for 40 stores", owner: "Jordan Reyes", due: "2027-01-08 or null" }] },
      crmUpdates: [{ field: "close_date", value: "2027-01-15", reason: "...", quote: "exact words from one line", speaker: "Tom Reed", at: "33:40" }],
    }),
    "field is one of close_date, stage, amount or next_step.",
  ].join("\n"),
  render(input) {
    const stages = input.stages.map((s) => `${s.key} (${s.label})`).join(", ");
    const c = input.current;
    const transcript = input.lines.map((l) => `[${l.at}] ${l.speaker} (${l.side}): ${l.text}`).join("\n");
    return `Deal: ${input.dealName}\nSalesperson: ${input.repName}\nMeeting: ${input.meetingTitle} on ${input.meetingDate}\nStage keys: ${stages}\n` +
      `Current CRM values: close date ${c.closeDate ?? "none"}, stage ${c.stage}, amount ${c.amount}, next step ${c.nextStep ?? "none"}\n\nTranscript:\n${transcript}`;
  },
  output,
};

/**
 * Drops CRM updates whose quote isn't really in the transcript, whose value isn't valid,
 * or that wouldn't change anything. The model is never trusted blindly.
 */
export function keepOnlyValidUpdates(input: DraftFollowUpInput, out: DraftFollowUpOutput): DraftFollowUpOutput {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const stageKeys = new Set(input.stages.map((s) => s.key));
  const valid = (u: DraftFollowUpOutput["crmUpdates"][number]) => {
    if (u.field === "close_date") return /^\d{4}-\d{2}-\d{2}$/.test(u.value) && !Number.isNaN(Date.parse(u.value)) && u.value !== input.current.closeDate;
    if (u.field === "amount") return Number.isFinite(Number(u.value)) && Number(u.value) > 0 && Number(u.value) !== input.current.amount;
    if (u.field === "stage") return stageKeys.has(u.value) && u.value !== input.current.stage;
    return u.value.trim() !== (input.current.nextStep ?? "").trim();
  };
  return {
    recap: out.recap,
    crmUpdates: out.crmUpdates.filter((u) =>
      valid(u) && input.lines.some((l) => l.at === u.at && l.speaker === u.speaker && norm(l.text).includes(norm(u.quote)))),
  };
}
