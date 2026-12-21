import { builtInOntology, type OntologyDoc } from "@verity/core";
import type { Db } from "@verity/db";

/** The ontology the signed-in customer runs on: the version Verity published (or pinned them to), else the built-in one. */
export async function loadOntology(db: Db): Promise<OntologyDoc> {
  const doc = (await db.query<{ doc: OntologyDoc | null }>("SELECT tenant_ontology() AS doc")).rows[0]?.doc;
  return doc ?? builtInOntology();
}
