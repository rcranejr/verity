import { describe, expect, it } from "vitest";
import { confirmedRevenue, type ConfirmedDeal } from "../src/index.js";

const all = { why_change: "verified", worth: "verified", decider: "verified" } as const;
const deal = (name: string, amount: number, now: ConfirmedDeal["now"], before = now): ConfirmedDeal => ({ id: name, name, owner: "Jordan", amount, now, before });

describe("confirmed revenue", () => {
  it("counts a deal only when the buyer confirmed all three, and shows the change since Monday", () => {
    const r = confirmedRevenue([
      deal("A", 100, all, { ...all, worth: "claimed" }),        // confirmed this week
      deal("B", 50, all),
      deal("C", 30, { ...all, decider: "at_risk" }, all),       // the buyer took it back
      deal("D", 900, { why_change: "verified", worth: "claimed" }),   // a rep's note doesn't count
      deal("E", 10, {}),
    ]);
    expect(r).toMatchObject({ confirmed: 150, confirmedDeals: 2, open: 1090, openDeals: 5, pct: 14, change: 70 });
    expect(r.moved).toEqual([{ id: "A", name: "A", amount: 100, up: true }, { id: "C", name: "C", amount: 30, up: false }]);
    expect(r.next.map((n) => [n.name, n.needs])).toEqual([["C", "who signs"], ["D", "what it's worth and who signs"], ["E", "what the problem is, what it's worth and who signs"]]);
  });
  it("is zero with no deals", () => { expect(confirmedRevenue([])).toMatchObject({ confirmed: 0, pct: 0, change: 0, next: [] }); });
});
