import { BUILT_IN_TEMPLATES, builtInOntology, fieldProblems, journeyProblems, stageGateProblems, withRoles, type CustomFieldDef, type GateDef, type OntologyDoc, type SalesStage, type StageGates } from "@verity/core";
import type { Db } from "@verity/db";

export interface JourneySource { kind: "default" | "custom"; version: number | null; basedOn: string; note: string; savedAt: Date | null; savedBy: string | null; problems: string[] }

/**
 * The ontology the signed-in customer runs on: the version Selverity published (or pinned them to), else the built-in one,
 * with the customer's own journey in place of the default one. A saved journey that breaks the core rules of the
 * version they're on (possible after Selverity tightens a rule) is set aside until fixed, and the default runs instead.
 */
export async function loadOntology(db: Db): Promise<OntologyDoc> {
  return (await loadOntologyWithJourney(db)).doc;
}

export interface LayerExtras { stageGates: StageGates; fields: CustomFieldDef[]; stages: SalesStage[] }

/** The customer's sales stages in order, as set in their settings (closed lost isn't a step, so it's left out). */
export async function salesStages(db: Db): Promise<SalesStage[]> {
  const rows = (await db.query<{ stages: SalesStage[] }>("SELECT stages FROM tenant_settings")).rows[0]?.stages ?? [];
  return rows.map((s) => ({ key: s.key, label: s.label }));
}

export async function loadOntologyWithJourney(db: Db): Promise<{ doc: OntologyDoc; verityGates: GateDef[]; journey: JourneySource } & LayerExtras> {
  const doc = (await db.query<{ doc: OntologyDoc | null }>("SELECT tenant_ontology() AS doc")).rows[0]?.doc ?? builtInOntology();
  doc.gates = withRoles(doc.gates);
  doc.templates ??= BUILT_IN_TEMPLATES; // versions published before templates existed offer the built-in ones
  const verityGates = doc.gates;
  const stages = await salesStages(db);
  const row = (await db.query<{ version: number; gates: GateDef[]; stage_gates: StageGates; fields: CustomFieldDef[]; based_on: string; note: string; created_at: Date; name: string | null }>(
    `SELECT j.version, j.gates, j.stage_gates, j.fields, j.based_on, j.note, j.created_at, u.name FROM tenant_journey_versions j LEFT JOIN users u ON u.id = j.created_by
     ORDER BY j.version DESC LIMIT 1`)).rows[0];
  if (!row) return { doc, verityGates, stages, stageGates: {}, fields: [], journey: { kind: "default", version: null, basedOn: "default", note: "", savedAt: null, savedBy: null, problems: [] } };
  // Each part that breaks a core rule (possible after Selverity tightens one) is set aside on its own until fixed.
  const problems = journeyProblems(row.gates);
  if (!problems.length) doc.gates = row.gates;
  const mapProblems = problems.length ? ["The stage map is paused until the journey is fixed."] : stageGateProblems(row.stage_gates, stages, row.gates);
  const fProblems = fieldProblems(row.fields);
  return {
    doc, verityGates, stages,
    stageGates: mapProblems.length ? {} : row.stage_gates,
    fields: fProblems.length ? [] : row.fields,
    journey: { kind: "custom", version: row.version, basedOn: row.based_on, note: row.note, savedAt: row.created_at, savedBy: row.name, problems: [...problems, ...(problems.length ? [] : mapProblems), ...fProblems] },
  };
}
