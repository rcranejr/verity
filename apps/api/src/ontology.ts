import { BUILT_IN_TEMPLATES, builtInOntology, journeyProblems, withRoles, type GateDef, type OntologyDoc } from "@verity/core";
import type { Db } from "@verity/db";

export interface JourneySource { kind: "default" | "custom"; version: number | null; basedOn: string; note: string; savedAt: Date | null; savedBy: string | null; problems: string[] }

/**
 * The ontology the signed-in customer runs on: the version Verity published (or pinned them to), else the built-in one,
 * with the customer's own journey in place of the default one. A saved journey that breaks the core rules of the
 * version they're on (possible after Verity tightens a rule) is set aside until fixed, and the default runs instead.
 */
export async function loadOntology(db: Db): Promise<OntologyDoc> {
  return (await loadOntologyWithJourney(db)).doc;
}

export async function loadOntologyWithJourney(db: Db): Promise<{ doc: OntologyDoc; verityGates: GateDef[]; journey: JourneySource }> {
  const doc = (await db.query<{ doc: OntologyDoc | null }>("SELECT tenant_ontology() AS doc")).rows[0]?.doc ?? builtInOntology();
  doc.gates = withRoles(doc.gates);
  doc.templates ??= BUILT_IN_TEMPLATES; // versions published before templates existed offer the built-in ones
  const verityGates = doc.gates;
  const row = (await db.query<{ version: number; gates: GateDef[]; based_on: string; note: string; created_at: Date; name: string | null }>(
    `SELECT j.version, j.gates, j.based_on, j.note, j.created_at, u.name FROM tenant_journey_versions j LEFT JOIN users u ON u.id = j.created_by
     ORDER BY j.version DESC LIMIT 1`)).rows[0];
  if (!row) return { doc, verityGates, journey: { kind: "default", version: null, basedOn: "default", note: "", savedAt: null, savedBy: null, problems: [] } };
  const problems = journeyProblems(row.gates);
  if (!problems.length) doc.gates = row.gates;
  return { doc, verityGates, journey: { kind: "custom", version: row.version, basedOn: row.based_on, note: row.note, savedAt: row.created_at, savedBy: row.name, problems } };
}
