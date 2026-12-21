import { describe, expect, it } from "vitest";
import { builtInOntology, diffOntology, gateWithRole, journeyMoves, journeyProblems, nextVersion, ontologyJsonLd, truthWeightImpact, validateOntology, withRoles } from "../src/index.js";

describe("ontology as data", () => {
  it("the built-in ontology is valid", () => {
    expect(validateOntology(builtInOntology())).toEqual([]);
  });

  it("concepts the code needs can't be removed; the default journey follows the core rules", () => {
    const d = builtInOntology();
    d.concepts = d.concepts.filter((c) => c.key !== "evidence");
    d.gates = [d.gates[1]!, d.gates[0]!, ...d.gates.slice(2)];
    const p = validateOntology(d);
    expect(p).toContain('Concept "evidence" is used by Selverity\'s code and can\'t be removed.');
    expect(p).toContain("Default journey: The start gate must come first.");
  });

  it("a gate must need buyer proof, the won gate stays last, and templates follow the same rules", () => {
    const d = builtInOntology();
    d.gates.push({ key: "legal", label: "Legal review", meaning: "", requires: { kind: "verified_or_claimed", question: "process" }, core: false });
    d.templates![0]!.gates[1]!.requires = { kind: "fact", fact: "proposalSent" };
    const p = validateOntology(d);
    expect(p).toContain("Default journey: The won gate must come last.");
    expect(p).toContain('Default journey: Gate "Legal review": it must need something the buyer verified. A rep\'s claim alone can\'t clear it.');
    expect(p).toContain('Template "Transactional": Gate "Qualify": it must need something the buyer verified. A rep\'s claim alone can\'t clear it.');
  });

  it("journeys saved before roles existed get them: first starts, last is won, Agree the plan is the close plan", () => {
    const old = builtInOntology().gates.map(({ role: _r, ...g }) => g);
    const g = withRoles(old);
    expect(g.map((x) => x.role)).toEqual(["start", undefined, undefined, undefined, "close_plan", undefined, "won"]);
    expect(journeyProblems(g)).toEqual([]);
  });

  it("a customer can rename, redefine, remove and reorder gates within the core rules, and sees which deals move", () => {
    const before = builtInOntology().gates;
    const after = structuredClone(before).filter((x) => x.key !== "prove");
    after[1]!.label = "First meeting";
    after[2]!.requires = { kind: "all", of: [{ kind: "verified", question: "why_change" }, { kind: "verified", question: "worth" }] };
    expect(journeyProblems(after)).toEqual([]);
    expect(gateWithRole(after, "close_plan")).toBe(4);
    const state = (statuses: Record<string, string>) => ({ statuses, buyerEvidence: true, proposalSent: false, isWon: false });
    const r = journeyMoves(before, after, [
      { id: "a", name: "Acme", amount: 100, state: state({}) },
      { id: "b", name: "Bolt", amount: 200, state: state({ why_change: "verified", worth: "claimed" }) },
      { id: "c", name: "Core", amount: 300, state: state({ why_change: "verified", worth: "verified", criteria: "verified" }) },
    ]);
    expect(r.moves).toEqual([
      { id: "c", name: "Core", amount: 300, from: "Agree the plan", to: "Agree the plan", direction: "renamed" },
      { id: "b", name: "Bolt", amount: 200, from: "Prove", to: "Discover", direction: "back" },
    ].filter((m) => m.from !== m.to));
    expect(r.back).toBe(1);
    expect(r.unchanged).toBe(2);
  });

  it("names every broken core rule", () => {
    const g = builtInOntology().gates;
    expect(journeyProblems([g[0]!, g[6]!])).toEqual(["A journey needs 3 to 12 gates (this one has 2)."]);
    const bad = structuredClone(g);
    bad[2]!.requires = { kind: "any", of: [{ kind: "verified", question: "why_change" }, { kind: "fact", fact: "isWon" }] };
    bad[3]!.role = "close_plan";
    bad[6]!.requires = { kind: "verified", question: "decider" };
    expect(journeyProblems(bad)).toEqual([
      "There can be only one close plan gate.",
      'Gate "Discover": only the won gate can depend on the deal being won.',
      'Gate "Discover": it must need something the buyer verified. A rep\'s claim alone can\'t clear it.',
      'Gate "Close": the won gate clears only when the deal is won.',
    ]);
  });

  it("weights stay inside their ranges and hard limits, and pulse adds up to 100%", () => {
    const d = builtInOntology();
    d.truthWeights.bounds.claimed = [0, 0.9];
    d.pulseParts[0]!.weight = 0.3;
    const p = validateOntology(d);
    expect(p).toContain('Proof weight "claimed" must stay between 0 and 0.75.');
    expect(p.some((x) => x.startsWith("Pulse defaults must add up to 100%"))).toBe(true);
  });

  it("describes changes, bumps the version, and finds customers a tighter range affects", () => {
    const a = builtInOntology(), b = builtInOntology();
    b.concepts.push({ key: "contract", label: "Contract", meaning: "The signed paper.", extensible: true });
    b.relations.push({ from: "deal", to: "contract", label: "ends in" });
    b.gates[3]!.label = "Prove it";
    b.truthWeights.bounds.claimed = [0, 0.2];
    expect(diffOntology(a, b)).toEqual(["Added concept Contract", "Added relationship: deal ends in contract", "Changed gate Prove it", "Changed Deal Proof weights or ranges"]);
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
