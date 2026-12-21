import { describe, expect, it } from "vitest";
import {
  COMPANY_ROLES, DEFAULT_PULSE_WEIGHTS, DEFAULT_WEIGHTS, JOURNEY, JOURNEY_GATES, LEADER_ROLES, PULSE_PARTS, ROLE_KEYS,
  boundedTruthWeights, currentGate, journeyGate, journeyWith, needsBuyerProof, pulse, validateExtension, type Extension,
} from "../src/index.js";

const deal = (statuses: Record<string, string>, more: Partial<{ buyerEvidence: boolean; proposalSent: boolean; isWon: boolean }> = {}) =>
  ({ statuses, buyerEvidence: true, proposalSent: false, isWon: false, ...more });

describe("ontology", () => {
  it("roles come from one list", () => {
    expect(ROLE_KEYS).toEqual(["rep", "se", "csm", "manager", "vp", "cro", "cco", "revops", "admin"]);
    expect(LEADER_ROLES).toEqual(["manager", "vp", "cro", "cco", "revops", "admin"]);
    expect(COMPANY_ROLES).toEqual(["vp", "cro", "cco", "revops", "admin"]);
  });

  it("journey gates match the published journey", () => {
    expect(JOURNEY).toEqual(["Target", "Plan & open", "Discover", "Prove", "Agree the plan", "Propose", "Close"]);
    expect(journeyGate(deal({ why_change: "verified", worth: "claimed", criteria: "verified" }))).toBe(5);
  });

  it("pulse weights sum to 1 and match the pulse score", () => {
    expect(PULSE_PARTS.reduce((a, p) => a + p.weight, 0)).toBeCloseTo(1);
    const input = { promises: [], sponsorStatus: "engaged", sponsorName: null, sponsorDaysSinceTouch: null, usageTrend: null, usageSource: null,
      sentiment: null, sentimentQuote: null, sentimentSource: null, openTickets: 0, severeTickets: 0, outside: [] } as Parameters<typeof pulse>[0];
    const heavySponsor = { ...DEFAULT_PULSE_WEIGHTS, sponsor: 0.3, outside: 0 };
    expect(pulse(input, heavySponsor).score).toBeGreaterThan(pulse(input).score);
  });

  it("saved truth weights are held inside the bounds", () => {
    const w = boundedTruthWeights({ verified: 3, claimed: 0.9, contradicted: 0, halfLifeDays: "x", extra: 5 });
    expect(w).toEqual({ ...DEFAULT_WEIGHTS, verified: 1, claimed: 0.5, contradicted: -0.25 });
    expect(boundedTruthWeights(null)).toEqual(DEFAULT_WEIGHTS);
  });

  it("a rep's claim alone never needs buyer proof", () => {
    expect(needsBuyerProof({ kind: "verified_or_claimed", question: "worth" })).toBe(false);
    expect(needsBuyerProof({ kind: "any", of: [{ kind: "verified", question: "worth" }, { kind: "always" }] })).toBe(false);
    expect(needsBuyerProof({ kind: "all", of: [{ kind: "verified", question: "worth" }, { kind: "always" }] })).toBe(true);
  });
});

describe("customer extensions", () => {
  const securityGate: Extension = { kind: "gate", key: "security_review", label: "Security review", after: "prove",
    requires: { kind: "verified", question: "criteria" } };

  it("accepts a custom gate backed by buyer evidence and places it in the journey", () => {
    expect(validateExtension(securityGate)).toEqual([]);
    const gates = journeyWith([securityGate]);
    expect(gates.map((g) => g.key)).toEqual(["target", "plan_open", "discover", "prove", "security_review", "agree_plan", "propose", "close"]);
    expect(currentGate(deal({ why_change: "verified", worth: "verified" }), gates)).toBe(4);
  });

  it("rejects gates a rep could clear alone, or that break the journey", () => {
    expect(validateExtension({ ...securityGate, requires: { kind: "verified_or_claimed", question: "worth" } })[0]).toMatch(/buyer verified/);
    expect(validateExtension({ ...securityGate, after: "close" })).toContain("Nothing can come after Close.");
    expect(validateExtension({ ...securityGate, key: "prove" })).toContain('A gate "prove" already exists.');
    expect(validateExtension(securityGate, [securityGate])).toContain('A gate "security_review" already exists.');
    expect(validateExtension({ ...securityGate, requires: { kind: "verified", question: "nope" as never } })[0]).toMatch(/not a Deal Proof question/);
  });

  it("custom fields only on extensible concepts", () => {
    expect(validateExtension({ kind: "field", concept: "deal", key: "fleet_size", label: "Fleet size", type: "number" })).toEqual([]);
    expect(validateExtension({ kind: "field", concept: "evidence", key: "x_y", label: "X", type: "text" })[0]).toMatch(/core/);
    expect(validateExtension({ kind: "field", concept: "deal", key: "Bad Key", label: "X", type: "choice" })).toHaveLength(2);
  });

  it("weights must stay in bounds, and pulse weights must add up to 1", () => {
    expect(validateExtension({ kind: "truth_weights", values: { claimed: 0.4 } })).toEqual([]);
    expect(validateExtension({ kind: "truth_weights", values: { verified: 0.5 } })).toEqual(["verified must be between 1 and 1."]);
    expect(validateExtension({ kind: "pulse_weights", values: { sponsor: 0.3, outside: 0 } })).toEqual([]);
    expect(validateExtension({ kind: "pulse_weights", values: { sponsor: 0.3 } })[0]).toMatch(/add up to 1/);
    expect(validateExtension({ kind: "pulse_weights", values: { mood: 0.1 } })[0]).toMatch(/not a pulse part/);
  });

  it("vocabulary can rename any concept", () => {
    expect(validateExtension({ kind: "term", concept: "deal", label: "Opportunity" })).toEqual([]);
    expect(validateExtension({ kind: "term", concept: "deal", label: "" })).toHaveLength(1);
  });

  it("every core gate is marked core", () => {
    expect(JOURNEY_GATES.every((g) => g.core)).toBe(true);
  });
});
