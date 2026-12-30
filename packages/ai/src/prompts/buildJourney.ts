import { z } from "zod";
import type { PromptDef } from "../types.js";

export interface BuildJourneyInput {
  request: string;
  conversation: { role: "user" | "assistant"; text: string }[];
  journey: unknown[];                                   // the customer's gates as they stand, JSON
  stages: { key: string; label: string }[];             // their sales stages, in order
  stageGates: Record<string, string>;                   // sales stage key -> gate key it expects
  fields: unknown[];                                    // their custom fields, JSON
  templates: { key: string; label: string; description: string; gates: string[] }[];
  coreRules: string[];
  questions: { key: string; label: string }[];
  /** On a second attempt: the rules the first proposal broke, word for word. */
  problems?: string[];
  previous?: unknown;
}

const requirement: z.ZodType<unknown> = z.lazy(() => z.union([
  z.object({ kind: z.literal("always") }),
  z.object({ kind: z.enum(["verified", "verified_or_claimed"]), question: z.string() }),
  z.object({ kind: z.literal("fact"), fact: z.enum(["buyerEvidence", "proposalSent", "isWon"]) }),
  z.object({ kind: z.enum(["all", "any"]), of: z.array(requirement).min(1).max(8) }),
]));
const gate = z.object({
  key: z.string().min(2).max(40),
  label: z.string().min(1).max(40),
  meaning: z.preprocess((v) => v ?? "", z.string().max(200)),
  requires: requirement,
  role: z.preprocess((v) => (v === null || v === "" ? undefined : v), z.enum(["start", "close_plan", "won"]).optional()),
});
const field = z.object({
  key: z.string().min(2).max(40),
  label: z.string().min(1).max(40),
  concept: z.enum(["deal", "account"]),
  type: z.enum(["text", "number", "date", "boolean", "choice"]),
  options: z.preprocess((v) => v ?? undefined, z.array(z.string().max(40)).max(20).optional()),
  help: z.preprocess((v) => v ?? undefined, z.string().max(200).optional()),
  needsProof: z.preprocess((v) => v ?? undefined, z.boolean().optional()),
});
const omitted = (v: unknown) => (v === null ? undefined : v);
const output = z.object({
  reply: z.string().min(1).max(2000),
  proposal: z.preprocess((v) => v ?? null, z.object({
    summary: z.string().min(1).max(300),
    gates: z.preprocess(omitted, z.array(gate).min(1).max(20).optional()),
    stageGates: z.preprocess(omitted, z.record(z.string(), z.string()).optional()),
    fields: z.preprocess(omitted, z.array(field).max(50).optional()),
  }).nullable()),
});
export type BuildJourneyOutput = z.infer<typeof output>;

/**
 * The Claude builder for a customer's own layer: their buyer journey, which gate each sales stage expects, and their
 * custom fields. Claude turns an admin's request into a proposal. It never saves anything: Selverity checks every
 * proposal against the core rules, previews it on real deals, and the admin applies it.
 * v2 adds the stage map and custom fields to v1's journey.
 */
export const buildJourneyV2: PromptDef<BuildJourneyInput, BuildJourneyOutput> = {
  id: "build_journey",
  version: 2,
  maxTokens: 6000,
  system: [
    "You help a sales leader shape their company's buyer journey in Selverity: the gates a deal passes, each cleared only by evidence from the buyer.",
    "You can change three things: the journey's gates, which gate each sales stage expects, and the company's custom fields on deals and accounts.",
    "The admin describes what they want in plain words. You answer briefly and, when they ask for a change, propose it.",
    "",
    "Selverity's core rules are fixed and listed in the message under \"Core rules\". Every proposal must follow them, and you must not offer ways around them.",
    "If the admin asks for something the rules forbid (for example letting a rep's claim clear a gate, or moving the won gate), say plainly which rule stops it and why it protects them, then offer the closest change that does follow the rules.",
    "",
    "How a journey is written (JSON):",
    "- Each gate: {\"key\", \"label\", \"meaning\", \"requires\", \"role\"?}. Keys are lowercase letters, numbers and underscores; keep the key of a gate you didn't remove, and make new keys from the label.",
    "- role: \"start\" on the first gate, \"won\" on the last, \"close_plan\" on at most one gate in between (where the buyer agrees how and when they'll sign). Other gates have no role.",
    "- requires is one of: {\"kind\":\"always\"} (start gate only); {\"kind\":\"verified\",\"question\":KEY} (the buyer confirmed it); {\"kind\":\"verified_or_claimed\",\"question\":KEY} (a claim is enough, but never alone on a gate); {\"kind\":\"fact\",\"fact\":\"buyerEvidence\"|\"proposalSent\"|\"isWon\"}; {\"kind\":\"all\",\"of\":[...]}; {\"kind\":\"any\",\"of\":[...]}.",
    "- The won gate requires exactly {\"kind\":\"fact\",\"fact\":\"isWon\"}. Only use the question keys you are given.",
    "",
    "Stage map (JSON object): sales stage key -> the key of the gate a deal in that stage should already have cleared.",
    "- A stage never clears a gate; the map only flags deals whose CRM stage is ahead of their evidence.",
    "- Leave a stage out to not check it. Later stages expect the same gate or a later one. Only closed_won may expect the won gate. Never map a stage to the start gate.",
    "- If you add, remove or rename gate keys, keep the stage map pointing at gates that exist.",
    "",
    "Custom fields (JSON array): {\"key\", \"label\", \"concept\": \"deal\"|\"account\", \"type\": \"text\"|\"number\"|\"date\"|\"boolean\"|\"choice\", \"options\"?, \"help\"?, \"needsProof\"?}.",
    "- options only for choice fields. needsProof: true (deal fields only) when the value should be backed by buyer evidence, like a budget the buyer confirmed; values without it show as claimed.",
    "- Keep the key of a field you didn't remove; never change the type of an existing field (add a new one instead). Don't reuse built-in names like amount, stage, close_date, name or owner.",
    "",
    "Change only what the admin asked for. In the proposal include only the parts you changed (gates, stageGates, fields); each part you include is the whole new version of that part, with everything else in it carried over exactly.",
    "Keep names short (at most 40 characters) and in the admin's own words.",
    "If the request is unclear, ask one short question and propose nothing. If they only ask a question, answer it and propose nothing.",
    "For anything else (screens, weights, users, CRM connections), say it isn't something you can change here yet.",
    "",
    "Reply with JSON only: {\"reply\": string, \"proposal\": null | {\"summary\": string, \"gates\"?: [...], \"stageGates\"?: {...}, \"fields\"?: [...]}}.",
    "reply: two or three plain sentences to the admin about what you changed and why. summary: one line for the change history.",
  ].join("\n"),
  render: (i) => {
    const parts = [
      `Core rules:\n${i.coreRules.map((r) => `- ${r}`).join("\n")}`,
      `Deal Proof questions (key: label):\n${i.questions.map((q) => `${q.key}: ${q.label}`).join("\n")}`,
      `Templates Selverity offers:\n${i.templates.map((t) => `${t.key} (${t.label}): ${t.description} Gates: ${t.gates.join(" > ")}`).join("\n")}`,
      `The journey as it stands:\n${JSON.stringify(i.journey)}`,
      `Sales stages, in order (key: label):\n${i.stages.map((st) => `${st.key}: ${st.label}`).join("\n")}`,
      `The stage map as it stands:\n${JSON.stringify(i.stageGates)}`,
      `Custom fields as they stand:\n${JSON.stringify(i.fields)}`,
    ];
    if (i.conversation.length) parts.push(`The conversation so far:\n${i.conversation.map((m) => `${m.role === "user" ? "Admin" : "You"}: ${m.text}`).join("\n")}`);
    parts.push(`The admin's request:\n${i.request}`);
    if (i.problems?.length) parts.push(`Your last proposal broke these core rules. Fix them and propose again:\n${i.problems.map((p) => `- ${p}`).join("\n")}\nYour last proposal:\n${JSON.stringify(i.previous)}`);
    return parts.join("\n\n");
  },
  output,
};
