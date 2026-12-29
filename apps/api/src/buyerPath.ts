import { agreedPoint, buyerNow, buyerPath, buyerPeople, sidesApart, type BuyerPerson, type GapStatus, type PathState, type PathWord } from "@verity/core";
import type { Db } from "@verity/db";
import { loadWeights, truthForDeals } from "./dealTruth.js";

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

/** The sales stages a deal can be open in, in order. */
export async function openStages(db: Db): Promise<{ key: string; label: string }[]> {
  return ((await db.query<{ stages: { key: string; label: string }[] }>("SELECT stages FROM tenant_settings WHERE tenant_id = app_tenant_id()")).rows[0]?.stages ?? [])
    .filter((s) => !s.key.startsWith("closed")).map((s) => ({ key: s.key, label: s.label }));
}
/** A close date the way it's shown beside a call: "Dec 27". */
export const closeLabelOf = (date: string | null) => (date ? new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : null);

/** Every open deal in view, with the question its buyer is on. Anything that went backwards comes first, then the biggest. */
export async function buyersNow(db: Db, team: boolean, at: Date) {
  const deals = (await db.query<{ id: string; name: string; amount: string; account_id: string | null; owner: string; mine: boolean; stage: string; rep_category: string | null; close_date: string | null }>(
    `SELECT d.id, d.name, d.amount, d.stage, d.rep_category, d.close_date::text AS close_date, d.account_id, u.name AS owner, d.owner_id = app_user_id() AS mine FROM deals d JOIN users u ON u.id = d.owner_id
     WHERE NOT d.is_closed AND d.let_go_at IS NULL AND ($1 OR d.owner_id = app_user_id())`, [team])).rows;
  const truth = await truthForDeals(db, deals.map((d) => d.id), await loadWeights(db), at);
  const paths = await pathsForDeals(db, deals.map((d) => ({ id: d.id, accountId: d.account_id, isClosed: false, isWon: false, statuses: Object.fromEntries(truth.get(d.id)!.questions.map((q) => [q.key, q.status])) })));
  const stages = await openStages(db);
  return deals.map((d) => { const b = buyerNow(paths.get(d.id)!)!; return { dealId: d.id, deal: d.name, amount: Number(d.amount), owner: d.owner, mine: d.mine, ...b, apart: sidesApart({ call: d.rep_category, stage: d.stage, stages, closeLabel: closeLabelOf(d.close_date) }, b) }; })
    .sort((a, b) => Number(b.changed) - Number(a.changed) || b.amount - a.amount);
}
