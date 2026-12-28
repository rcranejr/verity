import type { QuestionKey } from "./dealTruth.js";

/** "What we agreed", in the order and the words a buyer would use. Who is fighting for us and who else they're looking at stay inside the team. */
export const AGREED_HEADINGS: [QuestionKey, string][] = [
  ["why_change", "The problem"], ["worth", "What it's worth"], ["criteria", "How you'll judge it"], ["why_now", "Timing"], ["process", "How you buy"], ["decider", "Who decides"],
];
export const agreedHeading = (key: string | null): string => AGREED_HEADINGS.find(([k]) => k === key)?.[1] ?? "Also discussed";
export const forTheBuyer = (key: string): boolean => AGREED_HEADINGS.some(([k]) => k === key);

/** What to ask when nothing has been heard on a topic, written for the buyer to read rather than for a rep to say. */
export const BUYER_QUESTIONS: Partial<Record<QuestionKey, string>> = {
  why_change: "What is the main problem you want this to solve?",
  worth: "What does that problem cost you in a year? A rough number is fine.",
  criteria: "What are the two or three things you'll judge this on?",
  why_now: "Is there a date this needs to be working by, and what happens if it slips?",
  process: "What happens between your yes and a signed contract, and how long does it usually take?",
  decider: "Who else needs to agree, and who signs?",
};

export const READ_BACK_PREFIX = "Agreed on the call when we read it back: ";
/** The agreed point in a piece of evidence. A yes on a call is the buyer's answer, so the point is what was read back. */
export const agreedPoint = (e: { quote: string | null; summary: string }): string => e.summary.startsWith(READ_BACK_PREFIX) ? e.summary.slice(READ_BACK_PREFIX.length) : e.quote ?? e.summary;
