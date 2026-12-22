import { QUESTIONS, type QuestionKey } from "./dealTruth.js";
import { FIELD_TYPES, LAYER_RULES, type CustomFieldDef, type CustomerLayer, type FieldConcept, type SalesStage } from "./customLayer.js";
import { CORE_RULES, type JourneyTemplate } from "./journey.js";
import { LEADER_ROLES, type FieldType, type GateDef, type Requirement, type RoleKey } from "./ontology.js";

/**
 * Selverity Vibe: a leader says how their business works, and Selverity turns it into a change to the customer's own
 * layer. Drafting and publishing are separate: VIBE_DRAFTERS may propose, EXTENSION_PUBLISHERS decide what goes live.
 * The database enforces the same two lists (migration 032), so changing one means a migration too.
 */
export const VIBE_DRAFTERS: RoleKey[] = LEADER_ROLES;

const LAYER_PARTS = ["gates", "stageGates", "fields"] as const;
type LayerPart = (typeof LAYER_PARTS)[number];
const PART_NAME: Record<LayerPart, string> = { gates: "buyer journey", stageGates: "sales stages", fields: "custom fields" };

/** JSON with sorted keys and without the code-only `core` flag, so a layer read back from the database compares equal. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.entries(v).filter(([k, x]) => k !== "core" && x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
  return JSON.stringify(v);
}
export const sameLayerPart = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/**
 * A draft brought up to date with what's live. Parts the draft didn't touch follow the live version. A part changed
 * in both places is a conflict: nobody's change is silently overwritten.
 */
export function mergeChange(base: CustomerLayer, next: CustomerLayer, live: CustomerLayer): { layer: CustomerLayer; conflicts: string[] } {
  const conflicts: string[] = [];
  const pick = <K extends LayerPart>(k: K): CustomerLayer[K] => {
    if (sameLayerPart(base[k], next[k])) return live[k];
    if (!sameLayerPart(base[k], live[k]) && !sameLayerPart(next[k], live[k])) conflicts.push(PART_NAME[k]);
    return next[k];
  };
  return { layer: { gates: pick("gates"), stageGates: pick("stageGates"), fields: pick("fields") }, conflicts };
}

// ------------------------------------------------------------------------------------------------ a change, in words

const QLABEL = Object.fromEntries(QUESTIONS.map((q) => [q.key, q.label])) as Record<string, string>;

/** What clears a gate, in plain English. */
export function clearsWhen(r: Requirement): string {
  switch (r.kind) {
    case "always": return "always cleared";
    case "verified": return `the buyer confirmed "${QLABEL[r.question] ?? r.question}"`;
    case "verified_or_claimed": return `"${QLABEL[r.question] ?? r.question}" is at least noted`;
    case "fact": return r.fact === "isWon" ? "the deal is won" : r.fact === "proposalSent" ? "a proposal was sent" : "there is evidence from the buyer";
    case "all": return r.of.map(clearsWhen).join(" and ");
    case "any": return `either ${r.of.map(clearsWhen).join(" or ")}`;
  }
}

/** Every difference between two layers, one plain sentence each. An empty list means nothing changes. */
export function describeChange(before: CustomerLayer, after: CustomerLayer, stages: SalesStage[]): string[] {
  const out: string[] = [];
  const old = new Map(before.gates.map((g) => [g.key, g]));
  const kept = new Set(after.gates.map((g) => g.key));
  for (const g of before.gates) if (!kept.has(g.key)) out.push(`Removes the gate "${g.label}".`);
  after.gates.forEach((g, i) => {
    const was = old.get(g.key);
    if (!was) { out.push(`Adds the gate "${g.label}"${i ? ` after "${after.gates[i - 1]!.label}"` : ""}. It clears when ${clearsWhen(g.requires)}.`); return; }
    if (was.label !== g.label) out.push(`Renames the gate "${was.label}" to "${g.label}".`);
    if ((was.meaning ?? "") !== (g.meaning ?? "")) out.push(`Rewords what "${g.label}" means: ${g.meaning || "(blank)"}`);
    if (!sameLayerPart(was.requires, g.requires)) out.push(`"${g.label}" now clears when ${clearsWhen(g.requires)}. Before: ${clearsWhen(was.requires)}.`);
    if (was.role !== g.role && g.role === "close_plan") out.push(`"${g.label}" becomes the close plan gate.`);
  });
  const plan = (l: CustomerLayer) => l.gates.find((g) => g.role === "close_plan");
  if (plan(before) && !plan(after)) out.push("The journey no longer has a close plan gate.");
  const order = (l: CustomerLayer, o: CustomerLayer) => l.gates.map((g) => g.key).filter((k) => o.gates.some((g) => g.key === k)).join();
  if (order(before, after) !== order(after, before)) out.push(`New order: ${after.gates.map((g) => g.label).join(", ")}.`);

  const gate = (l: CustomerLayer, key: string | undefined) => l.gates.find((g) => g.key === key)?.label ?? key;
  for (const s of stages) {
    const a = before.stageGates[s.key], b = after.stageGates[s.key];
    if (a === b) continue;
    out.push(b ? `A deal in ${s.label} should have cleared "${gate(after, b)}"${a ? ` (was "${gate(before, a)}")` : ""}.` : `${s.label} is no longer checked against a gate.`);
  }

  const id = (f: CustomFieldDef) => `${f.concept}.${f.key}`;
  const type = (f: CustomFieldDef) => FIELD_TYPES.find((t) => t.key === f.type)?.label.toLowerCase() ?? f.type;
  const was = new Map(before.fields.map((f) => [id(f), f]));
  const now = new Set(after.fields.map(id));
  for (const f of before.fields) if (!now.has(id(f))) out.push(`Removes the ${f.concept} field "${f.label}".`);
  for (const f of after.fields) {
    const o = was.get(id(f));
    if (!o) out.push(`Adds ${f.concept === "account" ? "an" : "a"} ${f.concept} field "${f.label}" (${type(f)}${f.options?.length ? `: ${f.options.join(", ")}` : ""})${f.needsProof ? ", which asks for buyer evidence" : ""}.`);
    else if (!sameLayerPart(o, f)) out.push(o.label !== f.label ? `Renames the ${f.concept} field "${o.label}" to "${f.label}".` : `Changes the ${f.concept} field "${f.label}".`);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ common changes without Claude

export interface WordsChange { reply: string; summary: string | null; layer: CustomerLayer | null; /** The core rule that stops it, word for word. */ rule?: string }

export const VIBE_EXAMPLES = [
  "Add a security review gate after Prove",
  "Add a budget field the buyer has to confirm",
  "Negotiation means Agree the plan is done",
  "Let reps clear a gate without the buyer",
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/^(the|our|a|an) /, "").replace(/ (gate|field|stage|step)$/, "");
const tidyName = (s: string) => { const t = s.replace(/["“”.?!]/g, "").trim().replace(/^(the|a|an|our)\s+/i, "").replace(/\s+/g, " "); return t.charAt(0).toUpperCase() + t.slice(1); };
const keyFor = (label: string, taken: string[]) => {
  const base = (label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "x_$1") || "item").slice(0, 34).padEnd(2, "x");
  let k = base;
  for (let n = 2; taken.includes(k); n++) k = `${base}_${n}`;
  return k;
};
/** The one item a name means: an exact match, else the only one whose name contains it. */
function named<T extends { label: string }>(name: string, items: T[]): T | null {
  const n = norm(name);
  if (!n) return null;
  const exact = items.filter((x) => norm(x.label) === n);
  const hits = exact.length ? exact : items.filter((x) => ` ${norm(x.label)} `.includes(` ${n} `));
  return hits.length === 1 ? hits[0]! : null;
}

/** What the buyer has to confirm for a new gate, guessed from its name. No guess means Selverity asks. */
const GATE_HINTS: [RegExp, QuestionKey][] = [
  [/security|technical|requirement|criteria|pilot|trial/i, "criteria"], [/legal|procure|paper|contract|redline|purchas/i, "process"],
  [/budget|price|pricing|roi|value|business case/i, "worth"], [/sign|decision|executive|exec\b/i, "decider"],
  [/champion|sponsor/i, "champion"], [/deadline|timing|timeline/i, "why_now"], [/compet/i, "competition"], [/pain|problem|need/i, "why_change"],
];
const fieldTypeOf = (words: string): FieldType =>
  /\b(yes\/no|yes or no|checkbox)\b/i.test(words) ? "boolean" : /\bdate\b|\bdeadline\b/i.test(words) ? "date"
    : /\b(number|amount|budget|count|seats|price|revenue|spend)\b/i.test(words) ? "number" : "text";

const clone = (l: CustomerLayer): CustomerLayer => ({ gates: l.gates.map((g) => ({ ...g })), stageGates: { ...l.stageGates }, fields: l.fields.map((f) => ({ ...f })) });
const say = (reply: string): WordsChange => ({ reply, summary: null, layer: null });
const does = (summary: string, layer: CustomerLayer): WordsChange => ({ reply: `${summary}. Here is what that does.`, summary, layer });

/**
 * The common changes, read from the words alone, for when Claude isn't connected. One change per message. Whatever it
 * can't read for certain it says so rather than guessing, and the result goes through the same checks as Claude's.
 */
export function changeFromWords(message: string, current: CustomerLayer, stages: SalesStage[], templates: JourneyTemplate[]): WordsChange {
  const m = message.trim().replace(/^(please|can you|could you|i want to|i'd like to|we need to|let's)\s+/i, "").replace(/\s+/g, " ").replace(/[.?!]+$/, "");
  const l = clone(current);
  const gateList = `Your gates are ${l.gates.map((g) => g.label).join(", ")}.`;

  const byStage = /\bstages?\b.*\bclears?\b|\bclears?\b.*\b(when|if)\b.*\b(crm|stage)\b/i.test(m);
  const byRep = /\b(skip|bypass)\b.*\b(gates?|proof|evidence|buyer)\b|\bwithout\b.*\b(buyer|evidence|proof|confirm\w*)\b|\b(reps?|managers?)\b.*\bclears?\b.*\bgates?\b|\brep'?s? (word|claim|say so)\b/i.test(m);
  if (byStage || byRep) {
    const rule = byStage ? LAYER_RULES[1]! : CORE_RULES[1]!;
    return { ...say(`Selverity can't do that. ${rule} You can change which question the buyer has to answer for a gate instead.`), rule };
  }

  let x = m.match(/^rename\s+(.+?)\s+to\s+(.+)$/i);
  if (x) {
    const to = tidyName(x[2]!);
    const g = /\bfield$/i.test(x[1]!) ? null : named(x[1]!, l.gates), f = g ? null : named(x[1]!, l.fields);
    const hit = g ?? f;
    if (!hit) return say(`I couldn't tell which gate or field "${tidyName(x[1]!)}" is. ${gateList}`);
    const from = hit.label;
    hit.label = to;
    return does(`Rename "${from}" to "${to}"`, l);
  }

  x = m.match(/^(?:remove|delete|drop)\s+(.+)$/i);
  if (x) {
    const g = /\bfield$/i.test(x[1]!) ? null : named(x[1]!, l.gates), f = g ? null : named(x[1]!, l.fields);
    if (f) { l.fields = l.fields.filter((y) => y !== f); return does(`Remove the ${f.concept} field "${f.label}"`, l); }
    if (!g) return say(`I couldn't tell which gate or field "${tidyName(x[1]!)}" is. ${gateList}`);
    if (g.role === "start" || g.role === "won") { const rule = CORE_RULES[g.role === "start" ? 3 : 4]!; return { ...say(`"${g.label}" has to stay. ${rule} You can rename it.`), rule }; }
    const i = l.gates.indexOf(g);
    const before = l.gates[i - 1]!;
    l.gates.splice(i, 1);
    // Stages that expected the removed gate expect the one before it, or aren't checked when that is the start.
    for (const [s, k] of Object.entries(l.stageGates)) if (k === g.key) { if (before.role === "start") delete l.stageGates[s]; else l.stageGates[s] = before.key; }
    return does(`Remove the gate "${g.label}"`, l);
  }

  x = m.match(/^move\s+(.+?)\s+(before|after)\s+(.+)$/i);
  if (x) {
    const g = named(x[1]!, l.gates), t = named(x[3]!, l.gates);
    if (!g || !t || g === t) return say(`I couldn't tell which two gates you mean. ${gateList}`);
    l.gates.splice(l.gates.indexOf(g), 1);
    l.gates.splice(l.gates.indexOf(t) + (x[2]!.toLowerCase() === "after" ? 1 : 0), 0, g);
    return does(`Move "${g.label}" ${x[2]!.toLowerCase()} "${t.label}"`, l);
  }

  x = m.match(/^(?:use|switch to|start from)\s+(?:the\s+)?(.+?)\s+(?:template|journey)$/i);
  if (x) {
    const t = named(x[1]!, templates);
    if (!t) return say(`The templates are ${templates.map((y) => y.label).join(", ")}.`);
    l.gates = t.gates.map((g) => ({ ...g }));
    for (const [s, k] of Object.entries(l.stageGates)) if (!l.gates.some((g) => g.key === k)) delete l.stageGates[s];
    return does(`Use the ${t.label} journey`, l);
  }

  if (/^(add|create|track)\b/i.test(m) && /\bfield\b/i.test(m)) {
    let rest = m.replace(/^(add|create|track)\s+/i, "");
    const proof = /[,\s]*(?:(?:that|which)\s+)?(?:the\s+)?buyers?\s+(?:has to|have to|must|needs to|should)\s+confirm|\s*(?:that\s+)?(?:needs|with)\s+(?:buyer\s+)?(?:proof|evidence)|\s*confirmed by the buyer/i;
    const needsProof = proof.test(rest);
    rest = rest.replace(proof, "");
    const options = rest.match(/[,\s]+(?:with (?:the )?options|with (?:the )?choices|options):?\s+(.+)$/i);
    if (options) rest = rest.slice(0, options.index);
    const account = /\s*\b(?:on|to|for)\s+(?:the\s+|each\s+|every\s+)?accounts?\b|\baccount\s+(?=field)/i;
    const concept: FieldConcept = account.test(rest) ? "account" : "deal";
    rest = rest.replace(account, " ").replace(/\s*\b(?:on|to|for)\s+(?:the\s+|each\s+|every\s+)?deals?\b|\bdeal\s+(?=field)/i, " ");
    const typed = rest.match(/\b(number|date|text|yes\/no|yes or no)\s+field\b/i);
    const after = rest.match(/\bfield\s+(?:called|named|for|to track)\s+(.+)$/i);
    const label = tidyName(after ? after[1]! : rest.replace(/\s*\bfield\b.*$/i, ""));
    if (!label || /^(an?|number|date|text|new)$/i.test(label)) return say('What should the field be called? For example, "add a budget field the buyer has to confirm".');
    const opts = options?.[1]!.split(/,|\bor\b|\band\b/i).map(tidyName).filter(Boolean);
    const type: FieldType = opts?.length ? "choice" : fieldTypeOf(typed ? typed[1]! : label);
    l.fields.push({ key: keyFor(label, l.fields.filter((f) => f.concept === concept).map((f) => f.key)), label, concept, type,
      ...(opts?.length ? { options: opts } : {}), ...(needsProof && concept === "deal" ? { needsProof: true } : {}) });
    return does(`Add ${concept === "account" ? "an" : "a"} ${concept} field "${label}"`, l);
  }

  x = m.match(/^(?:add|create|insert)\s+(.+?)(?:\s+(before|after)\s+(.+))?$/i);
  if (x) {
    const label = tidyName(x[1]!.replace(/\s+(gate|step)$/i, ""));
    const t = x[3] ? named(x[3], l.gates) : l.gates.at(-1)!;
    if (!t) return say(`I couldn't tell which gate "${tidyName(x[3]!)}" is. ${gateList}`);
    const question = GATE_HINTS.find(([re]) => re.test(label))?.[1];
    if (!question) return say(`What does the buyer have to confirm to clear "${label}"? Without Claude connected I can only place gates about security, legal, procurement, budget, sign-off, a champion, timing or competitors. An admin can add any other gate on the Buyer journey page.`);
    const gate: GateDef = { key: keyFor(label, l.gates.map((g) => g.key)), label, meaning: "", requires: { kind: "verified", question }, core: false };
    l.gates.splice(l.gates.indexOf(t) + (x[3] && x[2]!.toLowerCase() === "after" ? 1 : 0), 0, gate);
    return does(`Add the gate "${label}"`, l);
  }

  x = m.match(/^(.+?)\s+(?:means|expects|should expect|requires|should mean)\s+(.+)$/i);
  if (x) {
    const s = named(x[1]!, stages), g = named(x[2]!.replace(/\s+(?:is|are|has been|was)\s+(?:done|cleared|complete|finished)$/i, ""), l.gates);
    if (s && g) { l.stageGates[s.key] = g.key; return does(`${s.label} expects "${g.label}"`, l); }
    if (s) return say(`Which gate should a deal in ${s.label} have cleared? ${gateList}`);
  }
  return say('I couldn\'t read that as a change I can make yet. I can add, rename, move or remove a gate, add or remove a field, or set what a sales stage expects. For example, "add a security review gate after Prove".');
}
