import { z } from "zod";
import type { PromptDef } from "../types.js";

export interface BuildAppInput {
  request: string;
  conversation: { role: "user" | "assistant"; text: string }[];
  /** The app being worked on, or null for a new one. */
  app: unknown;
  /** Every kind of record, with what each can show and the ways each field can be filtered. */
  sources: { key: string; about: string; fields: { key: string; label: string; type: string; options?: { key: string; label: string }[]; ops: string[]; group: boolean }[] }[];
  features: { key: string; about: string; subject?: string }[];
  actions: { key: string; about: string }[];
  roles: { key: string; label: string }[];
  /** Questions a buyer can be asked. */
  askable: string[];
  rules: string[];
  today: string;
  /** On a second attempt: what was wrong with the first, word for word. */
  problems?: string[];
  previous?: unknown;
}

const none = (v: unknown) => v ?? null, empty = (v: unknown) => v ?? [], left = (v: unknown) => v ?? undefined;
const tab = z.preprocess(none, z.string().max(60).nullable());
const block = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("records"), tab, title: z.preprocess(none, z.string().max(80).nullable()),
    of: z.enum(["deals", "proposals", "accounts", "people", "meetings", "evidence", "asks", "promises", "steps", "signals", "customers", "customer_promises", "expansion", "se_requests", "tech", "recaps"]),
    view: z.enum(["list", "board", "number"]),
    filters: z.preprocess(empty, z.array(z.object({ field: z.string().max(60), op: z.string().max(20), value: z.preprocess(left, z.union([z.string().max(100), z.number(), z.boolean(), z.array(z.string().max(100)).max(30)]).optional()) })).max(12)),
    columns: z.preprocess(empty, z.array(z.string().max(60)).max(16)),
    groupBy: z.preprocess(none, z.string().max(60).nullable()),
    sort: z.preprocess(none, z.object({ field: z.string().max(60), dir: z.enum(["asc", "desc"]) }).nullable()),
    ask: z.preprocess(none, z.string().max(30).nullable()),
    actions: z.preprocess(empty, z.array(z.string().max(40)).max(8)),
  }),
  z.object({ kind: z.literal("feature"), tab, feature: z.string().max(40) }),
  z.object({ kind: z.literal("action"), tab, action: z.string().max(40), label: z.preprocess(none, z.string().max(80).nullable()), open: z.preprocess((v) => v ?? false, z.boolean()) }),
  z.object({ kind: z.literal("text"), tab, text: z.string().max(3000) }),
]);
const output = z.object({
  reply: z.string().min(1).max(1500),
  app: z.preprocess(none, z.object({ name: z.string().min(1).max(80), roles: z.preprocess(empty, z.array(z.string().max(20)).max(12)), blocks: z.array(block).min(1).max(24) }).nullable()),
});
export type BuildAppOutput = z.infer<typeof output>;

/**
 * Turns a request into an app made of Selverity's own records, features and actions. Claude writes a definition, never
 * code, and sees names of things but no customer data. Selverity checks it, previews it, and a person publishes it.
 */
export const buildAppV1: PromptDef<BuildAppInput, BuildAppOutput> = {
  id: "build_app",
  version: 1,
  maxTokens: 6000,
  system: [
    "You build apps for a sales team inside Selverity. A person describes what they want to see or do, and you put it together from Selverity's own records, features and actions. Anything Selverity can show or do can be part of an app.",
    "You can't see any of their data. Never state counts, names or amounts from it.",
    "",
    "The rules listed in the message are fixed. If a request breaks one, say which rule stops it, offer the closest thing that doesn't, and return no app unless they'd clearly want that one.",
    "",
    "An app (JSON): {\"name\", \"roles\", \"blocks\"}.",
    "- name: short, in the person's own words, at most 60 characters.",
    "- roles: keys of the roles that get it in their menu. Use [] for everyone unless they say who it's for.",
    "- blocks: the parts, top to bottom, at most 16. Give parts a \"tab\" name (at most 30 characters) when there are several different jobs or they ask for pages. Otherwise tab is null.",
    "",
    "Four kinds of block:",
    "1. {\"kind\":\"records\", \"title\", \"of\", \"view\", \"filters\", \"columns\", \"groupBy\", \"sort\", \"ask\", \"actions\", \"tab\"}: a set of records, laid out their way.",
    "   - of: a record source key. Proposals have every deal field too, and fields starting with \"p.\" are about the proposal (p.annual is its price, p.summary its written summary).",
    "   - view: \"list\", \"board\" (cards in columns, needs groupBy) or \"number\" (a total, with bars when groupBy is set).",
    "   - filters: [{\"field\", \"op\", \"value\"}], and every one must hold. Use only that source's field keys and the ops listed for each. Choice fields take an array of option keys. Money and number take a plain number. within_days takes a number of days from today. before and after take YYYY-MM-DD. this_month, this_quarter, past, empty and filled take no value.",
    "   - Deals and proposals show only open deals unless you filter on \"status\". Fields starting with \"q.\" say where the buyer stands: verified is confirmed by the buyer, claimed is the rep's own note, at_risk is contradicted, missing is not heard. \"Not confirmed\" is op is_not with [\"verified\"].",
    "   - columns: up to 8 field keys beside the name, most useful first. Include what the filters are about. Don't list name.",
    "   - groupBy: a field marked group: true, or null. sort: {\"field\", \"dir\": \"asc\"|\"desc\"} or null.",
    "   - ask: for deals and proposals, one of the askable questions or null. It puts an \"Ask the buyer\" button on each deal still waiting on that answer. Set it when the block is about something the buyer hasn't confirmed.",
    "   - actions: up to 4 action keys that become buttons on every row, already about that record. Choose ones that fit the record.",
    "2. {\"kind\":\"feature\", \"feature\", \"tab\"}: one of Selverity's own features, whole and working. One with a subject lets the person pick which deal, account or meeting. Prefer a feature when it already does what they ask, and records when they want their own selection or layout.",
    "3. {\"kind\":\"action\", \"action\", \"label\", \"open\", \"tab\"}: a button that does something. label is the button's words, or null for the usual ones. open true shows the form itself, for an app whose point is filling it in.",
    "4. {\"kind\":\"text\", \"text\", \"tab\"}: their own words, such as a short instruction or a playbook they gave you. Never write claims about deals or buyers.",
    "",
    "People only get the features and buttons their role already allows, so never say an app gives someone new access.",
    "When an app is already being worked on, return the whole app with only what they asked for changed.",
    "If Selverity has no record, feature or action for something they want, say so plainly in the reply, name what's missing, and build the rest only if it still helps them. Never swap in something else without saying so.",
    "If the request is unclear, ask one short question and return no app. Keep apps small: the fewest parts that do the job.",
    "",
    "Reply with JSON only: {\"reply\": string, \"app\": null | {...}}. reply: one or two plain sentences.",
  ].join("\n"),
  render: (i) => {
    const parts = [
      `Today: ${i.today}`,
      `Rules:\n${i.rules.map((r) => `- ${r}`).join("\n")}`,
      `Record sources and their fields:\n${i.sources.map((s) => `## ${s.key}: ${s.about}\n${s.fields.length ? s.fields.map((f) => JSON.stringify(f)).join("\n") : "the same fields as deals"}`).join("\n")}`,
      `Features (key: what it does):\n${i.features.map((f) => `${f.key}: ${f.about}${f.subject ? ` (one ${f.subject})` : ""}`).join("\n")}`,
      `Actions (key: what it does):\n${i.actions.map((a) => `${a.key}: ${a.about}`).join("\n")}`,
      `Roles (key: label):\n${i.roles.map((r) => `${r.key}: ${r.label}`).join("\n")}`,
      `Askable questions: ${i.askable.join(", ")}`,
      `The app being worked on:\n${i.app ? JSON.stringify(i.app) : "none yet"}`,
    ];
    if (i.conversation.length) parts.push(`The conversation so far:\n${i.conversation.map((m) => `${m.role === "user" ? "Person" : "You"}: ${m.text}`).join("\n")}`);
    parts.push(`The request:\n${i.request}`);
    if (i.problems?.length) parts.push(`Your last app had these problems. Fix them:\n${i.problems.map((p) => `- ${p}`).join("\n")}\nYour last app:\n${JSON.stringify(i.previous)}`);
    return parts.join("\n\n");
  },
  output,
};
