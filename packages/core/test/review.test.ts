import { describe, expect, it } from "vitest";
import { reviewList, reviewReasons, type ReviewDealInput } from "../src/index.js";

const base: ReviewDealInput = { id: "d", name: "Acme", amount: 100_000, call: "pipeline", evidence: "pipeline", truth: 50, contradictions: [], staleClaims: 0, oldestClaimDays: null, daysSinceBuyer: 3, verifiedThisWeek: 0 };

describe("weekly evidence review", () => {
  it("flags what changed in the evidence, most important first", () => {
    const r = reviewReasons({ ...base, call: "commit", contradictions: [{ quote: "Legal takes a month", summary: "", speaker: "Dana" }], staleClaims: 2, oldestClaimDays: 20 });
    expect(r.map((x) => x.kind)).toEqual(["contradiction", "commit_gap", "stale_claims"]);
    expect(r[0]!.text).toBe("Dana said otherwise this week: \u201cLegal takes a month\u201d");
    expect(reviewReasons(base)).toEqual([]);                                 // pipeline, recent proof: nothing to review
    expect(reviewReasons({ ...base, call: "best_case", daysSinceBuyer: null })[0]!.text).toBe("No buyer has confirmed anything yet");
    expect(reviewReasons({ ...base, call: "best_case", daysSinceBuyer: 30, verifiedThisWeek: 1 })).toEqual([]);
  });

  it("orders the list by reason and money at stake", () => {
    const list = reviewList([
      { ...base, id: "a", amount: 50_000, call: "commit" },
      { ...base, id: "b", amount: 400_000, call: "best_case", staleClaims: 1, oldestClaimDays: 15 },
      { ...base, id: "c", amount: 10_000 },
    ]);
    expect(list.map((x) => x.deal.id)).toEqual(["b", "a"]);
  });
});
