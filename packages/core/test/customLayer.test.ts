import { describe, expect, it } from "vitest";
import { JOURNEY_GATES, fieldChangeProblems, fieldChanges, fieldProblems, fieldValue, layerProblems, stageGateProblems, stageGaps, suggestStageGates, withRoles, type CustomFieldDef } from "../src/index.js";

const gates = withRoles(JOURNEY_GATES);
const stages = [
  { key: "discovery", label: "Discovery" }, { key: "qualification", label: "Qualification" }, { key: "proposal", label: "Proposal" },
  { key: "negotiation", label: "Negotiation" }, { key: "closed_won", label: "Closed won" },
];
const budget: CustomFieldDef = { key: "budget", label: "Budget", concept: "deal", type: "number", needsProof: true };

describe("custom fields", () => {
  it("accept sound fields and explain the rest", () => {
    expect(fieldProblems([budget, { key: "segment", label: "Segment", concept: "account", type: "choice", options: ["SMB", "Mid"] }])).toEqual([]);
    expect(fieldProblems([{ ...budget, key: "stage" }])).toEqual(['Field "Budget": "stage" is already a built-in deal field.']);
    expect(fieldProblems([budget, budget])).toEqual(['Two deal fields share the key "budget".']);
    expect(fieldProblems([{ key: "tier", label: "Tier", concept: "account", type: "choice", needsProof: true }])).toEqual([
      'Field "Tier": a pick-one field needs at least one option.',
      'Field "Tier": only deal fields can ask for buyer evidence, because evidence comes from deals.',
    ]);
  });
  it("check values against their type", () => {
    expect(fieldValue(budget, "12")).toEqual({ ok: true, value: 12 });
    expect(fieldValue(budget, "")).toEqual({ ok: true, value: null });
    expect(fieldValue({ ...budget, type: "date" }, "2027-13-40").ok).toBe(false);
    expect(fieldValue({ ...budget, type: "choice", options: ["A"] }, "B").ok).toBe(false);
  });
  it("won't retype a field that has values", () => {
    const c = fieldChanges([budget], [{ ...budget, type: "text" }], { "deal.budget": 3 });
    expect(fieldChangeProblems(c)).toHaveLength(1);
    expect(fieldChangeProblems(fieldChanges([budget], [{ ...budget, type: "text" }], {}))).toEqual([]);
    expect(fieldChanges([budget], [], { "deal.budget": 3 }).removed).toEqual([{ label: "Budget", concept: "deal", values: 3 }]);
  });
});

describe("the stage map", () => {
  it("keeps later stages on the same or a later gate, and the won gate for closed won", () => {
    expect(stageGateProblems({ proposal: "prove", negotiation: "agree_plan", closed_won: "close" }, stages, gates)).toEqual([]);
    expect(stageGateProblems({ proposal: "agree_plan", negotiation: "prove" }, stages, gates)[0]).toMatch(/expects an earlier gate/);
    expect(stageGateProblems({ negotiation: "close" }, stages, gates)).toEqual(['Stage "Negotiation": only the closed won stage can expect the won gate.']);
    expect(stageGateProblems({ discovery: "target" }, stages, gates)[0]).toMatch(/checks nothing/);
    expect(stageGateProblems({ nope: "prove", proposal: "nope" }, stages, gates)).toHaveLength(2);
  });
  it("suggests a map that passes its own rules", () => {
    const map = suggestStageGates(stages, gates);
    expect(map.closed_won).toBe("close");
    expect(stageGateProblems(map, stages, gates)).toEqual([]);
    expect(layerProblems({ gates, stageGates: map, fields: [budget] }, stages)).toEqual([]);
  });
  it("flags deals whose stage is ahead of their evidence, never clearing a gate", () => {
    const state = { statuses: { why_change: "verified", worth: "claimed" }, buyerEvidence: true, proposalSent: false, isWon: false };
    const deals = [
      { id: "a", name: "Ahead", amount: 100, stage: "negotiation", state },
      { id: "b", name: "Fine", amount: 50, stage: "qualification", state },
    ];
    const gaps = stageGaps(deals, { qualification: "discover", negotiation: "agree_plan" }, stages, gates);
    expect(gaps).toEqual([{ id: "a", name: "Ahead", amount: 100, stage: "Negotiation", expects: "Agree the plan", at: "Prove" }]);
  });
});
