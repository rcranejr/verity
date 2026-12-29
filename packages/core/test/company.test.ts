import { describe, expect, it } from "vitest";
import { datesApart, dealStory, signingStep, type SharedStep, type StoryWord } from "../src/index.js";

const w = (o: Partial<StoryWord>): StoryWord => ({ question_key: "why_change", status: "verified", speaker: "Dana Ortiz (VP Operations)", quote: "We lose 40 hours a week.", summary: "Loses 40 hours", occurred_at: "2026-12-09T15:00:00Z", ...o });
const step = (o: Partial<SharedStep>): SharedStep => ({ text: "Order form signed", due_date: "2027-02-09", status: "agreed", buyer_agreed: false, ...o });

describe("the buyer's story", () => {
  it("has four parts, and shows a gap as a gap", () => {
    const s = dealStory([]);
    expect(s.map((p) => p.key)).toEqual(["why_change", "criteria", "worth", "why_now"]);
    expect(s.every((p) => p.state === "unknown" && p.text === null)).toBe(true);
  });
  it("puts the buyer's own words ahead of a newer note from the rep", () => {
    const s = dealStory([w({ status: "claimed", quote: null, summary: "Rep's view", speaker: null, occurred_at: "2026-12-20T00:00:00Z" }), w({})])[0]!;
    expect(s).toMatchObject({ state: "confirmed", quoted: true, who: "Dana Ortiz" });
  });
  it("never calls a rep's note confirmed, and says so when the buyer took it back", () => {
    expect(dealStory([w({ status: "claimed", quote: null })])[0]).toMatchObject({ state: "to_confirm", quoted: false });
    expect(dealStory([w({}), w({ status: "contradicted", quote: "It isn't a problem now.", occurred_at: "2026-12-21T00:00:00Z" })])[0]!.state).toBe("took_back");
  });
});

describe("our date against the shared dates", () => {
  it("finds the last signing step still to do", () => {
    expect(signingStep([step({ text: "Security review" }), step({ due_date: "2027-01-05" }), step({}), step({ due_date: "2027-03-01", status: "done" })])!.due_date).toBe("2027-02-09");
    expect(signingStep([step({ text: "Assign a project lead" }), step({ due_date: null })])).toBeNull();
  });
  it("speaks up only when they're more than a week apart, and only says 'they plan' when the buyer agreed", () => {
    expect(datesApart("2026-12-27", step({}))).toBe("We say Dec 27. The shared dates say Feb 9.");
    expect(datesApart("2026-12-27", step({ buyer_agreed: true }))).toBe("We say Dec 27. They plan to sign Feb 9.");
    expect(datesApart("2027-02-03", step({}))).toBeNull();
    expect(datesApart(null, step({}))).toBeNull();
  });
});
