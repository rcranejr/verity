import { describe, expect, it } from "vitest";
import { computeValue, computeVelocity, computeVision, planReadiness, type PlanInput } from "../src/index.js";

const base = (): PlanInput => ({
  annualRevenue: 1_400_000_000, relationshipHistory: "Pilot ran Jan-Feb", priorityText: "Stop losing 40 hours a week", prioritySource: "call",
  currentState: "Manual re-routing in spreadsheets", futureState: "Routes plan themselves across all depots", futureStateSource: "call",
  ttvDays: 60, ttvMilestone: "2 depots live", ttvBuyerConfirmed: true,
  stakeholders: [
    { name: "Dana", confirmedRole: "champion", visionConfirmed: true, contacted: true },
    { name: "Marcus", confirmedRole: "economic_buyer", visionConfirmed: true, contacted: true },
  ],
  valueItems: [{ kind: "annual", amount: 1_200_000, buyerConfirmed: true }, { kind: "ongoing", amount: 200_000, buyerConfirmed: true }],
  capabilities: [{ coverage: "full" }, { coverage: "full" }],
  steps: [{ committed: true }, { committed: true }, { committed: true }],
});

describe("Value", () => {
  it("is 100 with a confirmed value model, confirmed time to value and confirmed ongoing value", () => {
    expect(computeValue(base()).score).toBe(100);
  });
  it("counts unconfirmed value at a quarter weight", () => {
    const p = base(); p.valueItems[0]!.buyerConfirmed = false;
    const v = computeValue(p);
    expect(v.parts.model).toBe(13);
    expect(v.reasons[0]).toContain("isn't confirmed");
  });
  it("marks down a time to value far slower than similar deals", () => {
    const p = base(); p.ttvDays = 120; p.ttvBenchmarkDays = 60;
    expect(computeValue(p).parts.timeToValue).toBe(18);
  });
});

describe("Vision", () => {
  it("is 100 when the future state is in their words, the gap is clear, we meet everything, and the team agrees", () => {
    expect(computeVision(base()).score).toBe(100);
  });
  it("drops when only the champion shares the vision and coverage is partial", () => {
    const p = base(); p.stakeholders[1]!.visionConfirmed = false; p.capabilities = [{ coverage: "full" }, { coverage: "partial" }];
    const v = computeVision(p);
    expect(v.parts).toEqual({ futureState: 30, gap: 20, coverage: 23, alignment: 10 });
    expect(v.reasons).toContain("Vision confirmed by 1 of 2 on the buying team");
  });
  it("a guessed future state counts for little", () => {
    const p = base(); p.futureStateSource = "guess";
    expect(computeVision(p).parts.futureState).toBe(8);
  });
});

describe("Velocity", () => {
  const now = new Date("2027-03-10T00:00:00Z");
  const bench = new Map([["proposal", { medianDays: 9, sample: 12 }]]);
  it("is on pace at or under the won-deal median", () => {
    expect(computeVelocity("proposal", new Date("2027-03-04T00:00:00Z"), bench, now).score).toBe(100);
  });
  it("falls as the deal stalls", () => {
    const v = computeVelocity("proposal", new Date("2027-02-17T00:00:00Z"), bench, now);
    expect(v).toMatchObject({ score: 43, daysInStage: 21, benchmarkDays: 9 });
  });
  it("gives no score in the first half of the won-deal median, so a new deal isn't called on pace", () => {
    const v = computeVelocity("proposal", new Date("2027-03-09T00:00:00Z"), bench, now);
    expect(v).toMatchObject({ score: null, daysInStage: 1, benchmarkDays: 9 });
    expect(v.reason).toBe("1 day in this stage; too early to judge pace (won deals take 9)");
  });
  it("gives no score until there are enough won deals to compare", () => {
    expect(computeVelocity("negotiation", new Date("2027-03-01T00:00:00Z"), bench, now).score).toBeNull();
  });
});

describe("plan readiness", () => {
  it("passes a complete plan", () => {
    expect(planReadiness(base())).toEqual({ gaps: [], pct: 100 });
  });
  it("blocks a champion nobody has spoken to, unrealistic value, and too few committed steps", () => {
    const p = base();
    p.stakeholders.push({ name: "Kevin Wu", confirmedRole: "economic_buyer", visionConfirmed: false, contacted: false });
    p.valueItems[0]!.amount = 45_000_000;
    p.steps = [{ committed: true }];
    const r = planReadiness(p);
    expect(r.gaps).toEqual([
      "Buying team: Kevin Wu marked as champion or economic buyer with no recorded contact.",
      "Value: $45,000,000 a year is over 2% of their revenue. Check it, or attach the buyer's source.",
      "Plan of attack: commit to at least 3 steps (1 so far).",
    ]);
    expect(r.pct).toBe(70);
  });
});
