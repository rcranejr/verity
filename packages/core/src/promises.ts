/** Promises: one sentence, one owner, one date. Late is late whoever made it, and a moved date still shows the first one. */
export type PromiseState = "open" | "due" | "late" | "kept" | "kept_late";
export const PROMISE_LABELS: Record<PromiseState, string> = { open: "Open", due: "Due today", late: "Late", kept: "Kept", kept_late: "Kept late" };

/** Dates are plain YYYY-MM-DD days. */
export function promiseState(p: { due: string; keptOn: string | null }, today: string): PromiseState {
  if (p.keptOn) return p.keptOn <= p.due ? "kept" : "kept_late";
  return p.due < today ? "late" : p.due === today ? "due" : "open";
}

/** How the promises stand, in words: "2 kept on time, 1 late, 1 still open". Every promise counts once, so marking one done always changes the line. */
export function promiseTally(list: { due: string; keptOn: string | null }[], today: string): string {
  const states = list.map((p) => promiseState(p, today)), n = (...s: PromiseState[]) => states.filter((x) => s.includes(x)).length;
  return ([[n("kept"), "kept on time"], [n("kept_late"), "kept late"], [n("late"), "late"], [n("open", "due"), "still open"]] as const)
    .filter(([c]) => c > 0).map(([c, label]) => `${c} ${label}`).join(", ");
}

/** The Friday of this week, or of next week from Friday on. The usual due date for a promise made in a Monday review. */
export function nextFriday(today: string): string {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (((5 - d.getUTCDay() + 7) % 7) || 7));
  return d.toISOString().slice(0, 10);
}
