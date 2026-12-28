import { CONFIRMED_KEYS } from "./confirmedRevenue.js";
import { QUESTION_KEYS, type QuestionKey } from "./dealTruth.js";
import type { GapStatus } from "./today.js";

type Statuses = Partial<Record<QuestionKey, GapStatus>>;
export interface CheckDeal { id: string; name: string; owner: string; amount: number; category: string; now: Statuses }
export type CheckGroup = "confirmed" | "some" | "none";
export interface ForecastCheck {
  total: number; deals: number;
  /** Dollars and deals by how much the buyer has confirmed. "confirmed" is the same rule as Confirmed Revenue. */
  groups: Record<CheckGroup, { amount: number; deals: number; pct: number }>;
  list: { id: string; name: string; owner: string; amount: number; category: string; group: CheckGroup; confirmed: number }[];
}

/** How much of a forecast a buyer has confirmed: the reasons for the deal, something, or nothing at all. */
export function forecastCheck(deals: CheckDeal[]): ForecastCheck {
  const list = deals.map(({ now, ...d }) => {
    const confirmed = QUESTION_KEYS.filter((k) => now[k] === "verified").length;
    return { ...d, confirmed, group: (CONFIRMED_KEYS.every((k) => now[k] === "verified") ? "confirmed" : confirmed ? "some" : "none") as CheckGroup };
  }).sort((a, b) => b.amount - a.amount);
  const total = list.reduce((a, d) => a + d.amount, 0);
  const g = (k: CheckGroup) => { const xs = list.filter((d) => d.group === k), amount = xs.reduce((a, d) => a + d.amount, 0); return { amount, deals: xs.length, pct: total ? Math.round((amount / total) * 100) : 0 }; };
  return { total, deals: list.length, groups: { confirmed: g("confirmed"), some: g("some"), none: g("none") }, list };
}

/** Fewer closed deals than this, or only wins or only losses, says nothing about what predicts a win. */
export const PATTERN_DEALS = 20, PATTERN_EACH = 5;
export interface WinPattern { key: QuestionKey; withRate: number; withDeals: number; withoutRate: number; withoutDeals: number }

/** For each question: how often deals closed as wins with the buyer's confirmation, and without it. Counts, not causes. */
export function winPatterns(closed: { won: boolean; at: Statuses }[]): { ready: boolean; closed: number; needed: number; patterns: WinPattern[] } {
  const won = closed.filter((d) => d.won).length, ready = closed.length >= PATTERN_DEALS && won >= PATTERN_EACH && closed.length - won >= PATTERN_EACH;
  const rate = (xs: typeof closed) => Math.round((xs.filter((d) => d.won).length / xs.length) * 100);
  const patterns = !ready ? [] : QUESTION_KEYS.flatMap((key) => {
    const yes = closed.filter((d) => d.at[key] === "verified"), no = closed.filter((d) => d.at[key] !== "verified");
    return yes.length < PATTERN_EACH || no.length < PATTERN_EACH ? [] : [{ key, withRate: rate(yes), withDeals: yes.length, withoutRate: rate(no), withoutDeals: no.length }];
  }).filter((p) => p.withRate > p.withoutRate).sort((a, b) => (b.withRate - b.withoutRate) - (a.withRate - a.withoutRate));
  return { ready, closed: closed.length, needed: PATTERN_DEALS, patterns };
}
