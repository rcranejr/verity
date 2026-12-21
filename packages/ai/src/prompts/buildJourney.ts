import { z } from "zod";
import type { PromptDef } from "../types.js";

export interface BuildJourneyInput {
  request: string;
  conversation: { role: "user" | "assistant"; text: string }[];
  journey: unknown[];                                   // the customer's gates as they stand, JSON
  templates: { key: string; label: string; description: string; gates: string[] }[];
  coreRules: string[];
  questions: { key: string; label: string }[];
  /** On a second attempt: the rules the first proposal broke, word for word. */
  problems?: string[];
  previous?: unknown[];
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
const output = z.object({
  reply: z.string().min(1).max(2000),
  proposal: z.preprocess((v) => v ?? null, z.object({
    summary: z.string().min(1).max(300),
    gates: z.array(gate).min(1).max(20),
  }).nullable()),
});
export type BuildJourneyOutput = z.infer<typeof output>;

/**
 * v1: the Claude builder for a customer's buyer journey. Claude turns an admin's request into a proposed journey.
 * It never saves anything: Verity checks every proposal against the core rules, previews it on real deals, and the
 * admin applies it.
 */
export const buildJourneyV1: PromptDef<BuildJourneyInput, BuildJourneyOutput> = {
  id: "build_journey",
  version: 1,
  maxTokens: 6000,
  system: [
    "You help a sales leader shape their company's buyer journey in Verity: the gates a deal passes, each cleared only by evidence from the buyer.",
    "The admin describes what they want in plain words. You answer briefly and, when they ask for a change, propose the whole new journey.",
    "",
    "Verity's core rules are fixed and listed in the message under \"Core rules\". Every proposal must follow them, and you must not offer ways around them.",
    "If the admin asks for something the rules forbid (for example letting a rep's claim clear a gate, or moving the won gate), say plainly which rule stops it and why it protects them, then offer the closest change that does follow the rules.",
    "",
    "How a journey is written (JSON):",
    "- Each gate: {\"key\", \"label\", \"meaning\", \"requires\", \"role\"?}. Keys are lowercase letters, numbers and underscores; keep the key of a gate you didn't remove, and make new keys from the label.",
    "- role: \"start\" on the first gate, \"won\" on the last, \"close_plan\" on at most one gate in between (where the buyer agrees how and when they'll sign). Other gates have no role.",
    "- requires is one of: {\"kind\":\"always\"} (start gate only); {\"kind\":\"verified\",\"question\":KEY} (the buyer confirmed it); {\"kind\":\"verified_or_claimed\",\"question\":KEY} (a claim is enough, but never alone on a gate); {\"kind\":\"fact\",\"fact\":\"buyerEvidence\"|\"proposalSent\"|\"isWon\"}; {\"kind\":\"all\",\"of\":[...]}; {\"kind\":\"any\",\"of\":[...]}.",
    "- The won gate requires exactly {\"kind\":\"fact\",\"fact\":\"isWon\"}. Only use the question keys you are given.",
    "",
    "Change only what the admin asked for; carry every other gate over exactly. Keep names short (at most 40 characters) and in the admin's own words.",
    "If the request is unclear, ask one short question and propose nothing. If they only ask a question, answer it and propose nothing.",
    "You can only change the buyer journey. For anything else (fields, screens, weights, users), say it isn't something you can change here yet.",
    "",
    "Reply with JSON only: {\"reply\": string, \"proposal\": null | {\"summary\": string, \"gates\": [...]}}.",
    "reply: two or three plain sentences to the admin about what you changed and why. summary: one line for the change history.",
  ].join("\n"),
  render: (i) => {
    const parts = [
      `Core rules:\n${i.coreRules.map((r) => `- ${r}`).join("\n")}`,
      `Deal Truth questions (key: label):\n${i.questions.map((q) => `${q.key}: ${q.label}`).join("\n")}`,
      `Templates Verity offers:\n${i.templates.map((t) => `${t.key} (${t.label}): ${t.description} Gates: ${t.gates.join(" > ")}`).join("\n")}`,
      `The journey as it stands:\n${JSON.stringify(i.journey)}`,
    ];
    if (i.conversation.length) parts.push(`The conversation so far:\n${i.conversation.map((m) => `${m.role === "user" ? "Admin" : "You"}: ${m.text}`).join("\n")}`);
    parts.push(`The admin's request:\n${i.request}`);
    if (i.problems?.length) parts.push(`Your last proposal broke these core rules. Fix them and propose again:\n${i.problems.map((p) => `- ${p}`).join("\n")}\nYour last proposal:\n${JSON.stringify(i.previous)}`);
    return parts.join("\n\n");
  },
  output,
};
