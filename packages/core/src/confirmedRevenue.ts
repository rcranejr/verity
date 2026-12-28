import type { QuestionKey } from "./dealTruth.js";
import type { GapStatus } from "./today.js";

/**
 * Confirmed Revenue: open dollars where the buyer has said, themselves, what the problem is, what it's worth and who
 * signs. All three or it doesn't count. It's one figure with one definition, used on every screen.
 */
export const CONFIRMED_KEYS: QuestionKey[] = ["why_change", "worth", "decider"];
const NEEDS: Record<string, string> = { why_change: "what the problem is", worth: "what it's worth", decider: "who signs" };

export interface ConfirmedDeal { id: string; name: string; owner: string; amount: number; now: Partial<Record<QuestionKey, GapStatus>>; before: Partial<Record<QuestionKey, GapStatus>> }
export interface ConfirmedRevenue {
  confirmed: number; confirmedDeals: number; open: number; openDeals: number; pct: number;
  /** Change since Monday, on the deals open now. */
  change: number; moved: { id: string; name: string; amount: number; up: boolean }[];
  /** Deals nearest to counting, fewest answers missing first, then the biggest. */
  next: { id: string; name: string; owner: string; amount: number; missing: QuestionKey[]; needs: string }[];
}

const missingOf = (s: ConfirmedDeal["now"]) => CONFIRMED_KEYS.filter((k) => s[k] !== "verified");
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

export function confirmedRevenue(deals: ConfirmedDeal[]): ConfirmedRevenue {
  const sum = (xs: ConfirmedDeal[]) => xs.reduce((a, d) => a + d.amount, 0);
  const yes = deals.filter((d) => !missingOf(d.now).length), was = deals.filter((d) => !missingOf(d.before).length);
  const open = sum(deals), confirmed = sum(yes);
  const moved = [...yes.filter((d) => !was.includes(d)).map((d) => ({ d, up: true })), ...was.filter((d) => !yes.includes(d)).map((d) => ({ d, up: false }))];
  return {
    confirmed, confirmedDeals: yes.length, open, openDeals: deals.length, pct: open ? Math.round((confirmed / open) * 100) : 0,
    change: confirmed - sum(was), moved: moved.map(({ d, up }) => ({ id: d.id, name: d.name, amount: d.amount, up })),
    next: deals.filter((d) => !yes.includes(d)).map((d) => ({ d, missing: missingOf(d.now) })).sort((a, b) => a.missing.length - b.missing.length || b.d.amount - a.d.amount).slice(0, 5)
      .map(({ d, missing }) => ({ id: d.id, name: d.name, owner: d.owner, amount: d.amount, missing, needs: list(missing.map((k) => NEEDS[k]!)) })),
  };
}
