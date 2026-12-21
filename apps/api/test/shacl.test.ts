import { describe, expect, it } from "vitest";
import { Parser } from "n3";
import { builtInOntology, currentGate, dealTurtle, journeyProblems, meets, ontologyTurtle, QUESTION_KEYS, type DealRdf, type GateDef, type OntologyDoc, type Requirement } from "@verity/core";
import { checkGates, checkJourney } from "../src/shacl.js";

const STATUSES = ["verified", "claimed", "at_risk", "missing"];
/** A small seeded random generator, so failures reproduce. */
function rng(seed: number) { return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31); }

function randomDeal(r: () => number, i: number): DealRdf {
  const answers = QUESTION_KEYS.map((q) => ({ question: q, status: STATUSES[Math.floor(r() * STATUSES.length)]! }));
  return { id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`, name: `Deal ${i}`,
    facts: { buyerEvidence: r() < 0.6, proposalSent: r() < 0.4, isWon: r() < 0.1 }, answers, evidence: [] };
}
const state = (d: DealRdf) => ({ statuses: Object.fromEntries(d.answers.map((a) => [a.question, a.status])), ...d.facts });

/** The built-in gates plus one with nested any/all, to cover sh:or and sh:and. */
function withNestedGate(): OntologyDoc {
  const doc = builtInOntology();
  const nested: GateDef = { key: "security_review", label: "Security review", meaning: "Their security team signed off.", core: false,
    requires: { kind: "all", of: [{ kind: "verified", question: "criteria" },
      { kind: "any", of: [{ kind: "verified", question: "champion" }, { kind: "all", of: [{ kind: "verified", question: "decider" }, { kind: "fact", fact: "buyerEvidence" }] }] }] } };
  doc.gates.splice(4, 0, nested);
  return doc;
}

describe("SHACL gates", () => {
  it("the ontology and a deal with awkward text both parse as Turtle", () => {
    expect(new Parser().parse(ontologyTurtle(withNestedGate())).length).toBeGreaterThan(100);
    const d = randomDeal(rng(1), 1);
    d.evidence = [{ id: "e1", question: "worth", status: "verified", sourceType: "call", sourceRef: "call 12 @ 0:03", sourceUrl: "https://x.test/a b",
      speaker: 'Marcus "M" Lee', quote: "We lose $40K\na week \\ easily", summary: "Cost of delay", occurredAt: new Date("2026-12-01T10:00:00Z"), createdBy: "ai", aiCallId: "c1" }];
    const quads = new Parser().parse(dealTurtle(d));
    expect(quads.some((q) => q.predicate.value.endsWith("#quote") && q.object.value === "We lose $40K\na week \\ easily")).toBe(true);
    expect(quads.some((q) => q.predicate.value === "http://www.w3.org/ns/prov#wasGeneratedBy")).toBe(true);
    expect(quads.some((q) => q.predicate.value.endsWith("#sourceUrl"))).toBe(true); // not a safe IRI, so kept as text
  });

  it("agrees with the code's gate logic on every gate, for 300 random deals", async () => {
    for (const doc of [builtInOntology(), withNestedGate()]) {
      const r = rng(42);
      for (let i = 0; i < 150; i++) {
        const d = randomDeal(r, i);
        const res = await checkGates(doc, d);
        expect(res.gates.map((g) => g.cleared)).toEqual(doc.gates.map((g) => meets(g.requires, state(d))));
        expect(res.current).toBe(currentGate(state(d), doc.gates));
      }
    }
  });

  it("names exactly what is missing", async () => {
    const d = randomDeal(rng(7), 1);
    d.facts = { buyerEvidence: true, proposalSent: false, isWon: false };
    d.answers = QUESTION_KEYS.map((q) => ({ question: q, status: q === "worth" ? "claimed" : "missing" }));
    const res = await checkGates(builtInOntology(), d);
    expect(res.current).toBe(3);
    expect(res.gates[2]).toMatchObject({ key: "discover", cleared: false, missing: ['Needs buyer-confirmed evidence for "Why change?".'] });
    expect(res.gates[5]!.missing).toEqual(["Needs a proposal sent to the buyer.", 'Needs buyer-confirmed evidence for "What is it worth?".']);
  });
});

describe("core rules as SHACL (rules that check other rules)", () => {
  const Q = QUESTION_KEYS;
  function randomReq(r: () => number, depth: number): Requirement {
    const x = r();
    if (depth > 1 && x < 0.35) return { kind: r() < 0.5 ? "all" : "any", of: Array.from({ length: 1 + Math.floor(r() * 3) }, () => randomReq(r, depth - 1)) };
    if (x < 0.55) return { kind: "verified", question: Q[Math.floor(r() * Q.length)]! };
    if (x < 0.75) return { kind: "verified_or_claimed", question: Q[Math.floor(r() * Q.length)]! };
    const facts = ["buyerEvidence", "proposalSent", "isWon"] as const;
    if (x < 0.95) return { kind: "fact", fact: facts[Math.floor(r() * 3)]! };
    return { kind: "always" };
  }
  function randomJourney(r: () => number): GateDef[] {
    const n = 2 + Math.floor(r() * 7);
    const gates: GateDef[] = Array.from({ length: n }, (_, i) => ({ key: `g${i}`, label: `Gate ${i}`, meaning: "", core: false, requires: randomReq(r, 1 + Math.floor(r() * 4)) }));
    if (r() < 0.85) { gates[0]!.role = "start"; gates[0]!.requires = r() < 0.9 ? { kind: "always" } : gates[0]!.requires; }
    if (r() < 0.85) { const w = r() < 0.9 ? n - 1 : Math.floor(r() * n); gates[w]!.role = "won"; if (r() < 0.9) gates[w]!.requires = { kind: "fact", fact: "isWon" }; }
    if (r() < 0.3) gates[Math.floor(r() * n)]!.role = "close_plan";
    if (r() < 0.05) gates[1]!.label = "";
    return gates;
  }

  it("the built-in journey and every template pass", async () => {
    const doc = builtInOntology();
    expect(await checkJourney(doc.gates)).toEqual([]);
    for (const t of doc.templates!) expect(await checkJourney(t.gates)).toEqual([]);
  });

  it("SHACL and the code agree on whether 400 random journeys follow the core rules", async () => {
    const r = rng(9);
    let valid = 0;
    for (let i = 0; i < 400; i++) {
      const j = randomJourney(r);
      const code = journeyProblems(j).length === 0;
      const shacl = (await checkJourney(j)).length === 0;
      if (code !== shacl) throw new Error(`Disagree (code ${code}, SHACL ${shacl}) on ${JSON.stringify(j)}: ${journeyProblems(j)} | ${await checkJourney(j)}`);
      if (code) valid++;
    }
    expect(valid).toBeGreaterThan(20); // the sample covers both outcomes
  });

  it("names the broken rule", async () => {
    const j = structuredClone(builtInOntology().gates);
    j[3]!.requires = { kind: "verified_or_claimed", question: "criteria" };
    expect(await checkJourney(j)).toEqual(["Every gate between start and won needs something the buyer verified."]);
    const k = structuredClone(builtInOntology().gates);
    k.push(k.splice(0, 1)[0]!);
    expect(await checkJourney(k)).toEqual(expect.arrayContaining(["The start gate comes first.", "The won gate comes last."]));
  });
});
