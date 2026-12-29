import { notePoints, type FitReason, type Misfit, type SpaceStatus } from "@verity/core";
import { audit, type Db, type RequestContext } from "@verity/db";
import type { TouchRow } from "./bets.js";

export interface MapCell {
  unit: string; note: string | null; productId: string | null; product: string; status: SpaceStatus; amount: number; why: string | null; source: { title: string | null; url: string | null } | null; against: string | null; question: string | null;
  setByHand: boolean; typical: number | null; deal: { id: string; name: string; amount: number } | null;
}

/**
 * The account's grid. Once a plan has squares for what it sells, those show, plus anything they own or are buying;
 * until then, whatever was mapped before.
 */
export async function loadSquares(db: Db, accountId: string, profileId: string | null): Promise<MapCell[]> {
  const rows = (await db.query<{ unit: string; note: string | null; product_id: string | null; product: string; status: SpaceStatus; amount: string; origin: string; reasons: FitReason[]; misfit: Misfit | null; use_case: string | null; question: string | null;
    typical: string | null; deal_id: string | null; deal: string | null; deal_amount: string | null; alone: boolean }>(
    `SELECT w.business_unit AS unit, w.unit_note AS note, w.product_id, coalesce(p.name, w.product) AS product, w.status, w.amount, w.origin, w.reasons, w.misfit, w.use_case, coalesce(w.question, p.questions[1]) AS question, p.typical_deal AS typical,
       d.id AS deal_id, d.name AS deal, d.amount AS deal_amount, count(*) FILTER (WHERE d.id IS NOT NULL) OVER (PARTITION BY d.id) = 1 AS alone
     FROM white_space w LEFT JOIN sell_products p ON p.id = w.product_id LEFT JOIN deals d ON d.id = w.deal_id AND NOT d.is_closed
     WHERE w.account_id = $1 AND (w.status IN ('owned', 'in_pipeline') OR w.profile_id IS NOT DISTINCT FROM (SELECT profile_id FROM white_space WHERE account_id = $1 AND profile_id = $2 LIMIT 1))
     ORDER BY p.position NULLS LAST, w.product, w.business_unit`, [accountId, profileId])).rows;
  return rows.map((r) => ({
    unit: r.unit, note: r.note, productId: r.product_id, product: r.product, status: r.status, amount: r.status === "in_pipeline" && r.deal_id && r.alone ? Number(r.deal_amount) : Number(r.amount),
    why: r.use_case ?? r.reasons[0]?.quote ?? null, source: r.reasons[0] ? { title: r.reasons[0].title, url: r.reasons[0].url } : null, against: r.misfit?.quote ?? null, question: r.question, setByHand: r.origin === "rep", typical: r.typical === null ? null : Number(r.typical),
    deal: r.deal_id ? { id: r.deal_id, name: r.deal!, amount: Number(r.deal_amount) } : null,
  }));
}

/** The people on the plan, plus anyone the news about this account names. */
export function withNamed<P extends { name: string }, S extends { person_name: string | null }>(people: P[], signals: S[], make: (s: S) => P): P[] {
  const out = [...people];
  for (const s of signals) if (s.person_name && !out.some((p) => p.name.toLowerCase() === s.person_name!.toLowerCase())) out.push(make(s));
  return out;
}

export interface Place { unit: string; productId: string | null; product: string | null }
/** The product behind a square, by its current name. Null when it isn't something this company sells or has mapped. */
export async function productName(db: Db, p: Pick<Place, "productId" | "product">): Promise<{ name: string; profileId: string | null } | null> {
  if (!p.productId) return p.product ? { name: p.product, profileId: null } : null;
  const r = (await db.query<{ name: string; profile_id: string }>("SELECT name, profile_id FROM sell_products WHERE id = $1", [p.productId])).rows[0];
  return r ? { name: r.name, profileId: r.profile_id } : null;
}
/** Puts an open deal on its square (never over something they already own), so the account, the plan and the deal say the same thing. Set by the rep, so research never undoes it. */
export async function placeDeal(db: Db, tenantId: string, accountId: string, dealId: string, at: Place): Promise<boolean> {
  const p = await productName(db, at);
  if (!p) return false;
  // One deal on one square is worth the deal. A deal across several keeps each square's own size.
  await db.query(
    `INSERT INTO white_space (tenant_id, account_id, business_unit, product, product_id, profile_id, status, amount, origin, deal_id)
     SELECT $1, $2, $3, $4, $5, $6, 'in_pipeline', CASE WHEN EXISTS (SELECT 1 FROM white_space x WHERE x.deal_id = d.id) THEN 0 ELSE d.amount END, 'rep', d.id FROM deals d WHERE d.id = $7 AND d.account_id = $2 AND NOT d.is_closed
     ON CONFLICT (tenant_id, account_id, business_unit, product) DO UPDATE SET status = 'in_pipeline', origin = 'rep', deal_id = EXCLUDED.deal_id, product_id = coalesce(EXCLUDED.product_id, white_space.product_id), profile_id = coalesce(EXCLUDED.profile_id, white_space.profile_id) WHERE white_space.status <> 'owned'`,
    [tenantId, accountId, at.unit, p.name, at.productId, p.profileId, dealId]);
  return true;
}
/** Takes a deal off a square, which is open again. */
export const freeSquare = (db: Db, accountId: string, dealId: string, at: Place) => db.query(
  "UPDATE white_space SET status = 'open', deal_id = NULL WHERE account_id = $1 AND deal_id = $2 AND status = 'in_pipeline' AND business_unit = $3 AND (product_id = $4 OR ($4::uuid IS NULL AND product = $5))", [accountId, dealId, at.unit, at.productId, at.product]);

/** Ties a play to its deal, and the deal to the play's square. With no deal, the square is open again. */
export async function linkDeal(db: Db, ctx: RequestContext, accountId: string, bet: string, dealId: string | null) {
  const b = (await db.query<{ unit: string; product_id: string | null; product_name: string | null; deal_id: string | null }>("SELECT unit, product_id, product_name, deal_id FROM account_bets WHERE id = $1 AND account_id = $2", [bet, accountId])).rows[0];
  if (!b) return;
  const at = b.product_id || b.product_name ? { unit: b.unit, productId: b.product_id, product: b.product_name } : null;
  if (at && b.deal_id && b.deal_id !== dealId) await freeSquare(db, accountId, b.deal_id, at);
  await db.query("UPDATE account_bets SET deal_id = $2 WHERE id = $1", [bet, dealId]);
  if (at && dealId) await placeDeal(db, ctx.tenantId, accountId, dealId, at);
  if (dealId) await saveReplies(db, ctx, bet);
}

/** Copies what the rep heard to the deal, as "To confirm". The buyer confirms it from there. */
export async function saveReplies(db: Db, ctx: RequestContext, bet: string) {
  const rows = (await db.query<TouchRow & { deal_id: string }>(
    "SELECT t.*, b.deal_id FROM bet_touches t JOIN account_bets b ON b.id = t.bet_id JOIN deals d ON d.id = b.deal_id WHERE t.bet_id = $1 AND t.outcome = 'talked' AND NOT t.evidence_saved ORDER BY t.at", [bet])).rows;
  for (const t of rows) {
    for (const p of notePoints(t.note!)) await db.query(
      `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, summary, occurred_at, created_by, created_at)
       VALUES ($1,$2,$3,'claimed','rep_entry',$4,$5,$6,$7,'user',clock_timestamp())`, [ctx.tenantId, t.deal_id, p.questionKey ?? "why_change", `user:${ctx.userId}`, t.person_name, p.summary, t.at]);
    await db.query("UPDATE bet_touches SET evidence_saved = true WHERE id = $1", [t.id]);
    await audit(db, ctx, { actorType: "user", action: "evidence.rep_note", entityType: "deal", entityId: t.deal_id, details: { from: "guide" } });
  }
}
