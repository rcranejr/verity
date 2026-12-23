import { currentGate, type FieldType, type GateDef } from "./ontology.js";
import { journeyProblems, type JourneyDeal } from "./journey.js";

/**
 * The rest of a customer's own layer, beside their buyer journey: their own fields on deals and accounts, and which
 * gate each sales stage expects. Both are checked against core rules, like the journey:
 *   - A field value counts as verified only when it points to buyer evidence. Anything typed in stays claimed.
 *   - A sales stage never clears a gate. The stage map only flags deals whose stage is ahead of their evidence.
 */

// ------------------------------------------------------------------------------------------------ custom fields

export type FieldConcept = "deal" | "account";
export const FIELD_CONCEPTS: { key: FieldConcept; label: string }[] = [{ key: "deal", label: "Deal" }, { key: "account", label: "Account" }];
export const FIELD_TYPES: { key: FieldType; label: string }[] = [
  { key: "text", label: "Text" }, { key: "number", label: "Number" }, { key: "date", label: "Date" },
  { key: "boolean", label: "Yes / no" }, { key: "choice", label: "Pick one" },
];

export interface CustomFieldDef {
  key: string;
  label: string;
  concept: FieldConcept;
  type: FieldType;
  options?: string[];
  help?: string;
  /** When true, Selverity asks for buyer evidence behind the value; without it the value shows as claimed. Deal fields only. */
  needsProof?: boolean;
}

export const FIELD_LIMITS = { perConcept: 25, labelMax: 40, helpMax: 200, options: 20, optionMax: 40, textMax: 500 } as const;

/** Names Selverity already uses on each record. A custom field can't take one. */
export const RESERVED_FIELD_KEYS: Record<FieldConcept, string[]> = {
  deal: ["id", "name", "amount", "stage", "close_date", "owner", "owner_id", "account", "account_id", "is_closed", "is_won", "crm_id", "next_step", "truth", "gate"],
  account: ["id", "name", "website", "industry", "employees", "size_value", "owner", "owner_id", "crm_id", "pulse"],
};

const KEY = /^[a-z][a-z0-9_]{1,39}$/;

/** Everything wrong with a set of custom fields, in plain English. An empty list means they may go live. */
export function fieldProblems(fields: CustomFieldDef[]): string[] {
  const p: string[] = [];
  const seen = new Set<string>();
  for (const f of fields ?? []) {
    const name = `Field "${f.label?.trim() || f.key}"`;
    if (!FIELD_CONCEPTS.some((c) => c.key === f.concept)) { p.push(`${name}: fields go on deals or accounts.`); continue; }
    if (!KEY.test(f.key ?? "")) p.push(`${name}: its key must be lowercase letters, numbers and underscores.`);
    else if (RESERVED_FIELD_KEYS[f.concept].includes(f.key)) p.push(`${name}: "${f.key}" is already a built-in ${f.concept} field.`);
    const id = `${f.concept}.${f.key}`;
    if (seen.has(id)) p.push(`Two ${f.concept} fields share the key "${f.key}".`);
    seen.add(id);
    if (!f.label?.trim()) p.push(`Field "${f.key}" needs a name.`);
    else if (f.label.length > FIELD_LIMITS.labelMax) p.push(`${name}: the name can be at most ${FIELD_LIMITS.labelMax} characters.`);
    if ((f.help ?? "").length > FIELD_LIMITS.helpMax) p.push(`${name}: the help text can be at most ${FIELD_LIMITS.helpMax} characters.`);
    if (!FIELD_TYPES.some((t) => t.key === f.type)) p.push(`${name}: "${f.type}" is not a field type.`);
    if (f.type === "choice") {
      const opts = (f.options ?? []).map((o) => o.trim()).filter(Boolean);
      if (!opts.length) p.push(`${name}: a pick-one field needs at least one option.`);
      if (opts.length > FIELD_LIMITS.options) p.push(`${name}: at most ${FIELD_LIMITS.options} options.`);
      if (new Set(opts).size !== opts.length) p.push(`${name}: two options are the same.`);
      if (opts.some((o) => o.length > FIELD_LIMITS.optionMax)) p.push(`${name}: an option can be at most ${FIELD_LIMITS.optionMax} characters.`);
    } else if (f.options?.length) p.push(`${name}: only pick-one fields have options.`);
    if (f.needsProof && f.concept !== "deal") p.push(`${name}: only deal fields can ask for buyer evidence, because evidence comes from deals.`);
  }
  for (const c of FIELD_CONCEPTS) {
    const n = (fields ?? []).filter((f) => f.concept === c.key).length;
    if (n > FIELD_LIMITS.perConcept) p.push(`${c.label}s can have at most ${FIELD_LIMITS.perConcept} custom fields (this has ${n}).`);
  }
  return p;
}

/** Checks one value against its field. Returns the value to store, or a problem. */
export function fieldValue(f: CustomFieldDef, v: unknown): { ok: true; value: string | number | boolean | null } | { ok: false; problem: string } {
  if (v === null || v === undefined || v === "") return { ok: true, value: null };
  switch (f.type) {
    case "text": return typeof v === "string" && v.length <= FIELD_LIMITS.textMax ? { ok: true, value: v.trim() } : { ok: false, problem: `${f.label} must be text of at most ${FIELD_LIMITS.textMax} characters.` };
    case "number": { const n = typeof v === "number" ? v : Number(v); return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, problem: `${f.label} must be a number.` }; }
    case "date": return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? { ok: true, value: v } : { ok: false, problem: `${f.label} must be a date.` };
    case "boolean": return typeof v === "boolean" ? { ok: true, value: v } : { ok: false, problem: `${f.label} must be yes or no.` };
    case "choice": return typeof v === "string" && (f.options ?? []).includes(v) ? { ok: true, value: v } : { ok: false, problem: `${f.label} must be one of: ${(f.options ?? []).join(", ")}.` };
  }
}

/** What a field change does to values already entered: fields removed and fields whose type changed. */
export function fieldChanges(before: CustomFieldDef[], after: CustomFieldDef[], valueCounts: Record<string, number>) {
  const id = (f: CustomFieldDef) => `${f.concept}.${f.key}`;
  const next = new Map(after.map((f) => [id(f), f]));
  const prev = new Set(before.map(id));
  const removed: { label: string; concept: FieldConcept; values: number }[] = [];
  const retyped: { label: string; concept: FieldConcept; values: number; from: FieldType; to: FieldType }[] = [];
  for (const f of before) {
    const n = next.get(id(f));
    if (!n) removed.push({ label: f.label, concept: f.concept, values: valueCounts[id(f)] ?? 0 });
    else if (n.type !== f.type) retyped.push({ label: f.label, concept: f.concept, values: valueCounts[id(f)] ?? 0, from: f.type, to: n.type });
  }
  return { added: after.filter((f) => !prev.has(id(f))).map((f) => f.label), removed, retyped };
}

/** A field whose type changes can't keep values of the old type. Those changes must be a new field instead. */
export function fieldChangeProblems(changes: ReturnType<typeof fieldChanges>): string[] {
  return changes.retyped.filter((r) => r.values > 0).map((r) =>
    `Field "${r.label}": ${r.values} ${r.concept}${r.values === 1 ? " has" : "s have"} a value, so its type can't change. Add a new field instead.`);
}

// ------------------------------------------------------------------------------------------------ sales stages and gates

export interface SalesStage { key: string; label: string }
/** Sales stage key -> the gate a deal in that stage should already have cleared. Stages left out aren't checked. */
export type StageGates = Record<string, string>;

/** Everything wrong with a stage map, given the sales stages (in order) and the journey's gates. */
export function stageGateProblems(map: StageGates, stages: SalesStage[], gates: GateDef[]): string[] {
  const p: string[] = [];
  const label = (k: string) => stages.find((s) => s.key === k)?.label ?? k;
  let last = -1, lastStage = "";
  for (const [stage, gate] of Object.entries(map ?? {})) {
    if (!stages.some((s) => s.key === stage)) p.push(`"${stage}" is not one of your sales stages.`);
    if (!gates.some((g) => g.key === gate)) p.push(`Stage "${label(stage)}": "${gate}" is not a gate in your journey.`);
  }
  if (p.length) return p;
  for (const s of stages) {
    const gate = map[s.key];
    if (!gate) continue;
    const i = gates.findIndex((g) => g.key === gate);
    const g = gates[i]!;
    if (g.role === "start") p.push(`Stage "${s.label}": every deal clears the start gate, so expecting it checks nothing.`);
    if (g.role === "won" && s.key !== "closed_won") p.push(`Stage "${s.label}": only the closed won stage can expect the won gate.`);
    if (i < last) p.push(`Stage "${s.label}" comes after "${lastStage}" but expects an earlier gate. Later stages must expect the same gate or a later one.`);
    if (i >= last) { last = i; lastStage = s.label; }
  }
  return p;
}

/** A default stage map: spreads the middle gates over the open stages in order and leaves the won gate for closed won. */
export function suggestStageGates(stages: SalesStage[], gates: GateDef[]): StageGates {
  const open = stages.filter((s) => s.key !== "closed_won" && s.key !== "closed_lost");
  const middle = gates.filter((g) => g.role !== "start" && g.role !== "won");
  const out: StageGates = {};
  if (!middle.length) return out;
  open.forEach((s, i) => {
    // Stage i of n expects the gate i/n of the way through the middle gates (the first stage expects nothing).
    const at = Math.floor((i * middle.length) / Math.max(open.length, 1)) - 1;
    if (at >= 0) out[s.key] = middle[at]!.key;
  });
  const won = gates.find((g) => g.role === "won");
  if (won && stages.some((s) => s.key === "closed_won")) out.closed_won = won.key;
  return out;
}

/** at: the gate the deal is working on (its first gate not yet cleared). */
export interface StageGap { id: string; name: string; amount: number; stage: string; expects: string; at: string }

/** Open deals whose sales stage is ahead of their buyer evidence: the stage expects a gate the deal hasn't cleared. */
export function stageGaps(deals: (JourneyDeal & { stage: string })[], map: StageGates, stages: SalesStage[], gates: GateDef[]): StageGap[] {
  const out: StageGap[] = [];
  for (const d of deals) {
    const expects = map[d.stage];
    if (!expects) continue;
    const need = gates.findIndex((g) => g.key === expects) + 1;
    if (!need) continue;
    const now = currentGate(d.state, gates);
    if (now > need) continue;
    out.push({ id: d.id, name: d.name, amount: d.amount, stage: stages.find((s) => s.key === d.stage)?.label ?? d.stage,
      expects: gates[need - 1]!.label, at: now > gates.length ? "Won" : gates[now - 1]!.label });
  }
  return out.sort((a, b) => b.amount - a.amount);
}

/** The one place a gap is put into words, so the Deal Room, the preview and Claude say it the same way. */
export const stageGapText = (g: Pick<StageGap, "stage" | "expects" | "at">) =>
  `The CRM says ${g.stage}, which expects ${g.expects} cleared, but the buyer's evidence hasn't cleared it yet (the deal is working on ${g.at}).`;

// ------------------------------------------------------------------------------------------------ the whole layer

export interface CustomerLayer { gates: GateDef[]; stageGates: StageGates; fields: CustomFieldDef[] }

/** All core-rule problems with a customer layer, journey first. */
export function layerProblems(layer: CustomerLayer, stages: SalesStage[]): string[] {
  const journey = journeyProblems(layer.gates);
  const fields = fieldProblems(layer.fields);
  // A stage map can only be checked against a journey that is itself sound.
  const map = journey.length ? [] : stageGateProblems(layer.stageGates, stages, layer.gates);
  return [...journey, ...map, ...fields];
}

/** The core rules for fields and stages, added to the journey's own. */
export const LAYER_RULES: string[] = [
  "A custom field's value counts as verified only when it points to buyer evidence. Anything typed in stays claimed.",
  "A sales stage never clears a gate. Mapping a stage to a gate only flags deals whose stage is ahead of their evidence.",
  "Later sales stages expect the same gate or a later one, and only closed won expects the won gate.",
  `Custom fields go on deals and accounts (at most ${FIELD_LIMITS.perConcept} each) and can't reuse a built-in field's name.`,
];
