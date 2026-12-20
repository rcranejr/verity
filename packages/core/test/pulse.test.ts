import { describe, expect, it } from "vitest";
import { journeyGate, pulse, renewalGates } from "../src/index.js";

const base = { promises: [{ status: "proven" }], sponsorStatus: "engaged", sponsorDaysSinceTouch: 10, usageTrend: 10, usageSource: null, sentiment: "positive", sentimentQuote: null, sentimentSource: null,
  openTickets: 0, severeTickets: 0, outside: [], sponsorName: "Ana" } as unknown as Parameters<typeof pulse>[0];

describe("customer pulse", () => {
  it("a healthy customer thrives and losing the sponsor drops the pulse", () => {
    const good = pulse(base);
    expect(good.band).toBe("thriving");
    const gone = pulse({ ...base, sponsorStatus: "left", usageTrend: -30, sentiment: "negative" } as typeof base);
    expect(gone.score).toBeLessThan(good.score - 30);
    expect(gone.parts).toHaveLength(6);
  });
  it("renewal gates read from evidence, not the stage alone", () => {
    const g = renewalGates({ ...base, promises: [{ status: "at_risk" }] } as typeof base, "sent");
    expect(g.find((x) => x.key === "value")!.state).toBe("no");
  });
  it("journey gates follow the buyer, not the CRM stage", () => {
    expect(journeyGate({ statuses: {}, buyerEvidence: false, proposalSent: false, isWon: false })).toBe(2);
    expect(journeyGate({ statuses: { why_change: "verified", worth: "claimed" }, buyerEvidence: true, proposalSent: false, isWon: false })).toBe(4);
    expect(journeyGate({ statuses: { why_change: "verified", worth: "verified", criteria: "verified", process: "verified", decider: "verified" }, buyerEvidence: true, proposalSent: true, isWon: true })).toBe(8);
  });
});
