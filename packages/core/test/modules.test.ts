import { describe, expect, it } from "vitest";
import { isEnabled, moduleByKey, planSignals, scoreModule, type PlanInput } from "../src/index.js";

const plan: PlanInput = {
  annualRevenue: null, relationshipHistory: null, priorityText: null, prioritySource: null,
  currentState: "Manual routing", futureState: "Automatic routing", futureStateSource: "call",
  ttvDays: null, ttvMilestone: null, ttvBuyerConfirmed: false, stakeholders: [], valueItems: [], capabilities: [{ coverage: "full" }, { coverage: "none" }], steps: [],
};

describe("methodology modules", () => {
  it("licensed modules stay off until a license reference is entered; core modules can't be turned off", () => {
    const gap = moduleByKey.get("gap_selling")!;
    expect(isEnabled(gap)).toBe(false);
    expect(isEnabled(gap, { enabled: true, licenseRef: null })).toBe(false);
    expect(isEnabled(gap, { enabled: true, licenseRef: "ASG-2027-001" })).toBe(true);
    expect(isEnabled(moduleByKey.get("bant")!)).toBe(true);
    expect(isEnabled(moduleByKey.get("deal_truth")!, { enabled: false, licenseRef: null })).toBe(true);
  });

  it("Gap Selling scores from the account plan's current and future state as well as deal evidence", () => {
    const q = new Map([["why_change", 1], ["worth", 0.5]]);
    const s = scoreModule(moduleByKey.get("gap_selling")!, q, planSignals(plan))!;
    expect(s.elements.map((e) => [e.element, e.score])).toEqual([
      ["Current state", 100], ["Problems", 100], ["Impact", 50], ["Root cause", 100], ["Future state", 100], ["The gap", 100],
    ]);
    expect(s).toMatchObject({ score: 92, gap: "Impact" });
  });

  it("without a plan, plan-based elements score zero", () => {
    const s = scoreModule(moduleByKey.get("problem_to_outcome")!, new Map([["why_change", 1]]), planSignals(null))!;
    expect(s.elements.find((e) => e.element === "Current state")!.score).toBe(0);
    expect(planSignals(plan)["plan.capabilities"]).toBe(0.5);
  });
});
