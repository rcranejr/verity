/** Promises: one sentence, one owner, one date. Late is late whoever made it, and a moved date still shows the first one. */
export type PromiseState = "open" | "due" | "late" | "kept" | "kept_late";
export const PROMISE_LABELS: Record<PromiseState, string> = { open: "Open", due: "Due today", late: "Late", kept: "Kept", kept_late: "Kept late" };

/** Dates are plain YYYY-MM-DD days. */
export function promiseState(p: { due: string; keptOn: string | null }, today: string): PromiseState {
  if (p.keptOn) return p.keptOn <= p.due ? "kept" : "kept_late";
  return p.due < today ? "late" : p.due === today ? "due" : "open";
}

/** How someone is doing on their word: of the promises that came due, how many were kept on time. */
export function keptRecord(list: { due: string; keptOn: string | null }[], today: string): { kept: number; due: number } {
  const states = list.map((p) => promiseState(p, today)).filter((s) => s !== "open" && s !== "due");
  return { kept: states.filter((s) => s === "kept").length, due: states.length };
}

/** The Friday of this week, or of next week from Friday on. The usual due date for a promise made in a Monday review. */
export function nextFriday(today: string): string {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (((5 - d.getUTCDay() + 7) % 7) || 7));
  return d.toISOString().slice(0, 10);
}
