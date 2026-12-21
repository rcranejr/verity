import { QUESTION_KEYS } from "./dealTruth.js";
import { DEFAULT_WEIGHTS, type ScoreWeights } from "./truthScore.js";
import {
  CONCEPTS, JOURNEY_GATES, ONTOLOGY_VERSION, PULSE_PARTS, TRUTH_WEIGHT_BOUNDS, needsBuyerProof,
  type GateDef, type PulsePartDef, type Range, type Requirement,
} from "./ontology.js";

/**
 * The ontology as data. Verity staff edit a draft of this document in the Verity Console, check it, and publish it
 * as a new version; the app reads the published version at runtime. The calculations (how truth and pulse are
 * worked out) stay in code: the document names them and sets their weights and ranges.
 */
export interface OntologyConcept { key: string; label: string; meaning: string; extensible: boolean }
export interface OntologyRelation { from: string; to: string; label: string }
export interface OntologyDoc {
  version: string;
  concepts: OntologyConcept[];
  relations: OntologyRelation[];
  gates: GateDef[];
  truthWeights: { defaults: ScoreWeights; bounds: Record<keyof ScoreWeights, Range> };
  pulseParts: PulsePartDef[];
}

/** Concepts the code depends on: they can be renamed and redescribed, never removed. */
export const REQUIRED_CONCEPTS = ["account", "deal", "stakeholder", "evidence", "question", "gate", "promise", "signal", "pulse", "proposal", "customer"];
/** Gates the code depends on, in this order. Verity can rename them, change what clears them and add gates between them. */
export const REQUIRED_GATES = JOURNEY_GATES.map((g) => g.key);
/** Outer limits no ontology version may cross, whatever staff set. */
const HARD_LIMITS: Record<keyof ScoreWeights, Range> = { verified: [1, 1], claimed: [0, 0.75], contradicted: [-1, 0], halfLifeDays: [1, 365], recencyFloor: [0, 1] };
const PULSE_KEYS = PULSE_PARTS.map((p) => p.key);

export const BUILT_IN_RELATIONS: OntologyRelation[] = [
  { from: "account", to: "deal", label: "has" },
  { from: "account", to: "customer", label: "becomes" },
  { from: "deal", to: "stakeholder", label: "involves" },
  { from: "stakeholder", to: "evidence", label: "gives" },
  { from: "evidence", to: "question", label: "answers" },
  { from: "question", to: "gate", label: "clears" },
  { from: "deal", to: "gate", label: "moves through" },
  { from: "evidence", to: "proposal", label: "written from" },
  { from: "proposal", to: "promise", label: "makes" },
  { from: "customer", to: "pulse", label: "has" },
  { from: "signal", to: "pulse", label: "moves" },
  { from: "promise", to: "pulse", label: "proven in" },
];

/** The ontology as shipped in code: version 1.0.0, used until Verity publishes one from the Console. */
export function builtInOntology(): OntologyDoc {
  return structuredClone({
    version: ONTOLOGY_VERSION,
    concepts: CONCEPTS.map((c) => ({ ...c })),
    relations: BUILT_IN_RELATIONS,
    gates: JOURNEY_GATES,
    truthWeights: { defaults: DEFAULT_WEIGHTS, bounds: TRUTH_WEIGHT_BOUNDS },
    pulseParts: PULSE_PARTS,
  });
}

const KEY = /^[a-z][a-z0-9_]{1,39}$/;

function requirementProblems(req: Requirement, where: string): string[] {
  switch (req?.kind) {
    case "always": return [];
    case "verified": case "verified_or_claimed":
      return (QUESTION_KEYS as string[]).includes(req.question) ? [] : [`${where}: "${req.question}" is not a Deal Truth question.`];
    case "fact": return ["buyerEvidence", "proposalSent", "isWon"].includes(req.fact) ? [] : [`${where}: "${req.fact}" is not a deal fact.`];
    case "all": case "any":
      return Array.isArray(req.of) && req.of.length ? req.of.flatMap((r) => requirementProblems(r, where)) : [`${where}: "${req.kind}" needs at least one requirement.`];
    default: return [`${where}: unknown requirement.`];
  }
}

/** Everything wrong with an ontology document, in plain English. An empty list means it can be published. */
export function validateOntology(doc: OntologyDoc): string[] {
  const p: string[] = [];
  if (!/^\d+\.\d+\.\d+$/.test(doc.version ?? "")) p.push("Version must look like 1.2.0.");

  // Concepts and relations
  const keys = new Set<string>();
  for (const c of doc.concepts ?? []) {
    if (!KEY.test(c.key)) p.push(`Concept key "${c.key}" must be lowercase letters, numbers and underscores.`);
    if (keys.has(c.key)) p.push(`Concept "${c.key}" appears twice.`);
    keys.add(c.key);
    if (!c.label?.trim()) p.push(`Concept "${c.key}" needs a label.`);
  }
  for (const k of REQUIRED_CONCEPTS) if (!keys.has(k)) p.push(`Concept "${k}" is used by Verity's code and can't be removed.`);
  for (const k of ["evidence", "question", "pulse"]) if (doc.concepts?.find((c) => c.key === k)?.extensible) p.push(`"${k}" must stay locked: customers can't extend it.`);
  for (const r of doc.relations ?? []) {
    if (!keys.has(r.from) || !keys.has(r.to)) p.push(`Relationship "${r.label}" points at a concept that doesn't exist.`);
    if (!r.label?.trim()) p.push(`A relationship from "${r.from}" to "${r.to}" needs a label.`);
  }

  // Gates: required ones present and in order, Target first, Close last, every other gate needs buyer proof
  const gateKeys = (doc.gates ?? []).map((g) => g.key);
  if (new Set(gateKeys).size !== gateKeys.length) p.push("Two gates share a key.");
  const order = REQUIRED_GATES.map((k) => gateKeys.indexOf(k));
  REQUIRED_GATES.forEach((k, i) => { if (order[i] === -1) p.push(`Gate "${k}" is used by Verity's code and can't be removed.`); });
  if (order.every((i) => i >= 0) && order.some((v, i) => i > 0 && v < order[i - 1]!)) p.push("The core gates must stay in their order.");
  if (gateKeys[0] !== "target") p.push("Target must be the first gate.");
  if (gateKeys[gateKeys.length - 1] !== "close") p.push("Close must be the last gate.");
  for (const g of doc.gates ?? []) {
    if (!KEY.test(g.key)) p.push(`Gate key "${g.key}" must be lowercase letters, numbers and underscores.`);
    if (!g.label?.trim()) p.push(`Gate "${g.key}" needs a label.`);
    const reqP = requirementProblems(g.requires, `Gate "${g.label || g.key}"`);
    p.push(...reqP);
    if (!reqP.length && g.key !== "target" && g.key !== "close" && !needsBuyerProof(g.requires))
      p.push(`Gate "${g.label}" must need something the buyer verified.`);
  }

  // Truth weights
  const tw = doc.truthWeights;
  for (const k of Object.keys(HARD_LIMITS) as (keyof ScoreWeights)[]) {
    const b = tw?.bounds?.[k], d = tw?.defaults?.[k], hard = HARD_LIMITS[k];
    if (!b || typeof d !== "number") { p.push(`Truth weight "${k}" is missing.`); continue; }
    if (b[0] > b[1]) p.push(`Truth weight "${k}": the lowest allowed is above the highest.`);
    if (b[0] < hard[0] || b[1] > hard[1]) p.push(`Truth weight "${k}" must stay between ${hard[0]} and ${hard[1]}.`);
    if (d < b[0] || d > b[1]) p.push(`Truth weight "${k}": the default ${d} is outside its own range.`);
  }

  // Pulse
  const parts = doc.pulseParts ?? [];
  if (parts.map((x) => x.key).sort().join() !== [...PULSE_KEYS].sort().join()) p.push(`Pulse must have exactly these parts: ${PULSE_KEYS.join(", ")}.`);
  for (const x of parts) {
    if (x.bounds[0] > x.bounds[1] || x.bounds[0] < 0 || x.bounds[1] > 1) p.push(`Pulse part "${x.label}": range must be within 0 to 1, lowest first.`);
    if (x.weight < x.bounds[0] || x.weight > x.bounds[1]) p.push(`Pulse part "${x.label}": the default is outside its range.`);
  }
  const sum = parts.reduce((a, x) => a + x.weight, 0);
  if (parts.length && Math.abs(sum - 1) > 0.001) p.push(`Pulse defaults must add up to 100% (they add up to ${Math.round(sum * 100)}%).`);
  return p;
}

/** The next version number: a minor bump for most changes, a major bump when concepts or gates were removed. */
export function nextVersion(from: string, removedSomething: boolean): string {
  const [maj, min] = from.split(".").map(Number) as [number, number];
  return removedSomething ? `${maj + 1}.0.0` : `${maj}.${min + 1}.0`;
}

/** JSON with sorted keys, so documents compare equal after a round trip through Postgres jsonb (which reorders keys). */
const same = (a: unknown, b: unknown) => stable(a) === stable(b);
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

/** What changed between two versions, in plain English, for the publish screen and the log. */
export function diffOntology(a: OntologyDoc, b: OntologyDoc): string[] {
  const out: string[] = [];
  const byKey = <T extends { key: string }>(xs: T[]) => new Map(xs.map((x) => [x.key, x]));
  const ac = byKey(a.concepts), bc = byKey(b.concepts);
  for (const [k, c] of bc) {
    const o = ac.get(k);
    if (!o) out.push(`Added concept ${c.label}`);
    else if (o.label !== c.label || o.meaning !== c.meaning || o.extensible !== c.extensible) out.push(`Changed concept ${c.label}`);
  }
  for (const [k, c] of ac) if (!bc.has(k)) out.push(`Removed concept ${c.label}`);
  const rel = (r: OntologyRelation) => `${r.from}|${r.label}|${r.to}`;
  const ar = new Set(a.relations.map(rel)), br = new Set(b.relations.map(rel));
  for (const r of b.relations) if (!ar.has(rel(r))) out.push(`Added relationship: ${r.from} ${r.label} ${r.to}`);
  for (const r of a.relations) if (!br.has(rel(r))) out.push(`Removed relationship: ${r.from} ${r.label} ${r.to}`);
  const ag = byKey(a.gates), bg = byKey(b.gates);
  for (const [k, g] of bg) {
    const o = ag.get(k);
    if (!o) out.push(`Added gate ${g.label}`);
    else if (!same(o, g)) out.push(`Changed gate ${g.label}`);
  }
  for (const [k, g] of ag) if (!bg.has(k)) out.push(`Removed gate ${g.label}`);
  if (JSON.stringify(a.gates.map((g) => g.key)) !== JSON.stringify(b.gates.map((g) => g.key)) && [...bg.keys()].every((k) => ag.has(k))) out.push("Reordered gates");
  if (!same(a.truthWeights, b.truthWeights)) out.push("Changed Deal Truth weights or ranges");
  if (!same(a.pulseParts, b.pulseParts)) out.push("Changed pulse weights or ranges");
  return out;
}

/** Customers whose saved Deal Truth weights fall outside a new version's ranges, and would be pulled back in. */
export function truthWeightImpact(doc: OntologyDoc, saved: Partial<Record<string, unknown>>): string[] {
  const out: string[] = [];
  for (const [k, b] of Object.entries(doc.truthWeights.bounds)) {
    const v = saved[k];
    if (typeof v === "number" && (v < b[0] || v > b[1])) out.push(`${k} ${v} would become ${Math.max(b[0], Math.min(b[1], v))}`);
  }
  return out;
}

/** The ontology as JSON-LD (schema.org + RDFS terms), so it can be loaded into a graph store such as GraphDB or Neo4j. */
export function ontologyJsonLd(doc: OntologyDoc) {
  const id = (k: string) => `verity:${k}`;
  return {
    "@context": { verity: "https://verity.app/ontology#", rdfs: "http://www.w3.org/2000/01/rdf-schema#", owl: "http://www.w3.org/2002/07/owl#",
      label: "rdfs:label", comment: "rdfs:comment", domain: { "@id": "rdfs:domain", "@type": "@id" }, range: { "@id": "rdfs:range", "@type": "@id" } },
    "@id": "verity:ontology", "@type": "owl:Ontology", "owl:versionInfo": doc.version,
    "@graph": [
      ...doc.concepts.map((c) => ({ "@id": id(c.key), "@type": "owl:Class", label: c.label, comment: c.meaning, "verity:extensible": c.extensible })),
      ...doc.relations.map((r) => ({ "@id": id(`${r.from}_${r.label.replace(/\W+/g, "_")}_${r.to}`), "@type": "owl:ObjectProperty", label: r.label, domain: id(r.from), range: id(r.to) })),
      ...doc.gates.map((g, i) => ({ "@id": id(`gate_${g.key}`), "@type": id("gate"), label: g.label, comment: g.meaning, "verity:order": i + 1, "verity:requires": JSON.stringify(g.requires) })),
    ],
  };
}
