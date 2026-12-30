import { QUESTIONS } from "./dealTruth.js";
import type { OntologyDoc } from "./ontologyDoc.js";
import type { DealFact, GateDef, Requirement } from "./ontology.js";
import { CORE_RULES, GATE_ROLES, JOURNEY_LIMITS } from "./journey.js";

/**
 * The ontology and deal data as RDF, in W3C standards: OWL/RDFS for meaning, SHACL for the rules, PROV-O for where
 * every fact came from. Turtle text, so any RDF store (GraphDB, Stardog, Oxigraph…) or SHACL engine can load it.
 *
 * Journey gates become SHACL shapes. Each part of a gate's requirement is its own named shape with a plain-English
 * message, so when a deal can't move on, the SHACL report says exactly which rule failed.
 */

export const VERITY_NS = "https://verity.app/ontology#";
export const VERITY_DATA_NS = "https://verity.app/id/";

const PREFIXES = `@prefix v: <${VERITY_NS}> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
`;

/** A Turtle string literal. */
export function lit(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}"`;
}
const pascal = (k: string) => k.split("_").map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");
const cls = (conceptKey: string) => `v:${pascal(conceptKey)}`;
const slug = (s: string) => s.replace(/\W+/g, "_");
const question = (k: string) => `v:q_${k}`;
const status = (s: string) => `v:status_${s}`;

export const STATUSES = ["verified", "claimed", "contradicted", "at_risk", "missing"] as const;
const FACT_TEXT: Record<DealFact, string> = {
  buyerEvidence: "evidence from the buyer themselves (a call, meeting, email or document)",
  proposalSent: "a proposal sent to the buyer",
  isWon: "the deal marked won",
};
const questionLabel = (k: string) => QUESTIONS.find((q) => q.key === k)?.label ?? k;

/** What a requirement asks for, in plain English, written as what's still needed. */
export function requirementText(req: Requirement): string {
  switch (req.kind) {
    case "always": return "nothing";
    case "verified": return `buyer-confirmed evidence for "${questionLabel(req.question)}"`;
    case "verified_or_claimed": return `evidence, confirmed or to confirm, for "${questionLabel(req.question)}"`;
    case "fact": return FACT_TEXT[req.fact];
    case "all": return req.of.map(requirementText).join(", and ");
    case "any": return `one of: ${req.of.map(requirementText).join("; or ")}`;
  }
}

/** One named SHACL shape per part of a gate's requirement. A top-level "all" is split so each piece reports on its own. */
export interface GateRule { shape: string; gate: string; message: string }
export function gateRules(doc: Pick<OntologyDoc, "gates">): GateRule[] {
  return doc.gates.flatMap((g) => {
    const parts = g.requires.kind === "all" ? g.requires.of : g.requires.kind === "always" ? [] : [g.requires];
    return parts.map((p, i) => ({ shape: `${VERITY_NS}rule_${g.key}_${i + 1}`, gate: g.key, message: `Needs ${requirementText(p)}.` }));
  });
}

/** A blank node shape that holds when the requirement holds for the focus deal. */
function nodeShape(req: Requirement): string {
  switch (req.kind) {
    case "always": return "[ ]";
    case "all": return `[ sh:and ( ${req.of.map(nodeShape).join(" ")} ) ]`;
    case "any": return `[ sh:or ( ${req.of.map(nodeShape).join(" ")} ) ]`;
    default: return `[ sh:property ${propertyBody(req)} ]`;
  }
}
/** The property constraint for a single requirement, as a bracketed blank node. */
function propertyBody(req: Extract<Requirement, { kind: "verified" | "verified_or_claimed" | "fact" }>): string {
  if (req.kind === "fact") return `[ sh:path v:${req.fact} ; sh:hasValue true ]`;
  const st = req.kind === "verified" ? `sh:hasValue ${status("verified")}` : `sh:in ( ${status("verified")} ${status("claimed")} )`;
  return `[ sh:path v:hasAnswer ; sh:qualifiedMinCount 1 ; sh:qualifiedValueShape [
      sh:property [ sh:path v:question ; sh:hasValue ${question(req.question)} ] , [ sh:path v:status ; ${st} ] ] ]`;
}
function ruleShape(rule: GateRule, req: Requirement): string {
  const head = `<${rule.shape}> v:ruleOf v:gate_${rule.gate} ; sh:targetClass v:Deal ; sh:message ${lit(rule.message)} ;`;
  if (req.kind === "verified" || req.kind === "verified_or_claimed" || req.kind === "fact")
    return `${head} a sh:PropertyShape ;\n  ${propertyBody(req).slice(1, -1).trim()} .`;
  return `${head} a sh:NodeShape ;\n  sh:node ${nodeShape(req)} .`;
}

/** The whole ontology version as Turtle: OWL classes and properties, Deal Proof questions, gates, and their SHACL rules. */
export function ontologyTurtle(doc: OntologyDoc): string {
  const out: string[] = [PREFIXES];
  out.push(`v: a owl:Ontology ; rdfs:label "Selverity ontology" ; owl:versionInfo ${lit(doc.version)} ;
  rdfs:comment "Owned and published by Selverity. Customers extend it; they never change it." .`);

  out.push("\n# Concepts");
  for (const c of doc.concepts) {
    const sup = c.key === "evidence" ? " ; rdfs:subClassOf prov:Entity" : c.key === "stakeholder" ? " ; rdfs:subClassOf prov:Person" : "";
    out.push(`${cls(c.key)} a owl:Class ; rdfs:label ${lit(c.label)} ; rdfs:comment ${lit(c.meaning)} ; v:extensible ${c.extensible}${sup} .`);
  }
  out.push(`v:Answer a owl:Class ; rdfs:label "Answer" ; rdfs:subClassOf prov:Entity ;
  rdfs:comment "Where a deal stands on one Deal Proof question, derived from its evidence." .
v:Status a owl:Class ; rdfs:label "Evidence status" .`);

  out.push("\n# Relationships between concepts");
  for (const r of doc.relations)
    out.push(`v:${r.from}_${slug(r.label)}_${r.to} a owl:ObjectProperty ; rdfs:label ${lit(r.label)} ; rdfs:domain ${cls(r.from)} ; rdfs:range ${cls(r.to)} .`);
  out.push(`v:hasAnswer a owl:ObjectProperty ; rdfs:domain ${cls("deal")} ; rdfs:range v:Answer .
v:question a owl:ObjectProperty, owl:FunctionalProperty ; rdfs:domain v:Answer ; rdfs:range ${cls("question")} .
v:hasEvidence a owl:ObjectProperty ; rdfs:domain ${cls("deal")} ; rdfs:range ${cls("evidence")} .
v:answers a owl:ObjectProperty ; rdfs:domain ${cls("evidence")} ; rdfs:range ${cls("question")} .
v:status a owl:ObjectProperty, owl:FunctionalProperty ; rdfs:range v:Status .
v:buyerEvidence a owl:DatatypeProperty ; rdfs:domain ${cls("deal")} ; rdfs:range xsd:boolean .
v:proposalSent a owl:DatatypeProperty ; rdfs:domain ${cls("deal")} ; rdfs:range xsd:boolean .
v:isWon a owl:DatatypeProperty ; rdfs:domain ${cls("deal")} ; rdfs:range xsd:boolean .
v:sourceType a owl:DatatypeProperty ; rdfs:domain ${cls("evidence")} .
v:sourceRef a owl:DatatypeProperty ; rdfs:domain ${cls("evidence")} .
v:quote a owl:DatatypeProperty ; rdfs:domain ${cls("evidence")} .
v:recordedBy a owl:DatatypeProperty ; rdfs:domain ${cls("evidence")} ; rdfs:comment "ai, user or sync" .
v:ruleOf a owl:ObjectProperty ; rdfs:range ${cls("gate")} .
v:order a owl:DatatypeProperty ; rdfs:range xsd:integer .`);

  out.push("\n# Deal Proof questions and evidence statuses");
  for (const q of QUESTIONS) out.push(`${question(q.key)} a ${cls("question")} ; rdfs:label ${lit(q.label)} .`);
  for (const s of STATUSES) out.push(`${status(s)} a v:Status ; rdfs:label ${lit(s.replace("_", " "))} .`);

  out.push("\n# Journey gates, in order");
  doc.gates.forEach((g, i) => out.push(`v:gate_${g.key} a ${cls("gate")} ; rdfs:label ${lit(g.label)} ; rdfs:comment ${lit(g.meaning)} ; v:order ${i + 1} .`));

  out.push("\n# SHACL rules: what clears each gate. A deal that breaks a rule has not cleared that gate.");
  const rules = gateRules(doc);
  let n = 0;
  for (const g of doc.gates) {
    const parts = g.requires.kind === "all" ? g.requires.of : g.requires.kind === "always" ? [] : [g.requires];
    for (const p of parts) out.push(ruleShape(rules[n++]!, p));
  }
  out.push("\n# Gate roles and the core rules every journey follows");
  for (const r of GATE_ROLES) out.push(`v:role_${r.key} a v:GateRole ; rdfs:label ${lit(r.label)} ; rdfs:comment ${lit(r.meaning)} .`);
  CORE_RULES.forEach((r, i) => out.push(`v:core_rule_${i + 1} a v:CoreRule ; rdfs:comment ${lit(r)} .`));
  out.push(coreRuleShapes(false));
  out.push("\n# Journeys: the default one and the templates customers start from");
  out.push(journeyTurtle(doc.gates, `${VERITY_NS}journey_default`, "Default journey", false));
  for (const t of doc.templates ?? []) out.push(journeyTurtle(t.gates, `${VERITY_NS}journey_${t.key}`, t.label, false));
  return out.join("\n") + "\n";
}

// ------------------------------------------------------------------------------------------------ deal data with provenance

export interface DealEvidenceRdf {
  id: string; question: string; status: string; sourceType: string; sourceRef: string; sourceUrl?: string | null;
  speaker?: string | null; quote?: string | null; summary: string; occurredAt: Date | string; createdBy: string; aiCallId?: string | null;
}
export interface DealRdf {
  id: string; name: string;
  facts: Record<DealFact, boolean>;
  answers: { question: string; status: string }[];
  evidence: DealEvidenceRdf[];
}

const SAFE_IRI = /^https?:\/\/[^\s<>"{}|\\^`]+$/;

/**
 * One deal as RDF: its facts, where it stands on each Deal Proof question, and every piece of evidence with W3C PROV-O
 * provenance (who said it, when, from which source, and whether a person, a sync or the AI recorded it).
 */
export function dealTurtle(d: DealRdf): string {
  const node = (kind: string, id: string) => `<${VERITY_DATA_NS}${kind}/${encodeURIComponent(id)}>`;
  const deal = node("deal", d.id);
  const out: string[] = [PREFIXES];
  out.push(`${deal} a v:Deal ; rdfs:label ${lit(d.name)} ;
  v:buyerEvidence ${d.facts.buyerEvidence} ; v:proposalSent ${d.facts.proposalSent} ; v:isWon ${d.facts.isWon} .`);
  for (const a of d.answers) {
    const ans = node("answer", `${d.id}/${a.question}`);
    const from = d.evidence.filter((e) => e.question === a.question).map((e) => node("evidence", e.id));
    out.push(`${deal} v:hasAnswer ${ans} .
${ans} a v:Answer ; v:question ${question(a.question)} ; v:status ${status(a.status)}${from.length ? ` ;\n  prov:wasDerivedFrom ${from.join(", ")}` : ""} .`);
  }
  for (const e of d.evidence) {
    const ev = node("evidence", e.id);
    const at = (e.occurredAt instanceof Date ? e.occurredAt : new Date(e.occurredAt)).toISOString();
    const lines = [
      `${ev} a v:Evidence, prov:Entity ; v:answers ${question(e.question)} ; v:status ${status(e.status)}`,
      `v:sourceType ${lit(e.sourceType)} ; v:sourceRef ${lit(e.sourceRef)} ; v:recordedBy ${lit(e.createdBy)}`,
      `prov:generatedAtTime ${lit(at)}^^xsd:dateTime ; rdfs:comment ${lit(e.summary)}`,
    ];
    if (e.quote) lines.push(`v:quote ${lit(e.quote)}`);
    if (e.sourceUrl) lines.push(SAFE_IRI.test(e.sourceUrl) ? `prov:hadPrimarySource <${e.sourceUrl}>` : `v:sourceUrl ${lit(e.sourceUrl)}`);
    if (e.speaker) lines.push(`prov:wasAttributedTo [ a prov:Person ; rdfs:label ${lit(e.speaker)} ]`);
    if (e.createdBy === "ai" && e.aiCallId) lines.push(`prov:wasGeneratedBy ${node("ai-call", e.aiCallId)}`);
    out.push(`${lines.join(" ;\n  ")} .`);
    if (e.createdBy === "ai" && e.aiCallId) out.push(`${node("ai-call", e.aiCallId)} a prov:Activity ; rdfs:label "Claude reading the source" .`);
    out.push(`${deal} v:hasEvidence ${ev} .`);
  }
  return out.join("\n") + "\n";
}

// ------------------------------------------------------------------------------------------------ journeys and the core rules

const REQ_CLASS: Record<string, string> = {
  always: "v:AlwaysRequirement", verified: "v:VerifiedRequirement", verified_or_claimed: "v:VerifiedOrClaimedRequirement",
  fact: "v:FactRequirement", all: "v:AllOf", any: "v:AnyOf",
};
function requirementNode(r: Requirement): string {
  switch (r.kind) {
    case "always": return `[ a ${REQ_CLASS.always} ]`;
    case "verified": case "verified_or_claimed": return `[ a ${REQ_CLASS[r.kind]} ; v:question ${question(r.question)} ]`;
    case "fact": return `[ a ${REQ_CLASS.fact} ; v:fact ${lit(r.fact)} ]`;
    case "all": case "any": return `[ a ${REQ_CLASS[r.kind]} ; v:part ${r.of.map(requirementNode).join(" , ")} ]`;
  }
}

/** A journey as RDF: its gates in order (linked by v:next), each typed by its role, with its requirement as a tree. */
export function journeyTurtle(gates: GateDef[], iri: string, label: string, withPrefixes = true): string {
  const gate = (k: string) => `<${iri}/gate/${encodeURIComponent(k)}>`;
  const out: string[] = withPrefixes ? [PREFIXES] : [];
  out.push(`<${iri}> a v:Journey ; rdfs:label ${lit(label)}${gates.length ? ` ;\n  v:gate ${gates.map((x) => gate(x.key)).join(", ")}` : ""} .`);
  gates.forEach((x, i) => {
    const types = ["v:JourneyGate", x.role === "start" ? "v:StartGate" : x.role === "won" ? "v:WonGate" : "v:MiddleGate", ...(x.role === "close_plan" ? ["v:ClosePlanGate"] : [])];
    const lines = [`${gate(x.key)} a ${types.join(", ")} ; v:order ${i + 1}`];
    if (x.label) lines.push(`rdfs:label ${lit(x.label)}`);
    if (x.meaning) lines.push(`rdfs:comment ${lit(x.meaning)}`);
    if (x.requires) lines.push(`v:requires ${requirementNode(x.requires)}`);
    if (i < gates.length - 1) lines.push(`v:next ${gate(gates[i + 1]!.key)}`);
    out.push(`${lines.join(" ;\n  ")} .`);
  });
  return out.join("\n") + "\n";
}

/** Unrolled to the deepest nesting a journey allows, since SHACL has no recursion. */
function nestedShapes(): string {
  const out: string[] = [];
  out.push(`v:IsVerified a sh:NodeShape ; sh:class v:VerifiedRequirement .
v:IsBuyerEvidence a sh:NodeShape ; sh:class v:FactRequirement ; sh:property [ sh:path v:fact ; sh:hasValue "buyerEvidence" ] .
v:IsWonFact a sh:NodeShape ; sh:class v:FactRequirement ; sh:property [ sh:path v:fact ; sh:hasValue "isWon" ] .
v:NeedsBuyerProof0 a sh:NodeShape ; sh:or ( v:IsVerified v:IsBuyerEvidence ) .
v:MentionsWon0 a sh:NodeShape ; sh:node v:IsWonFact .`);
  for (let k = 1; k < JOURNEY_LIMITS.maxDepth; k++) {
    out.push(`v:AllWithProof${k} a sh:NodeShape ; sh:class v:AllOf ; sh:property [ sh:path v:part ; sh:qualifiedValueShape v:NeedsBuyerProof${k - 1} ; sh:qualifiedMinCount 1 ] .
v:AnyWithProof${k} a sh:NodeShape ; sh:class v:AnyOf ; sh:property [ sh:path v:part ; sh:minCount 1 ; sh:node v:NeedsBuyerProof${k - 1} ] .
v:NeedsBuyerProof${k} a sh:NodeShape ; sh:or ( v:IsVerified v:IsBuyerEvidence v:AllWithProof${k} v:AnyWithProof${k} ) .
v:MentionsWon${k} a sh:NodeShape ; sh:or ( v:IsWonFact [ sh:property [ sh:path v:part ; sh:qualifiedValueShape v:MentionsWon${k - 1} ; sh:qualifiedMinCount 1 ] ] ) .`);
  }
  return out.join("\n");
}

/**
 * The core rules as SHACL shapes over journeys: rules that check other rules. Any journey, Selverity's or a customer's,
 * is loaded with journeyTurtle and validated against these. Messages match CORE_RULES.
 */
export function coreRuleShapes(withPrefixes = true): string {
  const top = JOURNEY_LIMITS.maxDepth - 1;
  const L = JOURNEY_LIMITS;
  return `${withPrefixes ? PREFIXES : ""}
# Core rules: every journey, Selverity's or a customer's, must conform.
${nestedShapes()}

v:JourneyRule a sh:NodeShape ; sh:targetClass v:Journey ;
  sh:property [ sh:path v:gate ; sh:minCount ${L.minGates} ; sh:maxCount ${L.maxGates} ; sh:message ${lit(`A journey has ${L.minGates} to ${L.maxGates} gates.`)} ] ,
    [ sh:path v:gate ; sh:qualifiedValueShape [ sh:class v:StartGate ] ; sh:qualifiedMinCount 1 ; sh:qualifiedMaxCount 1 ; sh:message "There is exactly one start gate." ] ,
    [ sh:path v:gate ; sh:qualifiedValueShape [ sh:class v:WonGate ] ; sh:qualifiedMinCount 1 ; sh:qualifiedMaxCount 1 ; sh:message "There is exactly one won gate." ] ,
    [ sh:path v:gate ; sh:qualifiedValueShape [ sh:class v:ClosePlanGate ] ; sh:qualifiedMaxCount 1 ; sh:message "There is at most one close plan gate." ] .

v:GateRule a sh:NodeShape ; sh:targetClass v:JourneyGate ;
  sh:property [ sh:path rdfs:label ; sh:minCount 1 ; sh:maxCount 1 ; sh:minLength 1 ; sh:maxLength ${L.labelMax} ; sh:message "Every gate has a name of up to ${L.labelMax} characters." ] ,
    [ sh:path v:requires ; sh:minCount 1 ; sh:maxCount 1 ; sh:message "Every gate has exactly one requirement." ] .

v:StartGateRule a sh:NodeShape ; sh:targetClass v:StartGate ;
  sh:property [ sh:path [ sh:inversePath v:next ] ; sh:maxCount 0 ; sh:message "The start gate comes first." ] ,
    [ sh:path v:requires ; sh:class v:AlwaysRequirement ; sh:message "The start gate is always cleared." ] .

v:WonGateRule a sh:NodeShape ; sh:targetClass v:WonGate ;
  sh:property [ sh:path v:next ; sh:maxCount 0 ; sh:message "The won gate comes last." ] ,
    [ sh:path v:requires ; sh:node v:IsWonFact ; sh:message "Only a won deal clears the won gate." ] .

v:MiddleGateRule a sh:NodeShape ; sh:targetClass v:MiddleGate ;
  sh:property [ sh:path v:requires ; sh:node v:NeedsBuyerProof${top} ; sh:message "Every gate between start and won needs something the buyer verified." ] ,
    [ sh:path v:requires ; sh:not v:MentionsWon${top} ; sh:message "Only the won gate can depend on the deal being won." ] .
`;
}
