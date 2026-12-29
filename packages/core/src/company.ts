import { agreedPoint } from "./agreement.js";

/**
 * One company, from first research to renewal. These are the parts of its page that take working out: the story in the
 * buyer's own words, and whether the date we gave matches the date they're working to.
 */
export type StoryState = "confirmed" | "to_confirm" | "took_back" | "unknown";
export interface StoryPart { key: string; title: string; text: string | null; /** The text is exactly what they said. */ quoted: boolean; who: string | null; at: string | null; state: StoryState }
export interface StoryWord { question_key: string; status: string; speaker: string | null; quote: string | null; summary: string; occurred_at: string | Date }

const STORY: [string, string][] = [["why_change", "What they live with"], ["criteria", "What matters most to them"], ["worth", "What it\u2019s worth to them"], ["why_now", "Why now"]];
const bare = (s: string | null) => s?.replace(/\s*\([^)]*\)\s*$/, "").trim() || null;

/** What the buyer has told us so far. Their own words win, a rep's note comes next, and a gap is shown as a gap. */
export function dealStory(words: StoryWord[]): StoryPart[] {
  const iso = (w: StoryWord) => new Date(w.occurred_at).toISOString();
  return STORY.map(([key, title]) => {
    const mine = words.filter((w) => w.question_key === key).sort((a, b) => iso(b).localeCompare(iso(a)));
    const w = mine.find((x) => x.status === "verified" || x.status === "contradicted") ?? mine.find((x) => x.status === "claimed");
    if (!w) return { key, title, text: null, quoted: false, who: null, at: null, state: "unknown" as const };
    return { key, title, text: agreedPoint(w), quoted: w.status !== "claimed" && !!w.quote, who: bare(w.speaker), at: iso(w), state: w.status === "verified" ? "confirmed" as const : w.status === "claimed" ? "to_confirm" as const : "took_back" as const };
  });
}

export interface SharedStep { text: string; due_date: string | null; status: string; buyer_agreed: boolean }
const SIGNING = /\b(sign(?:s|ed|ing|ature)?|order form|countersign\w*)\b/i;
/** The step where the buyer signs: the last one still to do that says so and has a date. */
export const signingStep = (steps: SharedStep[]): SharedStep | null =>
  steps.filter((s) => s.due_date && s.status !== "done" && SIGNING.test(s.text)).sort((a, b) => b.due_date!.localeCompare(a.due_date!))[0] ?? null;

const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** Our close date against the date in the shared plan. A week either way isn't worth raising. */
export function datesApart(closeDate: string | null, step: SharedStep | null): string | null {
  if (!closeDate || !step?.due_date) return null;
  const days = Math.abs(Date.parse(step.due_date) - Date.parse(closeDate)) / 86_400_000;
  return days <= 7 ? null : `We say ${day(closeDate)}. ${step.buyer_agreed ? "They plan to sign" : "The shared dates say"} ${day(step.due_date)}.`;
}
