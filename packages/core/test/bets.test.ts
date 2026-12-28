import { describe, expect, it } from "vitest";
import { accountMove, aheadOf, betLabel, betStage, letGo, outreach, rankBets, type Backed, type MoveInput, type Touch } from "../src/index.js";

const now = new Date("2027-01-20T15:00:00Z");
const back = (days: number) => new Date(now.getTime() - days * 86_400_000);
const b = (quote: string): Backed => ({ text: quote, quote, url: null, title: null });
const sent = (days: number, person = "Ana"): Touch => ({ kind: "sent", outcome: null, person, at: back(days) });
const replied = (days: number, outcome: Touch["outcome"] = "talked", person = "Ana"): Touch => ({ kind: "replied", outcome, person, at: back(days) });

describe("bets", () => {
  it("says go only with a reason to write now and two different sentences", () => {
    expect(betLabel({ whyNow: b("hiring"), reasons: [b("many apps")], against: [] })).toBe("go");
    expect(betLabel({ whyNow: b("hiring"), reasons: [b("Hiring ")], against: [] })).toBe("explore"); // the same sentence twice
    expect(betLabel({ whyNow: null, reasons: [b("x"), b("y")], against: [] })).toBe("explore");
    expect(betLabel({ whyNow: b("hiring"), reasons: [b("many apps")], against: [{ ...b("uses a rival"), blocks: true }] })).toBe("careful");
  });
  it("puts what a buyer has said ahead of any research", () => {
    const bet = (label: "go" | "explore", stage: "hunch" | "heard") => ({ label, stage, reasons: [] });
    expect(rankBets([bet("go", "hunch"), bet("explore", "heard")]).map((x) => x.stage)).toEqual(["heard", "hunch"]);
  });
  it("is confirmed only by the buyer's own words, never by a rep's note", () => {
    expect(betStage({ talked: false, buyerSpoke: false, problemConfirmed: false })).toBe("hunch");
    expect(betStage({ talked: true, buyerSpoke: false, problemConfirmed: false })).toBe("heard");
    expect(betStage({ talked: false, buyerSpoke: true, problemConfirmed: true })).toBe("confirmed");
  });
  it("shows one next thing to prove, in order", () => {
    expect(aheadOf(new Set()).steps.map((s) => s.state)).toEqual(["now", "later", "later", "later", "later"]);
    expect(aheadOf(new Set(["why_change", "decider"])).next?.key).toBe("worth");
    expect(aheadOf(new Set(["why_change", "worth", "decider", "criteria", "process"])).next).toBeNull();
  });
});

describe("outreach", () => {
  it("follows up on day 4, 9 and 16, and starts again after a reply", () => {
    expect(outreach([], now)).toMatchObject({ step: "first", due: true });
    expect(outreach([sent(3)], now)).toMatchObject({ step: "share", due: false });
    expect(outreach([sent(4)], now)).toMatchObject({ step: "share", due: true });
    expect(outreach([sent(9), sent(5)], now)).toMatchObject({ step: "second", due: true });
    expect(outreach([sent(9), sent(5), sent(0)], now)).toMatchObject({ step: "change", due: false });
    expect(outreach([sent(9), replied(2, "referred")], now)).toMatchObject({ step: "first", sent: 0 });
  });
  it("suggests letting go after five tries at two people, but never once someone answered", () => {
    const five = [sent(30), sent(25), sent(20), sent(10, "Ben"), sent(5, "Ben")];
    expect(letGo(five)).toEqual({ tries: 5, people: 2 });
    expect(letGo(five.map((t) => ({ ...t, person: "Ana" })))).toBeNull();
    expect(letGo([...five, replied(1, "no")])).toBeNull();
  });
});

describe("the one move", () => {
  const base: MoveInput = { name: "Acme", motion: "win", researched: false, bets: 0, parkedAt: null, news: null, bet: null, touches: [] };
  const bet = (i: Partial<NonNullable<MoveInput["bet"]>>): MoveInput => {
    const x = { unit: "Grid", stage: "hunch" as const, touches: [], person: "Ana", next: { key: "why_change" as const }, contradicted: false, hasDeal: false, closeDate: null, lastBuyerAt: null, ...i };
    return { ...base, bets: 1, bet: x, touches: x.touches };
  };
  it("walks an account nobody has spoken to from research to a first message", () => {
    expect(accountMove(base, now)).toMatchObject({ step: "learn" });
    expect(accountMove({ ...base, researched: true, bets: 2 }, now)).toMatchObject({ step: "choose" });
    expect(accountMove(bet({}), now)).toMatchObject({ step: "get_in", move: "Write to Ana about Grid" });
    expect(accountMove(bet({ hasDeal: true }), now).why).toMatch(/open deal/); // they may well have heard from us
    expect(accountMove(bet({ touches: [sent(1)] }), now)).toMatchObject({ step: "get_in", due: false });
  });
  it("puts a waiting reply above everything else", () => {
    const reply = accountMove(bet({ stage: "heard", touches: [sent(3), replied(1)] }), now);
    expect(reply).toMatchObject({ step: "prove", move: "Write back to Ana" });
    expect(reply.urgency).toBeGreaterThan(accountMove(bet({ stage: "confirmed", contradicted: true }), now).urgency);
  });
  it("leaves a parked account alone until something happens there", () => {
    expect(accountMove({ ...base, parkedAt: back(5), news: { text: "Old", at: back(9) } }, now)).toMatchObject({ due: false, urgency: 0 });
    expect(accountMove({ ...base, parkedAt: back(5), news: { text: "New CIO", at: back(1) } }, now)).toMatchObject({ due: true, move: "Take another look" });
  });
});
