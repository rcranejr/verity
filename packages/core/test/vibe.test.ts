import { describe, expect, it } from "vitest";
import { BUILT_IN_TEMPLATES, JOURNEY_GATES, changeFromWords, describeChange, layerProblems, mergeChange, sameLayerPart, type CustomerLayer } from "../src/index.js";

const stages = [{ key: "qualification", label: "Qualification" }, { key: "proposal", label: "Proposal" }, { key: "negotiation", label: "Negotiation" }, { key: "closed_won", label: "Closed won" }];
const live: CustomerLayer = { gates: JOURNEY_GATES.map((g) => ({ ...g })), stageGates: { negotiation: "agree_plan" }, fields: [{ key: "budget", label: "Budget", concept: "deal", type: "number" }] };
const ask = (m: string, l = live) => changeFromWords(m, l, stages, BUILT_IN_TEMPLATES);
const does = (m: string) => { const w = ask(m); expect(w.layer, m).not.toBeNull(); expect(layerProblems(w.layer!, stages), m).toEqual([]); return describeChange(live, w.layer!, stages); };

describe("changes read from words alone", () => {
  it("reads the common changes, each following the core rules", () => {
    expect(does("Please rename the Prove gate to Business case.")).toEqual(['Renames the gate "Prove" to "Business case".']);
    expect(does("Add a security review gate after Prove")).toEqual(['Adds the gate "Security review" after "Prove". It clears when the buyer confirmed "What will they judge us on?".']);
    expect(does("add legal review before Close")[0]).toContain('Adds the gate "Legal review" after "Propose"');
    expect(does("Add a contract value field the buyer has to confirm")).toEqual(['Adds a deal field "Contract value" (text), which asks for buyer evidence.']);
    expect(does("Add a renewal date field to accounts")).toEqual(['Adds an account field "Renewal date" (date).']);
    expect(does("add a field called Segment on accounts with options SMB, Mid-market, Enterprise")).toEqual(['Adds an account field "Segment" (pick one: SMB, Mid-market, Enterprise).']);
    expect(does("remove the budget field")).toEqual(['Removes the deal field "Budget".']);
    expect(does("Proposal means Prove is done")).toEqual(['A deal in Proposal should have cleared "Prove".']);
    expect(does("use the transactional template").some((x) => x.startsWith("Adds the gate"))).toBe(true);
  });
  it("moves stages off a removed gate and says so", () => {
    expect(does("remove agree the plan")).toEqual(expect.arrayContaining(['Removes the gate "Agree the plan".', "The journey no longer has a close plan gate."]));
    expect(ask("remove agree the plan").layer!.stageGates.negotiation).not.toBe("agree_plan");
  });
  it("names the core rule that stops a request", () => {
    for (const m of ["Let reps clear a gate without the buyer", "Managers can clear gates themselves", "A CRM stage should clear a gate", "remove Close"]) {
      const w = ask(m);
      expect(w.layer, m).toBeNull();
      expect(w.rule, m).toBeTruthy();
      expect(w.reply).toContain(w.rule!);
    }
  });
  it("says so instead of guessing", () => {
    for (const m of ["Add a wizardry gate", "rename Foo to Bar", "make it pop", "move Prove after Nowhere", "add a field"]) expect(ask(m), m).toMatchObject({ layer: null, summary: null });
    expect(live.gates.map((g) => g.label)).toEqual(JOURNEY_GATES.map((g) => g.label)); // the live layer is never touched
  });
});

describe("bringing a draft up to date", () => {
  const renamed = ask("rename Prove to Business case").layer!, field = ask("add a segment field to accounts").layer!;
  it("keeps both changes when they touch different parts", () => {
    const m = mergeChange(live, field, renamed);
    expect(m.conflicts).toEqual([]);
    expect(m.layer.gates).toEqual(renamed.gates);
    expect(m.layer.fields).toEqual(field.fields);
  });
  it("reports a conflict when both touch the same part, and none when they agree", () => {
    expect(mergeChange(live, ask("rename Prove to Value").layer!, renamed).conflicts).toEqual(["buyer journey"]);
    expect(mergeChange(live, renamed, renamed).conflicts).toEqual([]);
  });
  it("compares layers by content, not key order or the code-only core flag", () => {
    expect(sameLayerPart({ a: 1, b: { c: 2, d: undefined }, core: true }, { b: { c: 2 }, core: false, a: 1 })).toBe(true);
    expect(sameLayerPart([1, 2], [2, 1])).toBe(false);
  });
});
