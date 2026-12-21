import { describe, expect, it } from "vitest";
import { builtInOntology, diffOntology, nextVersion, ontologyJsonLd, truthWeightImpact, validateOntology } from "../src/index.js";

describe("ontology as data", () => {
  it("the built-in ontology is valid", () => {
    expect(validateOntology(builtInOntology())).toEqual([]);
  });

  it("concepts and gates the code needs can't be removed, and gates keep their order", () => {
    const d = builtInOntology();
    d.concepts = d.concepts.filter((c) => c.key !== "evidence");
    d.gates = [d.gates[0]!, d.gates[2]!, d.gates[1]!, ...d.gates.slice(3)];
    const p = validateOntology(d);
    expect(p).toContain('Concept "evidence" is used by Verity\'s code and can\'t be removed.');
    expect(p).toContain("The core gates must stay in their order.");
  });

  it("a new gate must need buyer proof, and Close stays last", () => {
    const d = builtInOntology();
    d.gates.push({ key: "legal", label: "Legal review", meaning: "", requires: { kind: "verified_or_claimed", question: "process" }, core: false });
    const p = validateOntology(d);
    expect(p).toContain("Close must be the last gate.");
    expect(p).toContain('Gate "Legal review" must need something the buyer verified.');
  });

  it("weights stay inside their ranges and hard limits, and pulse adds up to 100%", () => {
    const d = builtInOntology();
    d.truthWeights.bounds.claimed = [0, 0.9];
    d.pulseParts[0]!.weight = 0.3;
    const p = validateOntology(d);
    expect(p).toContain('Truth weight "claimed" must stay between 0 and 0.75.');
    expect(p.some((x) => x.startsWith("Pulse defaults must add up to 100%"))).toBe(true);
  });

  it("describes changes, bumps the version, and finds customers a tighter range affects", () => {
    const a = builtInOntology(), b = builtInOntology();
    b.concepts.push({ key: "contract", label: "Contract", meaning: "The signed paper.", extensible: true });
    b.relations.push({ from: "deal", to: "contract", label: "ends in" });
    b.gates[3]!.label = "Prove it";
    b.truthWeights.bounds.claimed = [0, 0.2];
    expect(diffOntology(a, b)).toEqual(["Added concept Contract", "Added relationship: deal ends in contract", "Changed gate Prove it", "Changed Deal Truth weights or ranges"]);
    expect(nextVersion("1.0.0", false)).toBe("1.1.0");
    expect(nextVersion("1.4.0", true)).toBe("2.0.0");
    expect(truthWeightImpact(b, { claimed: 0.4 })).toEqual(["claimed 0.4 would become 0.2"]);
  });

  it("key order doesn't count as a change (Postgres jsonb reorders keys)", () => {
    const a = builtInOntology();
    const reordered = JSON.parse(JSON.stringify(a), (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v));
    expect(diffOntology(a, reordered)).toEqual([]);
  });

  it("exports JSON-LD a graph store can load", () => {
    const j = ontologyJsonLd(builtInOntology());
    expect(j["owl:versionInfo"]).toBe("1.0.0");
    expect(j["@graph"].filter((n) => n["@type"] === "owl:Class")).toHaveLength(11);
    expect(j["@graph"].some((n) => n["@type"] === "owl:ObjectProperty" && n.label === "answers")).toBe(true);
  });
});
