import { describe, expect, it } from "vitest";
import { buildProposalContent, type ProposalPlanInput } from "../src/index.js";

const plan: ProposalPlanInput = {
  accountName: "Ridgeline", priorityText: "Stop losing 40 hours a week re-routing trucks by hand.", prioritySource: "call",
  currentState: "Manual routing in spreadsheets", currentStateSource: null, futureState: "Routes plan themselves across all depots", futureStateSource: "call",
  ttvDays: 60, ttvMilestone: "2 depots live", ttvBuyerConfirmed: false,
  stakeholders: [{ name: "Marcus Lee", title: "CFO", confirmedRole: "economic_buyer" }, { name: "Priya Shah", title: "IT", confirmedRole: "influencer" }],
  valueItems: [
    { kind: "annual", label: "Fewer empty miles", amount: 1_085_600, calculation: "CFO model", buyerConfirmed: true },
    { kind: "annual", label: "Dispatcher time", amount: 114_400, calculation: "40 x 52 x 55", buyerConfirmed: true },
    { kind: "ongoing", label: "Retention", amount: 150_000, calculation: null, buyerConfirmed: false },
  ],
  capabilities: [{ capability: "Cross-depot routing", coverage: "full" }, { capability: "Driver app", coverage: "none" }],
  steps: [{ text: "Meet the CIO", ownerName: "Dana", dueDate: null, committed: true }],
  price: 184_000,
};

describe("proposal content from the account plan", () => {
  it("fills every section from the plan and labels how well each is sourced", () => {
    const c = buildProposalContent(plan);
    expect(c.preparedFor).toEqual([{ name: "Marcus Lee", title: "CFO" }]);
    expect(c.executiveSummary.content).toBe("Ridgeline wants to stop losing 40 hours a week re-routing trucks by hand. The goal: Routes plan themselves across all depots. Worth $1,200,000 a year.");
    expect(c.costOfInaction).toMatchObject({ status: "sourced", content: { perWeek: 23077, perQuarter: 300000 } });
    expect(c.financialImpact.content).toMatchObject({ annualValue: 1_200_000, price: 184_000, paybackMonths: 1.8, threeYearRoiPct: 552 });
    expect(c.entryAndExit.status).toBe("needs_buyer");
    expect(c.solution.content).toMatchObject({ gaps: ["Driver app"] });
  });

  it("marks sections missing instead of inventing them", () => {
    const c = buildProposalContent({ ...plan, valueItems: [], futureState: null, steps: [] });
    expect(c.financialImpact).toEqual({ status: "missing", content: null });
    expect(c.costOfInaction.status).toBe("missing");
    expect(c.executiveSummary).toMatchObject({ status: "missing", content: null });
    expect(c.mutualActionPlan.status).toBe("missing");
  });
});
