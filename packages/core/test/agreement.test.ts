import { describe, expect, it } from "vitest";
import { agreedPoint, buyerIntent, readBackLine, readBacks, READ_BACK_PREFIX, restates, type BuyerAction, type SpokenLine } from "../src/index.js";

const claim = { statement: "Late loads cost you $1.2M a year" };
const talk = (...l: [SpokenLine["side"], string][]): SpokenLine[] => l.map(([side, text], i) => ({ atLabel: `0${i}:00`, speaker: side === "buyer" ? "Dana" : "Jordan", side, text }));

describe("read back on a call", () => {
  it("counts a plain yes to what the rep read back, with the buyer's words", () => {
    const r = readBacks(talk(["seller", readBackLine(claim.statement)], ["buyer", "Yes, that's right."]), [claim]);
    expect(r).toEqual([{ claim, at: "01:00", speaker: "Dana", words: "Yes, that's right.", readBy: "Jordan" }]);
    // Said a different way, with the number spoken out.
    expect(readBacks(talk(["seller", "So late loads are costing you 1.2 million every year?"], ["buyer", "Exactly."]), [claim])).toHaveLength(1);
  });
  it("doesn't count a hedge, a different number, the wrong speaker or a yes to something else", () => {
    const none = (...l: Parameters<typeof talk>) => expect(readBacks(talk(...l), [claim])).toEqual([]);
    none(["seller", readBackLine(claim.statement)], ["buyer", "Yes, but it's closer to two million."]);
    none(["seller", readBackLine(claim.statement)], ["buyer", "I'd have to check."]);
    none(["seller", "Late loads cost you $2.1M a year, right?"], ["buyer", "Yes, that's right."]);
    none(["seller", readBackLine(claim.statement)], ["seller", "Yes, that's right."]);
    none(["seller", readBackLine(claim.statement)], ["seller", "And shall we meet Tuesday?"], ["buyer", "Yes."]);
    none(["buyer", "Late loads cost us $1.2M a year"], ["buyer", "Yes."]);
  });
  it("never matches the opposite", () => {
    expect(restates("The CFO signs the contract", "So the CFO doesn't sign the contract?")).toBe(false);
    expect(restates("The CFO signs the contract", "So the CFO signs the contract?")).toBe(true);
  });
  it("carries the point that was read back, not the yes", () => {
    expect(agreedPoint({ quote: "Yes, that's right.", summary: READ_BACK_PREFIX + claim.statement })).toBe(claim.statement);
    expect(agreedPoint({ quote: "We lose loads", summary: "They lose loads" })).toBe("We lose loads");
  });
});

describe("buyer intent", () => {
  const now = new Date("2027-01-20T12:00:00Z");
  const did = (kind: BuyerAction["kind"], day: string, who = "Dana"): BuyerAction => ({ kind, who, text: kind, at: `2027-01-${day}T12:00:00.000Z` });
  it("tells work from looking from quiet", () => {
    expect(buyerIntent([did("opened", "18"), did("passed_on", "15"), did("answered", "16", "Sam")], now)).toMatchObject({ state: "working", people: 2 });
    expect(buyerIntent([did("opened", "18"), did("read", "19")], now)).toMatchObject({ state: "looking", people: 1 });
    expect(buyerIntent([did("answered", "02")], now)).toMatchObject({ state: "quiet", line: "Nobody on their side has done anything in 18 days." });
    expect(buyerIntent([], now)).toMatchObject({ state: "quiet", last: null });
  });
});
