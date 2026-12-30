import { describe, expect, it } from "vitest";
import { forecastCheck, whenToStop, winPatterns } from "../src/index.js";

const now = new Date("2027-02-01T12:00:00Z"), at = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
const tries = (days: number[], who: (string | null)[]) => days.map((d, i) => ({ at: at(d), person: who[i % who.length]! }));

describe("when to stop on a deal", () => {
  const base = { lastBuyer: null, meetingAhead: false, now };
  it("says to let go after five tries to two people and three quiet weeks", () => {
    const five = tries([30, 26, 20, 12, 5], ["Dana", "Marcus"]);
    expect(whenToStop({ ...base, tries: five })).toMatchObject({ advice: "let_go", tries: 5, people: 2, line: "5 tries to 2 people, and no reply yet. Let this one go for now." });
    expect(whenToStop({ ...base, tries: five.slice(1) })).toBeNull();
    expect(whenToStop({ ...base, tries: five, meetingAhead: true })).toBeNull();
    expect(whenToStop({ ...base, tries: five, lastBuyer: at(10) })).toBeNull();          // they were here lately
  });
  it("tries someone else first when it all went to one person, and doesn't guess who CRM records went to", () => {
    expect(whenToStop({ ...base, tries: tries([30, 26, 20, 12, 5], ["Dana", "dana "]) })?.advice).toBe("one_more_person");
    expect(whenToStop({ ...base, tries: tries([30, 26, 20, 12, 5], [null]) })).toMatchObject({ advice: "let_go", people: 0, line: "5 tries, and no reply yet. Let this one go for now." });
  });
  it("counts only what came after the buyer's last sign", () => {
    expect(whenToStop({ ...base, tries: tries([60, 50, 40, 30, 20], [null]), lastBuyer: at(35) })).toBeNull();
  });
});

describe("forecast check", () => {
  it("splits the forecast by what the buyer confirmed", () => {
    const d = (id: string, amount: number, now: object) => ({ id, name: id, owner: "R", amount, category: "commit", now });
    const r = forecastCheck([d("a", 100, { why_change: "verified", worth: "verified", decider: "verified" }), d("b", 300, { why_now: "verified", worth: "claimed" }), d("c", 600, { worth: "claimed" })]);
    expect(r.groups).toEqual({ confirmed: { amount: 100, deals: 1, pct: 10 }, some: { amount: 300, deals: 1, pct: 30 }, none: { amount: 600, deals: 1, pct: 60 } });
    expect(r.list.map((x) => x.id)).toEqual(["c", "b", "a"]);
    expect(forecastCheck([]).groups.none.pct).toBe(0);
  });
  it("says nothing about wins until there are enough", () => {
    const deals = Array.from({ length: 20 }, (_, i) => ({ won: i < 10, at: i < 8 || i === 19 ? { worth: "verified" as const } : {} }));
    expect(winPatterns(deals.slice(0, 19))).toMatchObject({ ready: false, closed: 19, patterns: [] });
    expect(winPatterns(deals).patterns).toEqual([{ key: "worth", withRate: 89, withDeals: 9, withoutRate: 18, withoutDeals: 11 }]);
    expect(winPatterns(deals.map((d) => ({ ...d, won: true }))).ready).toBe(false);
  });
});
