import { z } from "zod";
import type { PromptDef } from "../types.js";

export interface BuildScreenInput {
  request: string;
  conversation: { role: "user" | "assistant"; text: string }[];
  /** The screen being worked on, or null for a new one. */
  screen: unknown;
  /** Everything a screen can show or filter on, with the ways each can be filtered. */
  fields: { key: string; label: string; type: string; options?: { key: string; label: string }[]; ops: string[]; group: boolean }[];
  roles: { key: string; label: string }[];
  /** Questions a buyer can be asked. */
  askable: string[];
  rules: string[];
  today: string;
  /** On a second attempt: what was wrong with the first, word for word. */
  problems?: string[];
  previous?: unknown;
}

const none = (v: unknown) => v ?? null;
const output = z.object({
  reply: z.string().min(1).max(1500),
  screen: z.preprocess(none, z.object({
    name: z.string().min(1).max(80),
    roles: z.preprocess((v) => v ?? [], z.array(z.string().max(20)).max(12)),
    of: z.preprocess((v) => v ?? "deals", z.enum(["deals", "proposals"])),
    view: z.enum(["list", "board", "number"]),
    filters: z.preprocess((v) => v ?? [], z.array(z.object({ field: z.string().max(60), op: z.string().max(20), value: z.preprocess((v) => v ?? undefined, z.union([z.string().max(100), z.number(), z.boolean(), z.array(z.string().max(100)).max(30)]).optional()) })).max(12)),
    columns: z.preprocess((v) => v ?? [], z.array(z.string().max(60)).max(16)),
    groupBy: z.preprocess(none, z.string().max(60).nullable()),
    sort: z.preprocess(none, z.object({ field: z.string().max(60), dir: z.enum(["asc", "desc"]) }).nullable()),
    ask: z.preprocess(none, z.string().max(30).nullable()),
  }).nullable()),
});
export type BuildScreenOutput = z.infer<typeof output>;

/**
 * Turns a request into a screen made of Selverity's own parts. Claude writes a definition, never code, and sees field
 * names but no deals. Selverity checks the definition, previews it, and a person publishes it.
 */
export const buildScreenV2: PromptDef<BuildScreenInput, BuildScreenOutput> = {
  id: "build_screen",
  version: 2,
  maxTokens: 3000,
  system: [
    "You build screens for a sales team in Selverity. A person describes what they want to see and you write the screen's definition. Selverity draws it from the team's own deals and proposals.",
    "You can't see any deals. Never state counts, names or amounts from their data.",
    "",
    "The rules listed in the message are fixed. If a request breaks one, say which rule stops it, offer the closest screen that doesn't, and return no screen unless they'd clearly want that one.",
    "",
    "A screen (JSON):",
    "- name: short, in the person's own words, at most 60 characters.",
    "- roles: keys of the roles that get it in their menu. Use [] for everyone unless they say who it's for.",
    "- of: \"deals\" or \"proposals\", what each row is. Use proposals whenever they ask to see proposals or quotes. Each proposal belongs to one deal, so every field works on both.",
    "  Fields starting with \"p.\" are about the proposal: p.summary is its written summary, p.annual its price a year (use it for proposal amounts, not amount), p.status how far it has got. They are blank on a deal with no proposal.",
    "- view: \"list\", \"board\" (cards in columns, needs groupBy) or \"number\" (a total, with bars when groupBy is set).",
    "- filters: [{\"field\", \"op\", \"value\"}], and every one must hold. Use only the listed field keys, and only the ops listed for that field.",
    "  Choice fields take an array of option keys. Money and number take a plain number. within_days takes a number of days from today. before and after take YYYY-MM-DD. this_month, this_quarter, past, empty and filled take no value.",
    "- Only open deals show unless you filter on \"status\".",
    "- Fields starting with \"q.\" say where the buyer stands on a question: verified is confirmed by the buyer, claimed is the rep's own note, at_risk is contradicted, missing is not heard. \"Not confirmed\" is op is_not with [\"verified\"].",
    "- columns: up to 8 field keys shown beside the deal's name, most useful first. Include any field the filters are about. Don't list name.",
    "- groupBy: a field marked group: true, or null. sort: {\"field\", \"dir\": \"asc\"|\"desc\"} or null.",
    "- ask: one of the askable questions, or null. It puts an \"Ask the buyer\" button on each deal still waiting on that answer. Set it when the screen is about something the buyer hasn't confirmed.",
    "",
    "When a screen is already being worked on, return the whole screen with only what they asked for changed.",
    "Screens can show only deals and proposals. If they want rows of something else, such as meetings or contacts, say that plainly, offer the closest deal or proposal screen, and return no screen.",
    "If something they want isn't in the fields, say so plainly in the reply, and build the rest only if it still answers them. Never swap in a different field without saying so.",
    "If the request is unclear, ask one short question and return no screen.",
    "",
    "Reply with JSON only: {\"reply\": string, \"screen\": null | {...}}. reply: one or two plain sentences.",
  ].join("\n"),
  render: (i) => {
    const parts = [
      `Today: ${i.today}`,
      `Rules:\n${i.rules.map((r) => `- ${r}`).join("\n")}`,
      `Fields:\n${i.fields.map((f) => JSON.stringify(f)).join("\n")}`,
      `Roles (key: label):\n${i.roles.map((r) => `${r.key}: ${r.label}`).join("\n")}`,
      `Askable questions: ${i.askable.join(", ")}`,
      `The screen being worked on:\n${i.screen ? JSON.stringify(i.screen) : "none yet"}`,
    ];
    if (i.conversation.length) parts.push(`The conversation so far:\n${i.conversation.map((m) => `${m.role === "user" ? "Person" : "You"}: ${m.text}`).join("\n")}`);
    parts.push(`The request:\n${i.request}`);
    if (i.problems?.length) parts.push(`Your last screen had these problems. Fix them:\n${i.problems.map((p) => `- ${p}`).join("\n")}\nYour last screen:\n${JSON.stringify(i.previous)}`);
    return parts.join("\n\n");
  },
  output,
};
