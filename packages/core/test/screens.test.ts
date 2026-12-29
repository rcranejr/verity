import { describe, expect, it } from "vitest";
import { SCREEN_EXAMPLES, SCREEN_RULES, blankScreen, filterText, runScreen, screenFields, screenFromWords, screenProblems, type Screen, type ScreenDef, type ScreenRecord } from "../src/index.js";

const stages = [{ key: "qualification", label: "Qualification" }, { key: "proposal", label: "Proposal" }, { key: "negotiation", label: "Negotiation" }, { key: "closed_won", label: "Closed won" }];
const fields = screenFields(stages, [
  { key: "segment", label: "Segment", concept: "account", type: "choice", options: ["SMB", "Enterprise"] },
  { key: "seats", label: "Seats", concept: "deal", type: "number", needsProof: true },
]);
const read = (m: string, cur: Screen | null = null) => {
  const w = screenFromWords(m, cur, fields);
  expect(w.screen, m).not.toBeNull();
  expect(screenProblems(w.screen!, fields), m).toEqual([]);
  return { ...w, screen: w.screen!, says: w.screen!.def.filters.map((f) => filterText(f, fields)) };
};

describe("a screen read from words alone", () => {
  it("reads every example whole, with no words left over", () => {
    for (const x of SCREEN_EXAMPLES) expect(read(x).reply, x).toBe("Here's the screen.");
  });
  it("reads size, dates and where the buyer stands, and offers to ask", () => {
    const a = read("Show me deals over $50k where the buyer hasn't confirmed value");
    expect(a.says).toEqual(["Value: not Confirmed", "Amount over $50,000"]);
    expect(a.screen).toMatchObject({ name: "Deals over $50k where the buyer hasn't confirmed value", roles: [], def: { view: "list", ask: "worth" } });
    expect(a.screen.def.columns).toContain("q.worth");
    expect(read("deals closing in the next 2 weeks with no decision maker").says).toEqual(["Who signs: not Confirmed", "Close date in the next 14 days"]);
    expect(read("deals where the buyer has confirmed the problem").says).toEqual(["Problem: Confirmed"]);
    expect(read("deals where the buyer has confirmed the problem").screen.def.ask).toBeNull();
    expect(read("deals where the buyer has been quiet for 14 days").says).toEqual(["Days since the buyer spoke at least 14"]);
    expect(read("deals with proof under 40% in Negotiation").says).toEqual(["Proof score under 40", "Stage: Negotiation"]);
    expect(read("deals with no champion").screen.def.ask).toBeNull(); // not something to ask a buyer outright
  });
  it("reads layout, grouping, order and who it's for", () => {
    expect(read("A board of deals closing this quarter by stage").screen.def).toMatchObject({ view: "board", groupBy: "stage", filters: [{ field: "close_date", op: "this_quarter" }] });
    expect(read("Total pipeline by owner, for managers and VPs").screen).toMatchObject({ roles: ["manager", "vp"], def: { view: "number", groupBy: "owner" } });
    expect(read("deals sorted by close date").screen.def.sort).toEqual({ field: "close_date", dir: "asc" });
    expect(read("my deals, biggest first").says).toEqual(["The viewer's own deals"]);
    expect(read("Deals we lost").says).toEqual(["Open or closed: Lost"]);
  });
  it("uses the customer's own fields", () => {
    expect(read("deals where segment is Enterprise with seats over 200").says.sort()).toEqual(["Seats over 200", "Segment: Enterprise"]);
    expect(read("a board of deals by segment").screen.def.groupBy).toBe("account.segment");
  });
  it("builds on the screen being worked on", () => {
    const a = read("Deals over $50k where the buyer hasn't confirmed value").screen;
    const b = read("make it a board by owner and only for managers", a).screen;
    expect(b).toMatchObject({ name: a.name, roles: ["manager"], def: { view: "board", groupBy: "owner", filters: a.def.filters } });
    expect(read("over $100k", b).says).toContain("Amount over $100,000");
    expect(read("rename it to Value gaps", b).screen.name).toBe("Value gaps");
    expect(read("add next step", b).screen.def.columns).toContain("next_step");
    expect(read("hide the stage column", b).screen.def.columns).not.toContain("stage");
  });
  it("shows proposals, with summaries, when that's what was asked for", () => {
    const a = read("Create a screen for all my proposals with summaries");
    expect(a).toMatchObject({ reply: "Here's the screen.", says: ["The viewer's own deals"], screen: { name: "Proposals with summaries", def: { of: "proposals", view: "list", sort: { field: "p.annual", dir: "desc" } } } });
    expect(a.screen.def.columns).toContain("p.summary");
    expect(read("show proposal summaries for managers").screen).toMatchObject({ roles: ["manager"], def: { of: "proposals", filters: [], columns: ["owner", "p.annual", "p.status", "p.summary"] } });
    expect(read("proposals over $100k that haven't been opened").says).toEqual(["Proposal status: Sent", "Proposal price a year over $100,000"]);
    expect(read("a board of proposals").screen.def.groupBy).toBe("p.status");
    // Neither a stage called Proposal nor a missing proposal turns deals into proposals.
    expect(read("deals in Proposal").screen.def).toMatchObject({ filters: [{ field: "stage", value: ["proposal"] }] });
    expect(read("deals in Proposal").screen.def.of).toBeUndefined();
    expect(read("deals with no proposal").says).toEqual(["Proposal status is blank"]);
  });
  it("says plainly what a screen can't show yet", () => {
    expect(screenFromWords("Create a screen for all my meetings", null, fields)).toMatchObject({ screen: null, reply: expect.stringMatching(/^Screens can show deals and proposals so far, not meetings\./) });
  });
  it("says which words it didn't use, and doesn't guess", () => {
    expect(read("deals over $20k in Germany").reply).toContain('I didn\'t use "germany"');
    expect(screenFromWords("make it nicer", null, fields).screen).toBeNull();
    expect(screenFromWords("what's the weather", null, fields).screen).toBeNull();
  });
  it("names the rule that stops a request", () => {
    expect(screenFromWords("Let reps mark value as confirmed", null, fields)).toMatchObject({ screen: null, rule: SCREEN_RULES[0] });
    expect(screenFromWords("Reps should see everyone's deals", null, fields)).toMatchObject({ screen: null, rule: SCREEN_RULES[2] });
    expect(read("deals where value isn't confirmed, and let reps ask the buyer").screen.def.ask).toBe("worth");
  });
});

describe("checking a screen", () => {
  const s = (def: Partial<ScreenDef>, more: Partial<Screen> = {}): Screen => ({ ...blankScreen(), name: "X", ...more, def: { ...blankScreen().def, ...def } });
  it("finds what's wrong in plain English", () => {
    expect(screenProblems(s({}), fields)).toEqual([]);
    for (const bad of [s({ view: "board" }), s({ groupBy: "amount" }), s({ columns: ["nope"] }), s({ filters: [{ field: "amount", op: "contains", value: "x" }] }), s({ filters: [{ field: "stage", op: "is", value: ["nope"] }] }),
      s({ filters: [{ field: "close_date", op: "before", value: "2026-02-31" }] }), s({ filters: [{ field: "amount", op: "over", value: "lots" }] }), s({ ask: "champion" }), s({}, { roles: ["boss"] }), s({}, { name: " " })])
      expect(screenProblems(bad, fields), JSON.stringify(bad)).toHaveLength(1);
  });
});

describe("running a screen", () => {
  const rec = (id: string, v: ScreenRecord["values"]): ScreenRecord => ({ id, values: { status: "open", stage: "proposal", amount: 100, owner: "Ann", ...v } });
  const sure = { "q.why_change": "verified", "q.worth": "verified", "q.decider": "verified" };
  const all = [rec("a", { ...sure, close_date: "2026-12-31" }), rec("b", { amount: 300, owner: "Bo", "q.worth": "claimed", close_date: "2027-01-05" }), rec("c", { amount: null, close_date: null }), rec("w", { status: "won", amount: 900 })];
  const run = (def: Partial<ScreenDef>, fy = 1) => runScreen({ ...blankScreen().def, ...def }, all, fields, "2026-12-28", fy);
  const ids = (def: Partial<ScreenDef>, fy = 1) => run(def, fy).records.map((r) => r.id);

  it("shows open deals unless asked otherwise, largest first with blanks last, and what's confirmed", () => {
    expect(ids({})).toEqual(["b", "a", "c"]);
    expect(run({})).toMatchObject({ count: 3, amount: 400, confirmed: 100 });
    expect(ids({ filters: [{ field: "status", op: "is", value: ["won"] }] })).toEqual(["w"]);
    expect(ids({ sort: { field: "close_date", dir: "asc" } })).toEqual(["a", "b", "c"]);
  });
  it("works out dates from today and the customer's fiscal year", () => {
    expect(ids({ filters: [{ field: "close_date", op: "within_days", value: 5 }] })).toEqual(["a"]);
    expect(ids({ filters: [{ field: "close_date", op: "this_quarter" }] })).toEqual(["a"]);
    expect(ids({ filters: [{ field: "close_date", op: "this_quarter" }] }, 12)).toEqual(["b", "a"]);
    expect(ids({ filters: [{ field: "close_date", op: "empty" }] })).toEqual(["c"]);
  });
  it("counts a deal with no answer as not confirmed", () => {
    expect(ids({ filters: [{ field: "q.worth", op: "is_not", value: ["verified"] }] })).toEqual(["b", "c"]);
  });
  it("groups a board in stage order, with empty stages and no closed column", () => {
    expect(run({ view: "board", groupBy: "stage" }).groups.map((g) => [g.label, g.count])).toEqual([["Qualification", 0], ["Proposal", 3], ["Negotiation", 0]]);
    expect(run({ view: "number", groupBy: "owner" }).groups.map((g) => [g.label, g.amount, g.confirmed])).toEqual([["Bo", 300, 0], ["Ann", 100, 100]]);
  });
});
