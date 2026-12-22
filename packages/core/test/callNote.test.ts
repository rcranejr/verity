import { describe, expect, it } from "vitest";
import { agreesToAll, forBuyer, formInWords, fillFromWords, checkFill, notePoints } from "../src/index.js";

describe("after-call note", () => {
  it("splits a note into the points a buyer could confirm", () => {
    expect(notePoints("Dana said legal starts Monday and budget is now 120k")).toEqual([
      { questionKey: "process", summary: "Dana said legal starts Monday" }, { questionKey: "worth", summary: "Budget is now 120k" }]);
    expect(notePoints("Just got off the phone with Dana. Legal starts Monday, the CFO signs anything over 200k, and they need to be live by April.")).toEqual([
      { questionKey: "process", summary: "Legal starts Monday" }, { questionKey: "decider", summary: "The CFO signs anything over 200k" }, { questionKey: "why_now", summary: "They need to be live by April" }]);
  });
  it("keeps a list, a name pair and a plain note whole", () => {
    expect(notePoints("Dana and Marcus want the Toledo and Akron depots included")).toHaveLength(1);
    expect(notePoints("Dana said the board meets in January")).toHaveLength(1);
    expect(notePoints("They compare us on price, speed and support")).toHaveLength(1);
  });
  it("puts a point in words the buyer can agree with", () => {
    expect(forBuyer("Dana said legal starts Monday")).toBe("Legal starts Monday");
    expect(forBuyer("They need their data moved before the April peak")).toBe("You need your data moved before the April peak");
    expect(forBuyer("Dana Ortiz told me that they're replacing the old system")).toBe("You're replacing the old system");
    expect(forBuyer("The CFO signs")).toBe("The CFO signs");
  });
  it("takes only a plain yes as agreeing to everything", () => {
    for (const s of ["Yes, that's right.\nDana", "Hi Jordan,\n\nLooks good!", "Correct, thanks", "Jordan, yes", "All good", "That's right"]) expect(agreesToAll(s), s).toBe(true);
    for (const s of ["Yes, but legal starts Tuesday", "Yes to the first one", "Looks good except the budget", "Is that right?", "Thanks, will review", "No", "Not quite", "Yes. The date isn't agreed", "Good question", "Good morning"])
      expect(agreesToAll(s), s).toBe(false);
  });
  it("opens the note from how people start one, with a date for the deal only when it's about closing", () => {
    const p = "Just got off the phone with Dana. Legal starts Monday and they will sign by January 20";
    expect(formInWords(p)).toBe("log");
    expect(formInWords("Spoke to Marcus, legal is done")).toBe("log");
    const f = fillFromWords("log", p, "2026-12-22", ["Dana Ortiz"]);
    expect(f.points).toHaveLength(2);
    expect(f).toMatchObject({ buyerName: "Dana Ortiz", closeDate: "2027-01-20" });
    expect(fillFromWords("log", "Dana said legal starts Monday and budget is now 120k", "2026-12-22", []).closeDate).toBeUndefined();
    // Claude's points keep to what was typed.
    const c = checkFill("log", { points: [{ questionKey: "process", summary: "Legal starts Monday" }, { questionKey: "worth", summary: "They save $900,000" }, { questionKey: "nope", summary: "They will sign by January 20" }] }, p, "2026-12-22", ["Dana Ortiz"]);
    expect(c.points).toEqual([{ questionKey: "process", summary: "Legal starts Monday" }, { questionKey: "process", summary: "They will sign by January 20" }]);
  });
});

describe("a call note typed in one breath", () => {
  const rick = "Just got off with Dana Ortiz and she confirmed that the legal will be about 15 days. Please update how they buy";
  it("keeps the news and leaves out the order to the app", () => {
    for (const p of [rick, `Ridgeline: ${rick}`, `On the Ridgeline deal, ${rick}`, rick.replace("Please", "Can you") + "?"]) {
      expect(formInWords(p), p).toBe("log");
      expect(fillFromWords("log", p, "2026-12-22", ["Dana Ortiz"]), p).toEqual({ questionKey: "process", summary: "She confirmed that the legal will be about 15 days", buyerName: "Dana Ortiz" });
    }
    expect(forBuyer("She confirmed that the legal will be about 15 days")).toBe("The legal will be about 15 days");
  });
  it("finds where the news starts without a comma", () => {
    const one = (s: string) => notePoints(s).map((x) => x.summary);
    expect(one("Just got off the phone with Dana who said legal takes 15 days")).toEqual(["Said legal takes 15 days"]);
    expect(one("Spoke to Dana she said legal takes 15 days")).toEqual(["She said legal takes 15 days"]);
    expect(one("Talked to Dana and Marcus about pricing, they want a discount")).toEqual(["They want a discount"]);
    expect(one("Just got off with Dana")).toEqual(["Just got off with Dana"]);
  });
  it("files a point where the person says, and drops only plain orders", () => {
    expect(notePoints("Dana said fifteen days is normal. Please update how they buy")).toEqual([{ questionKey: "process", summary: "Dana said fifteen days is normal" }]);
    expect(notePoints("Dana said legal takes 15 days, please update Ridgeline")).toHaveLength(1);
    expect(notePoints("Dana said yes to the pilot. Please add that legal needs a security report")).toHaveLength(2);
    expect(notePoints("Dana said yes to the pilot. Add Marcus Webb to the call")).toHaveLength(2);
    expect(formInWords("Just got off with Dana, what should I do next?")).toBeNull();
  });
});
