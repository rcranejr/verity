import { QUESTION_KEYS, type QuestionKey } from "./dealTruth.js";
import { DEFAULT_WEIGHTS, type ScoreWeights } from "./truthScore.js";

/**
 * The Selverity ontology: the concepts Selverity reasons about, the rules between them, and the limits on what a
 * customer may change. Only Selverity edits and publishes this file. Customers shape their own Selverity through
 * extensions (custom fields, gates, weights, vocabulary), and every extension is checked against these rules,
 * so the evidence logic keeps working whatever a customer builds.
 */
export const ONTOLOGY_VERSION = "1.0.0";

// ------------------------------------------------------------------------------------------------ roles

export const ROLES = [
  { key: "rep", label: "Account executive", leads: false, companyWide: false },
  { key: "se", label: "Sales engineer", leads: false, companyWide: false },
  { key: "csm", label: "Customer success manager", leads: false, companyWide: false },
  { key: "manager", label: "Manager", leads: true, companyWide: false },
  { key: "vp", label: "VP of sales", leads: true, companyWide: true },
  { key: "cro", label: "Chief Revenue Officer", leads: true, companyWide: true },
  { key: "cco", label: "Chief Customer Officer", leads: true, companyWide: true },
  { key: "revops", label: "RevOps", leads: true, companyWide: true },
  { key: "admin", label: "Admin", leads: true, companyWide: true },
] as const;

export type RoleKey = (typeof ROLES)[number]["key"];
export const ROLE_KEYS = ROLES.map((r) => r.key) as [RoleKey, ...RoleKey[]];
/** Roles that lead people: they see team views and can act on their team's records. */
export const LEADER_ROLES: RoleKey[] = ROLES.filter((r) => r.leads).map((r) => r.key);
/** Roles that see the whole company. */
export const COMPANY_ROLES: RoleKey[] = ROLES.filter((r) => r.companyWide).map((r) => r.key);
/** Roles that may publish customer extensions built with Claude. */
export const EXTENSION_PUBLISHERS: RoleKey[] = ["revops", "admin"];

// ------------------------------------------------------------------------------------------------ concepts

export interface ConceptDef { key: string; label: string; meaning: string; extensible: boolean }

export const CONCEPTS = [
  { key: "account", label: "Account", meaning: "A company we sell to or serve.", extensible: true },
  { key: "deal", label: "Deal", meaning: "One buying decision at an account.", extensible: true },
  { key: "stakeholder", label: "Stakeholder", meaning: "A person on the buyer's side, with a role confirmed by evidence.", extensible: true },
  { key: "evidence", label: "Evidence", meaning: "Something the buyer said or did, from a call, meeting, email or document.", extensible: false },
  { key: "question", label: "Deal Proof question", meaning: "One of eight plain-English questions every methodology maps onto.", extensible: false },
  { key: "gate", label: "Journey gate", meaning: "A step the buyer clears with evidence, never by a CRM stage.", extensible: true },
  { key: "promise", label: "Promise", meaning: "Value the sale promised, later proven or not.", extensible: true },
  { key: "signal", label: "Signal", meaning: "An outside event (news, hiring, people moves) that may change a deal or customer.", extensible: true },
  { key: "pulse", label: "Customer pulse", meaning: "A customer's health, read from six evidence-backed parts.", extensible: false },
  { key: "proposal", label: "Proposal", meaning: "A document built from the buyer's own words.", extensible: true },
  { key: "customer", label: "Customer", meaning: "An account that has bought, with renewals and expansion.", extensible: true },
] as const satisfies readonly ConceptDef[];

export type ConceptKey = (typeof CONCEPTS)[number]["key"];
export const conceptByKey = new Map<string, ConceptDef>(CONCEPTS.map((c) => [c.key, c]));

// ------------------------------------------------------------------------------------------------ requirements

export type DealFact = "buyerEvidence" | "proposalSent" | "isWon";
const DEAL_FACTS: DealFact[] = ["buyerEvidence", "proposalSent", "isWon"];

/** What has to be true for a gate to be cleared. Declarative, so customer gates can be checked before they run. */
export type Requirement =
  | { kind: "always" }
  | { kind: "verified"; question: QuestionKey }
  | { kind: "verified_or_claimed"; question: QuestionKey }
  | { kind: "fact"; fact: DealFact }
  | { kind: "all"; of: Requirement[] }
  | { kind: "any"; of: Requirement[] };

export interface DealState { statuses: Record<string, string | undefined>; buyerEvidence: boolean; proposalSent: boolean; isWon: boolean }

export function meets(req: Requirement, d: DealState): boolean {
  switch (req.kind) {
    case "always": return true;
    case "verified": return d.statuses[req.question] === "verified";
    case "verified_or_claimed": return d.statuses[req.question] === "verified" || d.statuses[req.question] === "claimed";
    case "fact": return d[req.fact];
    case "all": return req.of.every((r) => meets(r, d));
    case "any": return req.of.some((r) => meets(r, d));
  }
}

/** True when the requirement can only be met with something the buyer verified. A rep's claim alone never clears it. */
export function needsBuyerProof(req: Requirement): boolean {
  switch (req.kind) {
    case "verified": return true;
    case "fact": return req.fact === "buyerEvidence";
    case "all": return req.of.some(needsBuyerProof);
    case "any": return req.of.length > 0 && req.of.every(needsBuyerProof);
    default: return false;
  }
}

// ------------------------------------------------------------------------------------------------ journey gates

/**
 * What a gate means to Selverity's code, whatever the customer calls it. The code keys off roles, never gate names,
 * so a customer can rename or redefine any gate. Every journey has one start gate (first) and one won gate (last).
 */
export type GateRole = "start" | "close_plan" | "won";
export interface GateDef { key: string; label: string; meaning: string; requires: Requirement; core: boolean; role?: GateRole }

export const JOURNEY_GATES: GateDef[] = [
  { key: "target", label: "Target", meaning: "It's a deal.", requires: { kind: "always" }, core: true, role: "start" },
  { key: "plan_open", label: "Plan & open", meaning: "The buyer met with us.", requires: { kind: "fact", fact: "buyerEvidence" }, core: true },
  { key: "discover", label: "Discover", meaning: "Their problem and its cost.",
    requires: { kind: "all", of: [{ kind: "verified", question: "why_change" }, { kind: "verified_or_claimed", question: "worth" }] }, core: true },
  { key: "prove", label: "Prove", meaning: "They agreed what we'll be judged on.", requires: { kind: "verified", question: "criteria" }, core: true },
  { key: "agree_plan", label: "Agree the plan", meaning: "Close plan and signer, from them.",
    requires: { kind: "all", of: [{ kind: "verified", question: "process" }, { kind: "verified", question: "decider" }] }, core: true, role: "close_plan" },
  { key: "propose", label: "Propose", meaning: "The number, confirmed.",
    requires: { kind: "all", of: [{ kind: "fact", fact: "proposalSent" }, { kind: "verified", question: "worth" }] }, core: true },
  { key: "close", label: "Close", meaning: "Won.", requires: { kind: "fact", fact: "isWon" }, core: true, role: "won" },
];

/** The gate a deal is working on: 1-based position of the first gate not cleared, or gates.length + 1 when all are. */
export function currentGate(d: DealState, gates: GateDef[] = JOURNEY_GATES): number {
  const at = gates.findIndex((g) => !meets(g.requires, d));
  return at === -1 ? gates.length + 1 : at + 1;
}

/** The core journey with a customer's own gates placed after the core gate each one names. */
export function journeyWith(extensions: Extension[]): GateDef[] {
  const out = [...JOURNEY_GATES];
  for (const e of extensions) {
    if (e.kind !== "gate") continue;
    const i = out.findIndex((g) => g.key === e.after);
    if (i === -1) continue;
    let j = i + 1;
    while (j < out.length && !out[j]!.core) j++; // keep custom gates in the order they were added
    out.splice(j, 0, { key: e.key, label: e.label, meaning: e.meaning ?? "", requires: e.requires, core: false });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ weights and bounds

export type Range = readonly [min: number, max: number];

/** How far a customer may move the Deal Proof weights. A verified answer always counts in full. */
export const TRUTH_WEIGHT_BOUNDS: Record<keyof ScoreWeights, Range> = {
  verified: [1, 1],
  claimed: [0, 0.5],
  contradicted: [-1, -0.25],
  halfLifeDays: [14, 180],
  recencyFloor: [0.25, 1],
};

const clampTo = (v: number, [lo, hi]: Range) => Math.max(lo, Math.min(hi, v));

/** A customer's saved weights, held inside the ontology's bounds. Unknown or non-numeric values fall back to the default. */
export function boundedTruthWeights(saved: object | null | undefined, bounds: Record<keyof ScoreWeights, Range> = TRUTH_WEIGHT_BOUNDS, defaults: ScoreWeights = DEFAULT_WEIGHTS): ScoreWeights {
  const out = { ...defaults };
  for (const k of Object.keys(bounds) as (keyof ScoreWeights)[]) {
    const v = (saved as Record<string, unknown> | null | undefined)?.[k];
    if (typeof v === "number" && Number.isFinite(v)) out[k] = clampTo(v, bounds[k]);
  }
  return out;
}

export interface PulsePartDef { key: string; label: string; weight: number; bounds: Range }

/** The six parts of customer pulse, their default weights (summing to 1) and how far a customer may move each. */
export const PULSE_PARTS: PulsePartDef[] = [
  { key: "value", label: "Value proven", weight: 0.25, bounds: [0.15, 0.4] },
  { key: "sponsor", label: "Sponsor", weight: 0.2, bounds: [0.1, 0.3] },
  { key: "usage", label: "Usage", weight: 0.2, bounds: [0.05, 0.35] },
  { key: "sentiment", label: "Sentiment", weight: 0.15, bounds: [0.05, 0.25] },
  { key: "support", label: "Support", weight: 0.1, bounds: [0, 0.2] },
  { key: "outside", label: "Outside", weight: 0.1, bounds: [0, 0.2] },
];

export const DEFAULT_PULSE_WEIGHTS: Record<string, number> = Object.fromEntries(PULSE_PARTS.map((p) => [p.key, p.weight]));

// ------------------------------------------------------------------------------------------------ extensions

export type FieldType = "text" | "number" | "date" | "boolean" | "choice";

export type Extension =
  | { kind: "field"; concept: ConceptKey; key: string; label: string; type: FieldType; options?: string[] }
  | { kind: "gate"; key: string; label: string; meaning?: string; after: string; requires: Requirement }
  | { kind: "truth_weights"; values: Partial<ScoreWeights> }
  | { kind: "pulse_weights"; values: Record<string, number> }
  | { kind: "term"; concept: ConceptKey; label: string };

const KEY = /^[a-z][a-z0-9_]{1,39}$/;

function requirementErrors(req: Requirement, path = "requires"): string[] {
  switch (req.kind) {
    case "always": return [];
    case "verified": case "verified_or_claimed":
      return (QUESTION_KEYS as string[]).includes(req.question) ? [] : [`${path}: "${req.question}" is not a Deal Proof question.`];
    case "fact": return DEAL_FACTS.includes(req.fact) ? [] : [`${path}: "${req.fact}" is not a known deal fact.`];
    case "all": case "any":
      return req.of.length ? req.of.flatMap((r, i) => requirementErrors(r, `${path}.${req.kind}[${i}]`)) : [`${path}: "${req.kind}" needs at least one requirement.`];
    default: return [`${path}: unknown requirement.`];
  }
}

/**
 * Check one extension against the ontology and the customer's existing extensions. Returns plain-English
 * problems; an empty list means it may be published. This is the only gate between Claude and a customer's Selverity.
 */
export function validateExtension(ext: Extension, existing: Extension[] = []): string[] {
  const errs: string[] = [];
  switch (ext.kind) {
    case "field": {
      const c = conceptByKey.get(ext.concept);
      if (!c) errs.push(`"${ext.concept}" is not a Selverity concept.`);
      else if (!c.extensible) errs.push(`${c.label} is part of Selverity's core and can't take custom fields.`);
      if (!KEY.test(ext.key)) errs.push("Field key must be lowercase letters, numbers and underscores, 2-40 long.");
      if (!ext.label.trim()) errs.push("Field needs a label.");
      if (ext.type === "choice" && !(ext.options?.length)) errs.push("A choice field needs at least one option.");
      if (existing.some((e) => e.kind === "field" && e.concept === ext.concept && e.key === ext.key)) errs.push(`${ext.concept} already has a field "${ext.key}".`);
      break;
    }
    case "gate": {
      if (!KEY.test(ext.key)) errs.push("Gate key must be lowercase letters, numbers and underscores, 2-40 long.");
      if (!ext.label.trim()) errs.push("Gate needs a label.");
      if (JOURNEY_GATES.some((g) => g.key === ext.key) || existing.some((e) => e.kind === "gate" && e.key === ext.key)) errs.push(`A gate "${ext.key}" already exists.`);
      const after = JOURNEY_GATES.find((g) => g.key === ext.after);
      if (!after) errs.push(`"${ext.after}" is not a core journey gate.`);
      else if (after.key === "close") errs.push("Nothing can come after Close.");
      const reqErrs = requirementErrors(ext.requires);
      errs.push(...reqErrs);
      if (!reqErrs.length && !needsBuyerProof(ext.requires)) errs.push("A gate must need something the buyer verified. A rep's claim alone can't clear it.");
      break;
    }
    case "truth_weights":
      for (const [k, v] of Object.entries(ext.values)) {
        const b = TRUTH_WEIGHT_BOUNDS[k as keyof ScoreWeights];
        if (!b) errs.push(`"${k}" is not a Deal Proof weight.`);
        else if (typeof v !== "number" || v < b[0] || v > b[1]) errs.push(`${k} must be between ${b[0]} and ${b[1]}.`);
      }
      break;
    case "pulse_weights": {
      const merged = { ...DEFAULT_PULSE_WEIGHTS };
      for (const [k, v] of Object.entries(ext.values)) {
        const p = PULSE_PARTS.find((x) => x.key === k);
        if (!p) { errs.push(`"${k}" is not a pulse part.`); continue; }
        if (typeof v !== "number" || v < p.bounds[0] || v > p.bounds[1]) errs.push(`${p.label} weight must be between ${p.bounds[0]} and ${p.bounds[1]}.`);
        else merged[k] = v;
      }
      const sum = Object.values(merged).reduce((a, b) => a + b, 0);
      if (!errs.length && Math.abs(sum - 1) > 0.001) errs.push(`Pulse weights must add up to 1 (they add up to ${Math.round(sum * 100) / 100}).`);
      break;
    }
    case "term": {
      if (!conceptByKey.has(ext.concept)) errs.push(`"${ext.concept}" is not a Selverity concept.`);
      if (!ext.label.trim() || ext.label.length > 40) errs.push("A term needs a label of 1-40 characters.");
      break;
    }
    default: errs.push("Unknown extension.");
  }
  return errs;
}
