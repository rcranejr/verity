import { agreedPoint, buyerPath, buyerPeople, type BuyerPerson, type GapStatus, type PathState, type PathWord } from "@verity/core";
import type { Db } from "@verity/db";

export interface DealForPath { id: string; accountId: string | null; statuses: Partial<Record<string, GapStatus>>; isClosed: boolean; isWon: boolean }

/** Where the buyer is on each deal, and what matters most to each person there. Only deals the user may see have any rows. */
export async function pathsForDeals(db: Db, deals: DealForPath[]): Promise<Map<string, { path: PathState; people: BuyerPerson[] }>> {
  if (!deals.length) return new Map();
  const ids = deals.map((d) => d.id), accounts = deals.map((d) => d.accountId).filter((x): x is string => !!x);
  const words = (await db.query<{ deal_id: string; speaker: string | null; question_key: string; status: string; quote: string | null; summary: string; occurred_at: Date }>(
    "SELECT deal_id, speaker, question_key, status, quote, summary, occurred_at FROM evidence WHERE deal_id = ANY($1::uuid[]) AND speaker IS NOT NULL", [ids])).rows;
  const known = (await db.query<{ account_id: string; name: string; title: string | null }>(
    "SELECT p.account_id, s.name, s.title FROM plan_stakeholders s JOIN account_plans p ON p.id = s.plan_id WHERE p.account_id = ANY($1::uuid[]) ORDER BY s.name", [accounts])).rows;
  const tech = (await db.query<{ deal_id: string; status: GapStatus }>("SELECT deal_id, status FROM tech_win_items WHERE deal_id = ANY($1::uuid[])", [ids])).rows;
  return new Map(deals.map((d) => [d.id, {
    path: buyerPath({ statuses: d.statuses, technical: tech.filter((t) => t.deal_id === d.id).map((t) => t.status), isClosed: d.isClosed, isWon: d.isWon }),
    people: buyerPeople(
      words.filter((w) => w.deal_id === d.id).map((w): PathWord => ({ speaker: w.speaker, questionKey: w.question_key, status: w.status, text: agreedPoint(w), quoted: !!w.quote, at: new Date(w.occurred_at).toISOString() })),
      known.filter((k) => k.account_id === d.accountId)),
  }]));
}
