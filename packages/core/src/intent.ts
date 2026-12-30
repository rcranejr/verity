/**
 * Buyer intent: what the buyer does, kept apart from what they say. An action never confirms a fact. It answers a
 * different question: is the buyer still working on this? Rules, no AI.
 */
export type BuyerActionKind = "passed_on" | "new_person" | "asked" | "answered" | "wrote" | "kept_promise" | "read" | "opened";
export interface BuyerAction { kind: BuyerActionKind; who: string; text: string; at: string }

/** Things that take the buyer some effort. Opening a page doesn't. */
const EFFORT: BuyerActionKind[] = ["passed_on", "new_person", "asked", "answered", "wrote", "kept_promise"];
export const INTENT_DAYS = 14;
export type IntentState = "working" | "looking" | "quiet";
export const INTENT_LABELS: Record<IntentState, string> = { working: "Working on it", looking: "Looking at it", quiet: "Quiet" };

export interface Intent { state: IntentState; line: string; people: number; last: string | null; actions: BuyerAction[] }

/** The state of a deal on the buyer's side, from what they did in the last two weeks. */
export function buyerIntent(all: BuyerAction[], now: Date): Intent {
  const sorted = [...all].filter((a) => new Date(a.at) <= now).sort((a, b) => b.at.localeCompare(a.at));
  const recent = sorted.filter((a) => now.getTime() - new Date(a.at).getTime() < INTENT_DAYS * 86_400_000);
  const people = new Set(recent.map((a) => a.who.toLowerCase())).size;
  const effort = recent.filter((a) => EFFORT.includes(a.kind)).length;
  const last = sorted[0]?.at ?? null;
  const days = last ? Math.floor((now.getTime() - new Date(last).getTime()) / 86_400_000) : null;
  const state: IntentState = effort ? "working" : recent.length ? "looking" : "quiet";
  const who = people === 1 ? "One person" : `${people} people`;
  const line = state === "working" ? `${who} on their side did something for this deal in the last two weeks.`
    : state === "looking" ? `${who} looked at what you sent, and nobody has done anything with it yet.`
    : days === null ? "Nobody on their side has done anything Selverity can see yet." : `Nobody on their side has done anything in ${days} days.`;
  return { state, line, people, last, actions: recent.slice(0, 6) };
}
