/** When to stop on a deal. A clean stop is a good result: it gives the week back to deals whose buyer is working on them. */
export const STOP_TRIES = 5, STOP_PEOPLE = 2, STOP_DAYS = 21;

export interface Try { at: string; /** The buyer it went to, when we know. */ person: string | null }
export interface Stop { advice: "let_go" | "one_more_person"; tries: number; people: number; days: number; line: string }

/**
 * Five tries to at least two people with nothing back for three weeks is enough. When every try went to the same
 * person, trying someone else comes first. Nothing is said while a meeting is booked.
 */
export function whenToStop(x: { tries: Try[]; /** The buyer's last action or meeting. */ lastBuyer: string | null; meetingAhead: boolean; now: Date }): Stop | null {
  if (x.meetingAhead) return null;
  const since = x.tries.filter((t) => new Date(t.at) <= x.now && (!x.lastBuyer || t.at > x.lastBuyer)).sort((a, b) => a.at.localeCompare(b.at));
  if (since.length < STOP_TRIES) return null;
  const days = Math.floor((x.now.getTime() - new Date(x.lastBuyer ?? since[0]!.at).getTime()) / 86_400_000);
  if (days < STOP_DAYS) return null;
  const known = new Set(since.map((t) => t.person?.trim().toLowerCase()).filter(Boolean)).size;
  const one = known === 1 && since.every((t) => t.person);
  const quiet = x.lastBuyer ? `no sign of the buyer in ${days} days` : "no reply yet";
  return { advice: one && STOP_PEOPLE > 1 ? "one_more_person" : "let_go", tries: since.length, people: known, days,
    line: one ? `${since.length} tries, all to one person, and ${quiet}. Try one more person before you stop.`
      : `${since.length} tries${known > 1 ? ` to ${known} people` : ""}, and ${quiet}. Let this one go for now.` };
}
