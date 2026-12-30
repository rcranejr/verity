import { z } from "zod";
import type { PromptDef } from "../types.js";

export interface DraftPlayInput {
  account: string;
  repName: string;
  contact: { name: string; title: string | null } | null;
  facts: string[];          // why now, the play and proof: the only things the email may say
  current: { subject: string; body: string };
  instruction: string | null;
}

const output = z.object({ subject: z.string().min(1).max(120), body: z.string().min(20).max(2000) });
export type DraftPlayOutput = z.infer<typeof output>;

/** v1: a first-touch email for a signal, from the given facts only. Short, specific, one ask. */
export const draftPlayV1: PromptDef<DraftPlayInput, DraftPlayOutput> = {
  id: "draft_play",
  version: 1,
  maxTokens: 900,
  system: [
    "You write a first-touch sales email from a rep to a buyer who doesn't know them yet.",
    "Use ONLY the facts given. Never invent a number, customer name, result, date or claim. If a fact isn't given, leave it out.",
    "Under 110 words. Lead with the buyer's situation (the signal), not with the seller. One clear ask for a short call.",
    "Plain, warm, specific. No hype words, no exclamation marks, no 'I hope this finds you well', no bullet characters.",
    "Start with the contact's first name and a comma if a contact is given. Sign with the rep's first name.",
    'Reply with one JSON object only: {"subject": "...", "body": "..."}',
  ].join("\n"),
  render(i) {
    const facts = i.facts.map((f) => `- ${f}`).join("\n") || "(none)";
    const who = i.contact ? `${i.contact.name}${i.contact.title ? `, ${i.contact.title}` : ""}` : "(unknown: open with 'Hi,')";
    return `Account: ${i.account}\nTo: ${who}\nFrom: ${i.repName}\n\nFacts:\n${facts}\n\nCurrent draft:\nSubject: ${i.current.subject}\n${i.current.body}\n\n${i.instruction ? `The rep asks: ${i.instruction}` : "Make it better: shorter, more specific to the signal."}`;
  },
  output,
};
