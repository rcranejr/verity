import { describe, expect, it } from "vitest";
import { crmForecast, evidenceForecast, callAccuracy, checkTeamCall, computeVolume, median, quarterBounds } from "../src/index.js";

describe("Volume", () => {
  it("is 100 with 3x coverage, deal count at the team median, and every deal backed by activity", () => {
    const v = computeVolume({ quota: 500_000, closedWon: 200_000, teamMedianDealCount: 3,
      openDeals: [{ amount: 400_000, recentActivities: 5 }, { amount: 300_000, recentActivities: 2 }, { amount: 200_000, recentActivities: 3 }] });
    expect(v.score).toBe(100);
    expect(v.coverage).toBe(3);
  });

  it("a big pipeline with no activity behind it scores low on activity", () => {
    const v = computeVolume({ quota: 300_000, closedWon: 0, teamMedianDealCount: 2,
      openDeals: [{ amount: 600_000, recentActivities: 0 }, { amount: 300_000, recentActivities: 1 }] });
    expect(v.parts).toEqual({ pipeline: 40, deals: 25, activity: 0 });
    expect(v.unbackedDeals).toBe(2);
    expect(v.reasons.join(" ")).toContain("2 of 2 open deals have fewer than 2 activities");
  });

  it("scales pipeline coverage and deal count, and says when there's no quota", () => {
    const v = computeVolume({ quota: 400_000, closedWon: 100_000, teamMedianDealCount: 4, openDeals: [{ amount: 450_000, recentActivities: 2 }] });
    expect(v.coverage).toBe(1.5);
    expect(v.parts.pipeline).toBe(20);
    expect(v.parts.deals).toBe(6);
    expect(computeVolume({ quota: null, closedWon: 0, teamMedianDealCount: 1, openDeals: [] }).reasons[0]).toContain("No quota");
  });

  it("median handles odd, even and empty lists", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe("Manager team call", () => {
  const call = { worst: 800_000, commit: 1_000_000, best: 1_300_000 };
  it("passes when the call matches the team and the evidence", () => {
    expect(checkTeamCall(call, { a: 600_000, b: 400_000 }, 1_000_000, 980_000, undefined, 50_000).ok).toBe(true);
  });
  it("lets a manager call above the team, but only with a reason", () => {
    const above = { ...call, commit: 1_100_000 };
    const r = checkTeamCall(above, undefined, 1_000_000, 1_100_000, undefined, 50_000);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toContain("$100,000 above your team's own commits");
    expect(checkTeamCall(above, undefined, 1_000_000, 1_100_000, "Copperleaf CFO confirmed budget to me directly", 50_000).ok).toBe(true);
  });
  it("requires the team commit to equal the per-person calls, and the numbers in order", () => {
    const r = checkTeamCall({ worst: 900_000, commit: 800_000, best: 1_000_000 }, { a: 500_000 }, 800_000, 800_000, undefined, 50_000);
    expect(r.problems).toHaveLength(2);
  });
});

describe("Call accuracy", () => {
  it("flags someone who calls high every quarter as optimistic", () => {
    const a = callAccuracy([{ call: 380, actual: 300 }, { call: 420, actual: 350 }, { call: 400, actual: 320 }, { call: 360, actual: 300 }]);
    expect(a.label).toBe("+23% optimistic · 4 quarters");
  });
  it("shows the typical miss when there's no consistent lean, and says when there's no history", () => {
    expect(callAccuracy([{ call: 110, actual: 100 }, { call: 90, actual: 100 }]).label).toBe("±10% · 2 quarters");
    expect(callAccuracy([]).label).toBe("No history yet");
  });
  it("finds quarter bounds for any fiscal year start", () => {
    expect(quarterBounds(2027, 1, 2).start.toISOString().slice(0, 10)).toBe("2026-02-01");
    expect(quarterBounds(2026, 4, 1).end.toISOString().slice(0, 10)).toBe("2027-01-01");
  });
});

describe("Evidence forecast", () => {
  it("always keeps worst <= commit <= best, even when no deal scores 50 or more", () => {
    const d = (amount: number, truthScore: number, closePlanVerified = false) => ({ id: "x", amount, stage: "proposal", isClosed: false, isWon: false, truthScore, closePlanVerified });
    const weak = evidenceForecast([d(100_000, 30), d(50_000, 20)]);
    expect(weak).toEqual({ worst: 0, commit: 40_000, best: 40_000 });
    const mixed = evidenceForecast([d(100_000, 60, true), d(80_000, 70), d(50_000, 20)]);
    expect(mixed).toEqual({ worst: 100_000, commit: 166_000, best: 190_000 });
  });
});

describe("CRM forecast", () => {
  it("keeps worst <= commit <= best when every open deal is in a late stage", () => {
    const stages = [{ key: "negotiation", label: "Negotiation", probability: 0.8, worstCase: true }];
    const d = (id: string, amount: number) => ({ id, amount, stage: "negotiation", isClosed: false, isWon: false, truthScore: 0, closePlanVerified: false });
    expect(crmForecast([d("a", 142_000), d("b", 76_000)], stages)).toEqual({ worst: 218_000, commit: 218_000, best: 218_000 });
  });
});
