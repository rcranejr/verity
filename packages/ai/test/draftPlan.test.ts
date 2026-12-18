import { describe, expect, it } from "vitest";
import { draftAccountPlanV1, extractJson } from "../src/index.js";

describe("account plan draft format", () => {
  it("accepts harmless variations in Claude's reply", () => {
    const messy = {
      snapshot: [{ label: "Revenue", value: "about $40M", source: "web", sourceN: "2" }],
      annualRevenue: "$40,000,000",
      stakeholders: [{ name: "Dana Ortiz", suggestedRole: "decision maker", source: "linkedin" }],
      priority: "Cut empty miles",
      currentState: null,
      capabilities: ["Route optimization"],
      valueItems: [{ kind: "annual", label: "Fuel", amount: "120000", evidenceId: null }],
      steps: ["Meet the CFO"],
    };
    const r = draftAccountPlanV1.output.safeParse(messy);
    expect(r.success).toBe(true);
    const d = r.data!;
    expect(d.snapshot[0]).toMatchObject({ source: "research_notes", sourceN: 2 });
    expect(d.annualRevenue).toBe(40_000_000);
    expect(d.stakeholders[0]).toMatchObject({ title: null, suggestedRole: "unknown", source: "research_notes" });
    expect(d.priority).toEqual({ text: "Cut empty miles", evidenceId: null });
    expect(d.futureState).toBeNull();
    expect(d.valueItems[0]).toMatchObject({ amount: 120000, calculation: "" });
    expect(d.steps[0]).toEqual({ text: "Meet the CFO", ownerName: null });
  });

  it("still rejects what matters, like a negative value or a missing name", () => {
    expect(draftAccountPlanV1.output.safeParse({ valueItems: [{ kind: "annual", label: "x", amount: -5 }] }).success).toBe(false);
    expect(draftAccountPlanV1.output.safeParse({ stakeholders: [{ title: "CFO" }] }).success).toBe(false);
  });

  it("finds the JSON even with a sentence around it", () => {
    expect(extractJson('Here is the plan:\n{"steps": []}\nLet me know.')).toEqual({ steps: [] });
  });
});
