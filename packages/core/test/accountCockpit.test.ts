import { describe, expect, it } from "vitest";
import { accountCockpit, type CockpitInput } from "../src/index.js";

const now = new Date("2026-12-18T15:00:00Z");
const ago = (d: number) => new Date(now.getTime() - d * 86_400_000);
const base: CockpitInput = {
  accountName: "Ridgeline", deal: { id: "d", name: "Ridgeline", amount: 184_000, closeDate: "2027-01-29", repCategory: "commit" },
  evidence: [
    { questionKey: "why_change", status: "verified", occurredAt: ago(20) },
    { questionKey: "worth", status: "verified", occurredAt: ago(6) },
    { questionKey: "decider", status: "verified", occurredAt: ago(6) },
    { questionKey: "process", status: "contradicted", occurredAt: ago(10) },
  ],
  priorityText: "Stop losing 40 hours a week", prioritySource: "call", annualValue: 1_200_000, valueConfirmedShare: 0.9, hasSnapshot: true,
  stakeholders: [
    { name: "Dana", title: "VP Operations", confirmedRole: "champion", contacted: true, voices: 3 },
    { name: "Marcus", title: "CFO", confirmedRole: "economic_buyer", contacted: true, voices: 2 },
    { name: "Kevin", title: "CIO, joined Oct", confirmedRole: null, contacted: false, voices: 0 },
  ],
  committedSteps: 2, totalSteps: 4, mutualSteps: [{ status: "proposed", buyerAgreed: true }],
  capabilities: ["full", "partial"], whiteSpace: [{ businessUnit: "Regional", product: "Routing", status: "open", amount: 120_000 }],
  initiatives: [{ title: "Empty miles", status: "verified" }, { title: "Data platform", status: "ask" }],
};

describe("account cockpit", () => {
  it("counts only what the buyer said or did toward account truth", () => {
    const c = accountCockpit(base, now);
    const status = Object.fromEntries(c.thesis.map((t) => [t.id, t.status]));
    expect(status).toEqual({ date: "at_risk", goal: "verified", cost: "verified", champ: "claimed", signs: "verified", expand: "inferred" });
    expect(c.truth).toBe(60); // goal 2 + cost 2 + signs 2 of 10
    expect(c.finish[0]!.done).toBe(false); // not forecastable until the buyer verifies the close plan
  });

  it("puts the at-risk close plan first and keeps room for the executive nobody has met", () => {
    const c = accountCockpit(base, now);
    expect(c.gaps[0]!.title).toBe("The buyer's close plan");
    expect(c.gaps.at(-1)!.title).toBe("Kevin, CIO: never met");
    expect(c.gaps).toHaveLength(4);
  });

  it("shows truth as it was each week, from the evidence known then", () => {
    const c = accountCockpit(base, now);
    expect(c.trend).toHaveLength(8);
    expect(c.trend[0]!.truth).toBe(0);
    expect(c.trend.at(-1)!.truth).toBe(60);
  });

  it("is forecastable once the buyer verifies the close plan", () => {
    const c = accountCockpit({ ...base, evidence: [...base.evidence, { questionKey: "process", status: "verified", occurredAt: ago(1) }] }, now);
    expect(c.finish[0]!.done).toBe(true);
    expect(c.truth).toBe(80);
  });
});
