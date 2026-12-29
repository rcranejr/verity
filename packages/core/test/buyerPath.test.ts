import { describe, expect, it } from "vitest";
import { BUYER_PATH, buyerPath, buyerPeople, sidesApart, QUESTION_KEYS, whoToAsk, type GapStatus, type PathWord } from "../src/index.js";

const all = (s: GapStatus, over: Record<string, GapStatus> = {}) => ({ ...Object.fromEntries(QUESTION_KEYS.map((k) => [k, s])), ...over });
const w = (speaker: string, questionKey: string, status: string, text: string, at = "2026-12-01"): PathWord => ({ speaker, questionKey, status, text, at });

describe("the buyer's path", () => {
  it("asks seven questions, and each proof question belongs to at most one of them", () => {
    expect(BUYER_PATH.map((s) => s.question)).toEqual(["Is this worth fixing?", "What matters most to me?", "Will it work here?", "Can I get everyone to agree?", "Is it worth the money?", "How do we start?", "Did it pay off?"]);
    const used = BUYER_PATH.flatMap((s) => s.proof);
    expect(new Set(used).size).toBe(used.length);
    expect(QUESTION_KEYS.filter((k) => !used.includes(k))).toEqual(["competition"]); // ours to know, not theirs to settle
  });
  it("is at the first question they haven't settled themselves; a rep's note doesn't settle one", () => {
    expect(buyerPath({ statuses: {} }).current).toBe("worth_fixing");
    expect(buyerPath({ statuses: all("missing", { why_change: "claimed" }) }).current).toBe("worth_fixing");
    expect(buyerPath({ statuses: all("missing", { why_change: "verified", criteria: "verified" }) }).current).toBe("agree");
  });
  it("goes back to whatever changed", () => {
    expect(buyerPath({ statuses: all("missing", { why_change: "verified", worth: "at_risk" }) }).current).toBe("money");
  });
  it("only stops at 'Will it work here?' when an engineer is tracking it", () => {
    const statuses = all("missing", { why_change: "verified", criteria: "verified" });
    expect(buyerPath({ statuses }).steps.find((s) => s.key === "works_here")!.untracked).toBe(true);
    expect(buyerPath({ statuses, technical: ["verified", "missing"] }).current).toBe("works_here");
    expect(buyerPath({ statuses, technical: ["verified"] }).current).toBe("agree");
  });
  it("ends at how to start, then whether it paid off", () => {
    expect(buyerPath({ statuses: all("verified") }).current).toBe("start");
    expect(buyerPath({ statuses: {}, isClosed: true, isWon: true }).current).toBe("paid_off");
    expect(buyerPath({ statuses: {}, isClosed: true, isWon: false }).current).toBeNull();
  });
});

describe("the people", () => {
  it("knows one person by any spelling, and keeps what matters in their own words", () => {
    const [p, ...rest] = buyerPeople([w("Priya", "why_change", "verified", "By hand every morning", "2026-12-03"), w("Priya Shah (VP Ops)", "criteria", "verified", "One schedule by 7am")], [{ name: "Priya Shah", title: "VP Operations" }]);
    expect(rest).toEqual([]);
    expect(p).toMatchObject({ name: "Priya Shah", title: "VP Operations", matters: { text: "One schedule by 7am", confirmed: true, quoted: false }, next: null, heard: true });
  });
  it("shows a rep's note as to confirm, and their own words win", () => {
    const note = w("Dana Cole", "criteria", "claimed", "Cares about cost", "2026-12-09");
    expect(buyerPeople([note])[0]).toMatchObject({ matters: { text: "Cares about cost", confirmed: false, quoted: false }, heard: false, next: { step: "worth_fixing" } });
    expect(buyerPeople([note, { ...w("Dana Cole", "criteria", "verified", "No surprises in April"), quoted: true }])[0]!.matters).toEqual({ text: "No surprises in April", confirmed: true, quoted: true });
  });
  it("sends you back to a doubt until the same person settles it", () => {
    const doubt = w("Sam Lee", "worth", "contradicted", "Not sure it pays back", "2026-12-05");
    expect(buyerPeople([doubt])[0]!.next).toMatchObject({ step: "money", why: "changed" });
    expect(buyerPeople([doubt, w("Sam Lee", "worth", "verified", "It pays back in a year", "2026-12-08")])[0]!.next).toMatchObject({ step: "worth_fixing" });
  });
  it("never invents a person called Buyer, and lists people nobody has heard from last", () => {
    expect(buyerPeople([w("Buyer", "worth", "verified", "x"), w("Ann Poe", "why_change", "verified", "y")], [{ name: "Aaron Zed", title: "CFO" }]).map((p) => p.name)).toEqual(["Ann Poe", "Aaron Zed"]);
  });
  it("asks the person with the doubt first, then someone we've heard from, never a stranger", () => {
    const people = buyerPeople([w("Ann Poe", "why_change", "verified", "y", "2026-12-09"), w("Sam Lee", "decider", "contradicted", "The board decides")], [{ name: "Aaron Zed", title: "CFO" }]);
    expect(whoToAsk(people, "decider")!.name).toBe("Sam Lee");
    expect(whoToAsk(people, "worth")!.name).toBe("Ann Poe");
    expect(whoToAsk(buyerPeople([], [{ name: "Aaron Zed", title: "CFO" }]), "worth")).toBeNull();
  });
});

describe("the two sides", () => {
  const stages = ["discovery", "evaluation", "proposal", "negotiation"].map((key) => ({ key, label: key[0]!.toUpperCase() + key.slice(1) }));
  const fixing = { step: "worth_fixing" as const, question: "Is this worth fixing?", changed: false }, start = { step: "start" as const, question: "How do we start?", changed: false };
  it("says so when we call Commit before the buyer is down to how to start", () => {
    expect(sidesApart({ call: "commit", stage: "discovery", stages, closeLabel: "Jan 8" }, fixing)!.line).toBe("We say Commit for Jan 8. They may still be asking \u201cIs this worth fixing?\u201d");
    expect(sidesApart({ call: "commit", stage: "negotiation", stages }, start)).toBeNull();
    expect(sidesApart({ call: "commit", stage: "negotiation", stages }, { ...start, changed: true })!.line).toContain("back to asking");
  });
  it("says so when we're in a late stage or Best case and they're still on the basics", () => {
    expect(sidesApart({ call: "pipeline", stage: "proposal", stages }, fixing)!.ours).toBe("We\u2019re at Proposal");
    expect(sidesApart({ call: "best_case", stage: "evaluation", stages }, fixing)!.ours).toBe("We say Best case");
  });
  it("stays quiet when the sides fit, on a stage it doesn't know, and after they buy", () => {
    expect(sidesApart({ call: null, stage: "discovery", stages }, fixing)).toBeNull();
    expect(sidesApart({ call: "pipeline", stage: "elsewhere", stages }, fixing)).toBeNull();
    expect(sidesApart({ call: "commit", stage: "closed_won", stages }, { step: "paid_off", question: "Did it pay off?", changed: false })).toBeNull();
  });
});
