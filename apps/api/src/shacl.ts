import rdf from "@zazuko/env/web.js";
import SHACLValidator from "rdf-validate-shacl";
import { Parser } from "n3";
import { coreRuleShapes, dealTurtle, gateRules, journeyTurtle, ontologyTurtle, type DealRdf, type GateDef, type OntologyDoc } from "@verity/core";
import type { Db } from "@verity/db";

/**
 * Checks deals against the journey gates with a real W3C SHACL engine (rdf-validate-shacl), using the shapes in the
 * published ontology. Every failed rule comes back as the plain-English message stored on its shape.
 */

const parse = (ttl: string) => rdf.dataset(new Parser().parse(ttl));

/** A compiled validator per ontology version. Published versions never change, so the cache only grows by one per publish. */
const validators = new Map<string, SHACLValidator>();
function validatorFor(doc: OntologyDoc) {
  const key = `${doc.version}|${JSON.stringify(doc.gates)}`;
  let v = validators.get(key);
  if (!v) {
    if (validators.size > 50) validators.clear();
    v = new SHACLValidator(parse(ontologyTurtle(doc)), { factory: rdf });
    validators.set(key, v);
  }
  return v;
}

export interface GateCheck { key: string; label: string; meaning: string; cleared: boolean; missing: string[] }

export async function checkGates(doc: OntologyDoc, deal: DealRdf): Promise<{ gates: GateCheck[]; current: number }> {
  const report = await validatorFor(doc).validate(parse(dealTurtle(deal)));
  const rules = new Map(gateRules(doc).map((r) => [r.shape, r]));
  const failed = new Map<string, string[]>();
  for (const r of report.results) {
    const rule = r.sourceShape ? rules.get(r.sourceShape.value) : undefined;
    if (!rule) continue;
    const list = failed.get(rule.gate) ?? [];
    if (!list.includes(rule.message)) list.push(rule.message);
    failed.set(rule.gate, list);
  }
  const gates = doc.gates.map((g) => ({ key: g.key, label: g.label, meaning: g.meaning, cleared: !failed.has(g.key), missing: failed.get(g.key) ?? [] }));
  const at = gates.findIndex((g) => !g.cleared);
  return { gates, current: at === -1 ? gates.length + 1 : at + 1 };
}

/** Everything the RDF view of one deal needs. Row-level security decides whether the user may see it. */
export async function loadDealRdf(db: Db, dealId: string, statuses: Record<string, string>): Promise<DealRdf | null> {
  const deal = (await db.query<{ id: string; name: string; is_won: boolean; buyer: boolean; sent: boolean }>(
    `SELECT d.id, d.name, d.is_won,
       EXISTS (SELECT 1 FROM evidence e WHERE e.deal_id = d.id AND e.source_type <> 'rep_entry') AS buyer,
       EXISTS (SELECT 1 FROM proposals p JOIN proposal_versions v ON v.proposal_id = p.id JOIN proposal_recipients r ON r.version_id = v.id WHERE p.deal_id = d.id) AS sent
     FROM deals d WHERE d.id = $1`, [dealId])).rows[0];
  if (!deal) return null;
  const evidence = (await db.query<{ id: string; question_key: string; status: string; source_type: string; source_ref: string; source_url: string | null;
    speaker: string | null; quote: string | null; summary: string; occurred_at: Date; created_by: string; ai_call_id: string | null }>(
    `SELECT id, question_key, status, source_type, source_ref, source_url, speaker, quote, summary, occurred_at, created_by, ai_call_id
     FROM evidence WHERE deal_id = $1 ORDER BY occurred_at`, [dealId])).rows;
  return {
    id: deal.id, name: deal.name,
    facts: { buyerEvidence: deal.buyer, proposalSent: deal.sent, isWon: deal.is_won },
    answers: Object.entries(statuses).map(([question, status]) => ({ question, status })),
    evidence: evidence.map((e) => ({ id: e.id, question: e.question_key, status: e.status, sourceType: e.source_type, sourceRef: e.source_ref, sourceUrl: e.source_url,
      speaker: e.speaker, quote: e.quote, summary: e.summary, occurredAt: e.occurred_at, createdBy: e.created_by, aiCallId: e.ai_call_id })),
  };
}

/** The core rules, compiled once: they change only with a Selverity release. */
let coreValidator: SHACLValidator | null = null;

/** Checks a journey against the core rules with the SHACL engine. Returns each broken rule's message; empty means it conforms. */
export async function checkJourney(gates: GateDef[]): Promise<string[]> {
  coreValidator ??= new SHACLValidator(parse(coreRuleShapes()), { factory: rdf });
  const report = await coreValidator.validate(parse(journeyTurtle(gates, "https://verity.app/id/journey/check", "Journey")));
  return [...new Set(report.results.flatMap((r) => r.message.map((m) => m.value)))];
}
