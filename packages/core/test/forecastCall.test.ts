import { describe, expect, it } from "vitest";
import { callGap, COACH, gridRow, GRID_STEPS, oneToWorkOn, type GridDeal } from "../src/index.js";

const deal = (id: string, amount: number, at: GridDeal["at"], done: string[], untracked: string[] = ["works_here"]): GridDeal => ({ id, name: id, amount, at,
  steps: GRID_STEPS.map((s) => ({ key: s.key, status: done.includes(s.key) ? "verified" : "missing", untracked: untracked.includes(s.key) })) });

describe("the call and what buyers back", () => {
  it("splits open deals by who is behind them", () => {
    const d = (id: string, amount: number, call: string, evidence: string, isClosed = false) => ({ id, amount, call, evidence, isClosed });
    const g = callGap([d("a", 1, "commit", "pipeline"), d("b", 5, "commit", "best_case"), d("c", 3, "commit", "commit"), d("d", 2, "pipeline", "commit"), d("e", 4, "best_case", "pipeline"), d("f", 9, "commit", "won", true), d("g", 8, "omit", "commit")]);
    expect([g.ourWord, g.uncalled, g.could].map((x) => x.map((y) => y.id))).toEqual([["b", "a"], ["d"], ["e"]]);
  });
  it("counts the buyer's answers, and leaves out what nothing tracks", () => {
    const row = gridRow([deal("a", 1, "agree", ["worth_fixing", "matters"]), deal("b", 2, "matters", ["worth_fixing"], [])]);
    expect(row.map((c) => `${c.answered}/${c.of}`)).toEqual(["2/2", "1/2", "0/1", "0/2", "0/2", "0/2"]);
  });
  it("picks the least answered question, on the biggest deal where the buyer is asking it", () => {
    const all = GRID_STEPS.map((s) => s.key as string);
    const one = oneToWorkOn([deal("big", 9, "matters", ["worth_fixing"]), deal("small", 2, "agree", all.filter((k) => k !== "agree")), deal("mid", 5, "agree", all.filter((k) => k !== "agree"))]);
    expect(one).toMatchObject({ step: "agree", answered: 0, of: 3, deal: { id: "mid" } });
    expect(oneToWorkOn([deal("done", 1, "start", all)])).toBeNull();
    expect(oneToWorkOn([])).toBeNull();
  });
  it("has something to ask for every question", () => { for (const s of GRID_STEPS) expect(COACH[s.key]?.ask).toMatch(/\?$/); });
});
