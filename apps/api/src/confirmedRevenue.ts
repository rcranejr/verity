import { computeTruthScore, confirmedRevenue, type ConfirmedDeal, type EvidenceItem, type QuestionKey } from "@verity/core";
import type { Db } from "@verity/db";
import { loadWeights } from "./dealTruth.js";
import { weekStart } from "./momentum.js";

/** Confirmed Revenue for one person's open deals, or everything they can see. Every screen that shows it reads it from here. */
export async function confirmedRevenueFor(db: Db, scope: "mine" | "team" | { ownerId: string }, at: Date) {
  const owner = typeof scope === "object" ? scope.ownerId : null;
  const deals = (await db.query<{ id: string; name: string; amount: string; owner: string }>(
    `SELECT d.id, d.name, d.amount, u.name AS owner FROM deals d JOIN users u ON u.id = d.owner_id
     WHERE NOT d.is_closed AND ($1 = 'team' OR ($1 = 'mine' AND d.owner_id = app_user_id()) OR d.owner_id = $2::uuid)`, [owner ? "one" : scope, owner])).rows;
  const weights = await loadWeights(db);
  const ev = (await db.query<{ deal_id: string; question_key: QuestionKey; status: EvidenceItem["status"]; occurred_at: Date }>(
    "SELECT deal_id, question_key, status, occurred_at FROM evidence WHERE deal_id = ANY($1::uuid[])", [deals.map((d) => d.id)])).rows;
  const monday = weekStart(at);
  const read = (items: typeof ev, when: Date) => Object.fromEntries(computeTruthScore(items.map((e) => ({ questionKey: e.question_key, status: e.status, occurredAt: e.occurred_at })), weights, when)
    .questions.map((q) => [q.key, q.status])) as ConfirmedDeal["now"];
  return confirmedRevenue(deals.map((d) => {
    const mine = ev.filter((e) => e.deal_id === d.id);
    return { id: d.id, name: d.name, owner: d.owner, amount: Number(d.amount), now: read(mine, at), before: read(mine.filter((e) => new Date(e.occurred_at) < monday), monday) };
  }));
}
