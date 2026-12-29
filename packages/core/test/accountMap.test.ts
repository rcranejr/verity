import { describe, expect, it } from "vitest";
import { buyerPath, dealRoad, mapHeadline, mustBeTrue, planGoal, planQuarters, playAmount, playDate, quarterFor, type Square } from "../src/index.js";

const sq = (unit: string, status: Square["status"], amount = 0): Square => ({ unit, product: "P", status, amount });
describe("the account map", () => {
  it("says where the open money is", () => {
    expect(mapHeadline("Acme", [])).toBe("Nobody has mapped Acme yet");
    expect(mapHeadline("Acme", [sq("Ops", "open", 160_000), sq("IT", "open", 40_000), sq("IT", "owned", 900_000)])).toBe("$160K of what’s still open is with Ops");
    expect(mapHeadline("Acme", ["A", "B", "C"].map((u) => sq(u, "open", 100_000)))).toBe("$300K is still open, across 3 teams");
    expect(mapHeadline("Acme", [sq("Ops", "open")])).toBe("1 place to grow, no sizes yet");
    expect(mapHeadline("Acme", [sq("Ops", "owned", 5)])).toBe("Nothing is left open at Acme");
  });
});

describe("the plan", () => {
  const now = new Date("2026-12-29T15:00:00Z");
  it("sizes a play from the most certain source", () => {
    expect(playAmount({ own: 5, deal: 9, square: 7, typical: 8 })).toEqual({ amount: 9, from: "deal" });
    expect(playAmount({ own: 0, deal: null, square: 7, typical: 8 })).toEqual({ amount: 0, from: "you" });
    expect(playAmount({ own: null, deal: null, square: 0, typical: 8 })).toEqual({ amount: 8, from: "typical" });
    expect(playAmount({ own: null, deal: null, square: 0, typical: null })).toEqual({ amount: null, from: null });
  });
  it("pencils in a date only when nobody gave one, and never too soon", () => {
    expect(playDate({ close: "2027-02-01", target: "2027-05-01", createdAt: now, nth: 0, now })).toEqual({ date: "2027-02-01", pencilled: false });
    expect(playDate({ close: null, target: null, createdAt: now, nth: 1, now })).toEqual({ date: "2027-06-12", pencilled: true });
    expect(playDate({ close: null, target: null, createdAt: new Date("2025-01-01"), nth: 0, now })).toEqual({ date: "2027-02-12", pencilled: true });
  });
  it("climbs to the goal one play at a time, and says how short the plays fall", () => {
    const g = planGoal(180, [{ id: "a", title: "A", amount: 140 }, { id: "b", title: "B", amount: null }, { id: "c", title: "C", amount: 80 }], 500);
    expect(g).toMatchObject({ total: 400, target: 500, short: 100, unsized: 1, set: true });
    expect(g.steps.map((s) => s.total)).toEqual([320, 400]);
    expect(planGoal(0, Array.from({ length: 7 }, (_, i) => ({ id: `${i}`, title: "", amount: 10 })), null)).toMatchObject({ total: 70, target: 70, short: 0, steps: { length: 5, 4: { title: "3 more plays", add: 30 } } });
  });
  it("lays plays on the next four quarters", () => {
    const q = planQuarters(now);
    expect(q.map((x) => x.label)).toEqual(["Jan to Mar", "Apr to Jun", "Jul to Sep", "Oct to Dec"]);
    expect(["2026-12-30", "2027-03-31", "2027-04-01", "2028-01-01"].map((d) => quarterFor(d, q))).toEqual([0, 0, 1, null]);
  });
});

describe("the road to signing", () => {
  const step = (text: string, due_date: string | null, status = "proposed", buyer_agreed = false) => ({ text, due_date, status, buyer_agreed });
  const base = { today: "2026-12-29", closeDate: "2027-02-23", promises: [], talks: [] };
  it("counts a date as agreed only when the buyer agreed it", () => {
    const r = dealRoad({ ...base, talks: [{ text: "First call", date: "2026-12-09" }], steps: [step("IT review", "2027-01-08", "planned", true), step("Legal", "2027-02-09"), step("Order form signed", "2027-02-20"), step("Data check", "2026-12-20", "done", true)] });
    expect(r.map((s) => [s.text, s.state])).toEqual([["First call", "done"], ["Data check", "done"], ["Today", "today"], ["IT review", "agreed"], ["Legal", "open"], ["Order form signed", "open"]]);
    expect(r.at(-1)).toMatchObject({ date: "2027-02-20", note: "Our date, not theirs", signing: true });
  });
  it("puts what slipped before today, and ends on our close date when they haven't given one", () => {
    const r = dealRoad({ ...base, steps: [step("Security form", "2026-12-20")], promises: [{ text: "Send pricing", due: "2027-01-04", keptOn: null, who: "Jordan", buyer: false }] });
    expect(r.map((s) => [s.date, s.state])).toEqual([["2026-12-20", "late"], ["2026-12-29", "today"], ["2027-01-04", "ours"], ["2027-02-23", "open"]]);
    expect(dealRoad({ ...base, closeDate: null, steps: [] }).at(-1)).toMatchObject({ date: null, note: "No date yet" });
    expect(dealRoad({ ...base, closed: "won", steps: [] })).toEqual([{ date: "2027-02-23", text: "Signed", note: "", state: "done", signing: true }]);
  });
  it("shows what has to be true in the buyer's words, and what's missing", () => {
    const statuses = { why_change: "verified", decider: "verified", champion: "missing" } as const;
    const word = (question_key: string, status: string, quote: string | null, summary: string) => ({ question_key, status, source_type: "call", speaker: "Priya Shah (IT)", quote, summary, occurred_at: "2026-12-16T10:00:00Z" });
    const t = mustBeTrue(buyerPath({ statuses }).steps, [word("why_change", "verified", "They never agree", "x"), word("decider", "verified", "Kevin", "Kevin signs")], statuses);
    expect(t.map((x) => x.key)).toEqual(["worth_fixing", "matters", "agree", "money", "start"]);
    expect(t[0]).toMatchObject({ who: "Priya Shah", quoted: true, question: null });
    expect(t[2]).toMatchObject({ text: null, question: "champion" });
  });
});
