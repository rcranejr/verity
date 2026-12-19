import { describe, expect, it } from "vitest";
import { draftProposal, proposalTruth, type ProposalInput } from "../src/proposal.js";

const base: ProposalInput = {
  accountName: "Ridgeline",
  title: null,
  priority: { text: "Stop losing 40 hours a week re-routing trucks by hand.", sourced: true },
  currentState: { text: "Dispatchers re-route trucks by hand.", sourced: true },
  futureState: { text: "Routes plan themselves across all 11 depots; dispatchers handle exceptions", sourced: true },
  stakeholders: [{ name: "Marcus Lee", title: "CFO", role: "economic_buyer" }, { name: "Dana Ortiz", title: "VP Operations", role: "champion" }],
  summaryQuote: null,
  availableQuote: { evidenceId: "e1", quote: "If the numbers hold, I sign it.", speaker: "Marcus Lee", when: "Nov 2" },
  initiatives: [],
  story: [{ words: "I find out about misses on the last day.", who: "Raj", capability: "Weekly forecast by depot" }],
  capabilities: [],
  criteria: { status: "claimed", detail: null },
  valueItems: [{ label: "Fuel", amount: 1_200_000, confirmed: true, kind: "annual" }, { label: "Retention", amount: 150_000, confirmed: false, kind: "ongoing" }],
  lines: [{ product: "Platform", unit: null, qty: 1, listPrice: 184_000, discountPct: 0, recurring: true }],
  phased: null,
  steps: [{ text: "Security review", due: "Dec 23", agreed: true, done: false }, { text: "Order form", due: "Jan 27", agreed: false, done: false }],
  champion: "Dana Ortiz",
};

describe("proposal draft", () => {
  it("scores the buyer's words, our estimates and the missing signer line", () => {
    expect(proposalTruth({ said: 3, ours: 1, missing: 0 })).toBe(81);
    const d = draftProposal(base);
    expect(d.title).toBe("Routes plan themselves across all 11 depots");
    expect(d.preparedFor).toBe("Marcus Lee, CFO, and Dana Ortiz, VP Operations");
    expect(d.claims.missing).toBe(1);
    expect(d.truth).toBeGreaterThan(0);
    expect(d.truth).toBeLessThan(100);
  });

  it("offers fixes ranked by what they add, and each fix really raises the score", () => {
    const d = draftProposal(base);
    expect(d.fixes.map((f) => f.key)).toEqual(expect.arrayContaining(["value", "eb_quote"]));
    for (const f of d.fixes) expect(f.gain).toBeGreaterThan(0);
    expect(d.fixes[0]!.gain).toBeGreaterThanOrEqual(d.fixes[d.fixes.length - 1]!.gain);
    const withQuote = draftProposal({ ...base, summaryQuote: base.availableQuote });
    expect(withQuote.truth - d.truth).toBe(d.fixes.find((f) => f.key === "eb_quote")!.gain);
    expect(withQuote.sections[0]!.segments.some((s) => s.text.includes("I sign it"))).toBe(true);
  });

  it("keeps the phased start out unless the rep chooses it, and never uses internal words", () => {
    const plain = draftProposal(base).sections.find((s) => s.key === "investment")!;
    expect(plain.title).toBe("Your investment");
    expect(plain.phases).toBeUndefined();
    const phased = draftProposal({ ...base, phased: { price: 36_000, days: 60, scope: "Two depots live" } }).sections.find((s) => s.key === "investment")!;
    expect(phased.phases!.map((x) => x.step)).toEqual(["Step 1 · Prove the value", "Step 2 · Realize the value"]);
    expect(JSON.stringify(draftProposal({ ...base, phased: { price: 1, days: 30, scope: null } }))).not.toMatch(/\b(entry|exit|POV|POC)\b/i);
  });

  it("leaves out what it has no material for, rather than inventing it", () => {
    const d = draftProposal({ ...base, valueItems: [], story: [], criteria: null, steps: [], lines: [], currentState: null });
    expect(d.sections.map((s) => s.key)).toEqual(["summary"]);
  });
});
