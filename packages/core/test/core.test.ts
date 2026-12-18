import { describe, expect, it } from "vitest";
import {
  computeTruthScore, crmForecast, evidenceForecast, checkSubmission, fiscalQuarterOf, openCheckpoint,
  QUESTION_KEYS, type EvidenceItem, type StageConfig,
} from "../src/index.js";

const now = new Date("2027-03-10T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const verifiedAll = (): EvidenceItem[] => QUESTION_KEYS.map((k) => ({ questionKey: k, status: "verified", occurredAt: now }));

describe("truth score", () => {
  it("is 100 when every question is freshly verified", () => {
    const r = computeTruthScore(verifiedAll(), undefined, now);
    expect(r.score).toBe(100);
    expect(Object.values(r.byMethodology).every((v) => v === 100)).toBe(true);
  });

  it("is 0 with no evidence, and every question is missing", () => {
    const r = computeTruthScore([], undefined, now);
    expect(r.score).toBe(0);
    expect(r.questions.every((q) => q.status === "missing")).toBe(true);
  });

  it("counts rep claims at a quarter of buyer-verified evidence", () => {
    const claimed = QUESTION_KEYS.map((k) => ({ questionKey: k, status: "claimed" as const, occurredAt: now }));
    expect(computeTruthScore(claimed, undefined, now).score).toBe(25);
  });

  it("lets a newer contradiction pull a question down and mark it at risk", () => {
    const ev: EvidenceItem[] = [
      { questionKey: "champion", status: "verified", occurredAt: daysAgo(20) },
      { questionKey: "champion", status: "contradicted", occurredAt: daysAgo(2) },
    ];
    const q = computeTruthScore(ev, undefined, now).questions.find((x) => x.key === "champion")!;
    expect(q.status).toBe("at_risk");
    expect(q.value).toBeLessThan(0.5);
  });

  it("a rep's later claim can't clear a buyer's contradiction; only a buyer can", () => {
    const ev: EvidenceItem[] = [
      { questionKey: "process", status: "contradicted", occurredAt: daysAgo(10) },
      { questionKey: "process", status: "claimed", occurredAt: daysAgo(4) },
    ];
    expect(computeTruthScore(ev, undefined, now).questions.find((x) => x.key === "process")!.status).toBe("at_risk");
    ev.push({ questionKey: "process", status: "verified", occurredAt: daysAgo(1) });
    expect(computeTruthScore(ev, undefined, now).questions.find((x) => x.key === "process")!.status).toBe("verified");
  });

  it("gives old evidence less weight, but never below the floor", () => {
    const fresh = computeTruthScore([{ questionKey: "worth", status: "verified", occurredAt: now }], undefined, now);
    const old = computeTruthScore([{ questionKey: "worth", status: "verified", occurredAt: daysAgo(400) }], undefined, now);
    expect(old.questions.find((q) => q.key === "worth")!.value).toBe(0.5);
    expect(fresh.score).toBeGreaterThan(old.score);
  });

  it("scores each methodology from the same evidence", () => {
    const ev: EvidenceItem[] = [
      { questionKey: "worth", status: "verified", occurredAt: now },
      { questionKey: "decider", status: "verified", occurredAt: now },
      { questionKey: "why_change", status: "verified", occurredAt: now },
    ];
    const r = computeTruthScore(ev, undefined, now);
    expect(r.byMethodology.BANT).toBe(75); // Budget, Authority, Need verified; Timing missing
    expect(r.byMethodology.MEDDPICC).toBeLessThan(r.byMethodology.BANT!);
  });
});

const stages: StageConfig[] = [
  { key: "proposal", label: "Proposal", probability: 0.5, worstCase: false },
  { key: "negotiation", label: "Negotiation", probability: 0.8, worstCase: true },
];
const deals = [
  { id: "won", amount: 310_000, stage: "closed", isClosed: true, isWon: true, truthScore: 100, closePlanVerified: true },
  { id: "lost", amount: 90_000, stage: "closed", isClosed: true, isWon: false, truthScore: 0, closePlanVerified: false },
  { id: "a", amount: 184_000, stage: "proposal", isClosed: false, isWon: false, truthScore: 71, closePlanVerified: false },
  { id: "b", amount: 46_000, stage: "negotiation", isClosed: false, isWon: false, truthScore: 88, closePlanVerified: true },
  { id: "c", amount: 48_000, stage: "proposal", isClosed: false, isWon: false, truthScore: 22, closePlanVerified: false },
];

describe("forecast", () => {
  it("builds CRM worst, commit and best from stages", () => {
    expect(crmForecast(deals, stages)).toEqual({ worst: 356_000, commit: 310_000 + 92_000 + 46_000 + 24_000, best: 588_000 }); // late-stage deals count in full
  });
  it("builds evidence worst, commit and best from the truth score", () => {
    expect(evidenceForecast(deals)).toEqual({
      worst: 356_000, commit: 310_000 + 130_640 + 46_000 + 10_560, best: 540_000 + 10_560, // verified close plan counts in full; weak deals count at their weighted value
    });
  });
  it("blocks out-of-order numbers and unexplained gaps", () => {
    const ev = { worst: 380, commit: 470, best: 590 };
    expect(checkSubmission({ worst: 500, commit: 400, best: 600 }, ev, "", 50).ok).toBe(false);
    expect(checkSubmission({ worst: 420, commit: 540, best: 680 }, ev, "", 50).ok).toBe(false);
    expect(checkSubmission({ worst: 420, commit: 540, best: 680 }, ev, "CFO committed", 50).ok).toBe(true);
  });
});

describe("fiscal calendar", () => {
  it("handles calendar-year companies", () => {
    expect(fiscalQuarterOf(new Date("2027-02-20Z"), 1)).toMatchObject({ fiscalYear: 2027, quarter: 1 });
  });
  it("handles February fiscal years (FY named by the year it ends)", () => {
    expect(fiscalQuarterOf(new Date("2027-01-15Z"), 2)).toMatchObject({ fiscalYear: 2027, quarter: 4 });
    expect(fiscalQuarterOf(new Date("2027-02-01Z"), 2)).toMatchObject({ fiscalYear: 2028, quarter: 1 });
  });
  it("opens the week 1, 4 and 8 checkpoints at the right time", () => {
    expect(openCheckpoint(new Date("2027-01-05Z"), 1, [1, 4, 8]).checkpoint).toBe(1);
    expect(openCheckpoint(new Date("2027-01-26Z"), 1, [1, 4, 8]).checkpoint).toBe(4);
    expect(openCheckpoint(new Date("2027-02-25Z"), 1, [1, 4, 8]).checkpoint).toBe(8);
  });
});
