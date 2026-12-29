import { describe, expect, it } from "vitest";
import { buyerPeople, callGoal, checkSort, seatsFor, sortNote } from "../src/index.js";

const x = { today: "2026-12-28", people: ["Marcus Lee", "Dana Ortiz", "Kevin Wu"], notPeople: ["Jordan Reyes", "Ridgeline Logistics"] };   // a Monday

describe("one note after a call", () => {
  it("sorts what they said, the date, and the next step", () => {
    const r = sortNote("Marcus said legal takes about a month, so February 9 is the real date. Kevin has to see the security answers first. I said I’d send them Wednesday.", x);
    expect(r.closeDate).toBe("2027-02-09");
    expect(r.points.map((p) => [p.summary.slice(0, 20), p.who])).toContainEqual(["Marcus said legal ta", "Marcus Lee"]);
    expect(r.promises).toEqual([{ text: "Send them: Kevin has to see the security answers first", buyer: null, due: "2026-12-30" }]);
    expect(r.people).toEqual([]);
  });
  it("tells our promises from theirs", () => {
    const r = sortNote("Spoke with Dana. She'll send the depot list by Friday. I'll book the demo next week. We need to share pricing on January 5.", x);
    expect(r.promises).toEqual([
      { text: "Send the depot list", buyer: "Dana Ortiz", due: "2027-01-01" }, { text: "Book the demo", buyer: null, due: "2027-01-08" }, { text: "Share pricing", buyer: null, due: "2027-01-05" }]);
    expect(r.points).toEqual([]);
    expect(r.closeDate).toBeNull();
  });
  it("finds new people, and never ours or the company", () => {
    const r = sortNote("Dana said Priya Shah, Director of IT, decides on security. Jordan Reyes joined. Ridgeline Logistics is growing.", x);
    expect(r.people).toEqual([{ name: "Priya Shah", title: "Director of IT" }]);
  });
  it("doesn't turn who was there into something they said", () => {
    for (const n of ["Spoke with Dana.", "I talked to Marcus and Dana today.", "Spoke to Helen Park, Director of IT, too."]) expect(sortNote(n, x).points).toEqual([]);
    expect(sortNote("Met with Dana and legal needs a month.", x).points).toHaveLength(1);
    expect(sortNote("Kevin has to see the security answers first.", x).points[0]).toMatchObject({ questionKey: "process" });
  });
  it("keeps Claude to what the note says", () => {
    const note = "Marcus said legal takes about a month. I'll send the answers Wednesday.";
    const r = checkSort({ points: [{ questionKey: "process", summary: "Legal takes about a month", who: "Marcus" }, { questionKey: "worth", summary: "It saves them $400K", who: null }],
      closeDate: "2020-01-01", promises: [{ text: "Send the answers", buyer: null, due: "2026-12-30" }, { text: "Set up the pilot", buyer: "Helen", due: null }], people: [{ name: "Helen Park", title: "CEO" }] }, note, x);
    expect(r).toEqual({ points: [{ questionKey: "process", summary: "Legal takes about a month", who: "Marcus Lee" }], closeDate: null, promises: [{ text: "Send the answers", buyer: null, due: "2026-12-30" }], people: [] });
  });
});

describe("before a call", () => {
  it("names one thing to leave with", () => {
    expect(callGoal("process")).toMatch(/signature/);
    expect(callGoal(null)).toMatch(/signing date/);
    expect(callGoal("process", true)).toMatch(/paid off/);
  });
  it("says what each person is probably thinking", () => {
    const people = buyerPeople([{ speaker: "Dana Ortiz", questionKey: "worth", status: "verified", text: "Saves us money", at: "2026-12-20" }], [{ name: "Marcus Lee", title: "CFO" }]);
    const s = seatsFor(people, "start");
    expect(s.map((p) => p.name)).toEqual(["Dana Ortiz", "Marcus Lee"]);
    expect(s[0]).toMatchObject({ thinking: "Is this worth fixing?", changed: false });
  });
});
