import { describe, expect, it } from "vitest";
import { askPanelsFor, asksToChange, checkAskLines, matchNamed, numbersIn, panelsInWords, questionInWords, type AskSource } from "../src/index.js";

const deals = [
  { id: "1", name: "Ridgeline Logistics" }, { id: "2", name: "Halcyon Parts" }, { id: "3", name: "Halcyon Energy" },
  { id: "4", name: "Summit Grocers" }, { id: "5", name: "Summit Grocers · Year 1", closed: true },
  ...Array.from({ length: 8 }, (_, i) => ({ id: `j${i}`, name: `Jordan's Q3 loss ${i}`, closed: true })),
];
const ids = (p: string) => matchNamed(p, deals).map((d) => d.id);

describe("matching a prompt to a record", () => {
  it("finds a record by its first word, its full name, a possessive or a near miss", () => {
    expect(ids("Tell me about the evidence for Ridgeline")).toEqual(["1"]);
    expect(ids("What is Ridgeline's risk?")).toEqual(["1"]);
    expect(ids("ridgline?")).toEqual(["1"]);
    expect(ids("show halcyon parts")).toEqual(["2"]);
  });
  it("returns every equal match so the person can choose, and prefers open records", () => {
    expect(ids("How is Halcyon?")).toEqual(["2", "3"]);
    expect(ids("How is Summit?")).toEqual(["4"]);
  });
  it("doesn't match on common words or a word many records share", () => {
    expect(ids("How is Jordan doing?")).toEqual([]);
    expect(ids("What is my forecast?")).toEqual([]);
  });
});

describe("reading what a prompt asks for", () => {
  it("picks panels, a question and a change request from the words", () => {
    expect(panelsInWords("Where does it stand in the buyer journey?")[0]).toBe("journey");
    expect(panelsInWords("Prepare me for the meeting")[0]).toBe("meeting");
    expect(questionInWords("Who signs at Ridgeline?")).toBe("decider");
    expect(asksToChange("Log that legal starts Monday")).toBe(true);
    expect(asksToChange("What did legal say?")).toBe(false);
  });
  it("offers panels by role and plan", () => {
    expect(askPanelsFor("rep", ["forecast"]).map((p) => p.key)).toContain("forecast");
    expect(askPanelsFor("rep", []).map((p) => p.key)).not.toContain("forecast");
    expect(askPanelsFor("se", ["forecast"]).map((p) => p.key)).not.toContain("team_forecast");
  });
});

describe("checking an answer against its evidence", () => {
  const sources = new Map<string, AskSource>([
    ["E1", { status: "verified", speaker: "Dana Ortiz", quote: "We lose about 40 hours a week.", summary: "Time lost re-routing", repEntry: false }],
    ["E2", { status: "claimed", speaker: null, quote: null, summary: "Legal is quick, about a week", repEntry: true }],
  ]);
  const facts = 'Ridgeline, $180,000. We lose about 40 hours a week. Suggested question: "What happens if this slips?"';
  const why = (text: string, kind: "buyer" | "to_confirm" | "gap" | "note", cites: string[] = []) => {
    const r = checkAskLines([{ text, kind, cites }], sources, facts);
    return r.dropped[0]?.why ?? r.kept[0]!.kind;
  };
  it("keeps cited, exact lines and drops the rest", () => {
    expect(why("Dana says they lose 40 hours a week.", "buyer", ["E1"])).toBe("buyer");
    expect(why('Dana: "We lose about 40 hours a week."', "buyer", ["E1"])).toBe("buyer");
    expect(why('Dana: "We lose a fortune."', "buyer", ["E1"])).toMatch(/quotes/);
    expect(why("Dana says they lose 50 hours a week.", "buyer", ["E1"])).toMatch(/number/);
    expect(why("Dana agreed the plan.", "buyer")).toMatch(/without citing/);
    expect(why("Dana agreed the plan.", "note")).toMatch(/without citing/);
    expect(why("Dana said there is no budget.", "note")).toMatch(/without citing/);
    expect(why("Dana agreed.", "buyer", ["E9"])).toMatch(/wasn't given/);
  });
  it("lets gaps and next questions through, and marks what only the rep typed", () => {
    expect(why("No one has confirmed who signs.", "gap")).toBe("gap");
    expect(why('Ask Dana: "What happens if this slips?"', "gap")).toBe("gap");
    expect(why("Legal is quick.", "buyer", ["E2"])).toBe("to_confirm");
  });
  it("reads numbers the same however they're written", () => {
    expect(numbersIn("$180K and 180,000 and $1.2M")).toEqual([180000, 180000, 1200000]);
    expect(why("It's a $180K deal.", "note")).toBe("note");
  });
});
