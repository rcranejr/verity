import {
  accountMove, aheadOf, betLabel, betStage, inferMotion, outreach,
  type Against, type Backed, type BetStage, type Motion, type QuestionKey, type Touch,
} from "@verity/core";
import type { Db } from "@verity/db";

export interface TouchRow {
  id: string; kind: "sent" | "warm" | "replied"; outcome: "talked" | "referred" | "no" | null; person_name: string | null; referred_to: string | null; note: string | null;
  reading: { topic: QuestionKey; headline: string; changes: string[]; question: string; why: string } | null; evidence_saved: boolean; created_by: string | null; at: Date;
}
export interface StoredApproach {
  people: { name: string; title: string | null; why: string }[]; opener: string; whyOpener: string; avoid: string[]; followUps: { share?: string; second?: string; change?: string };
}
interface BetRow {
  id: string; account_id: string; unit: string; product_id: string | null; statement: string; why_now: Backed | null; reasons: Backed[]; against: Against[];
  approach: StoredApproach | null; origin: "ai" | "rep"; deal_id: string | null;
  product_name: string | null; amount: number | null; target_date: string | null; created_at: Date;
}
interface DealRow { id: string; account_id: string; name: string; amount: number; close_date: Date | null; owner_id: string }
interface EvidenceRow { deal_id: string; question_key: QuestionKey; status: "verified" | "claimed" | "contradicted"; source_type: string; speaker: string | null; quote: string | null; summary: string; occurred_at: Date }

export interface Bet extends BetRow { deal: DealRow | null; touches: TouchRow[]; evidence: EvidenceRow[]; stage: BetStage; verified: Set<QuestionKey>; contradicted: boolean; person: string | null }
export interface AccountBets {
  motion: Motion; researched: boolean; parkedAt: Date | null; news: { text: string; at: Date } | null;
  bets: Bet[]; current: Bet | null; chosenId: string | null; touches: TouchRow[]; openDeals: DealRow[]; move: ReturnType<typeof accountMove>;
}

const byAccount = <T extends { account_id: string }>(rows: T[]) => { const m = new Map<string, T[]>(); for (const r of rows) m.set(r.account_id, [...(m.get(r.account_id) ?? []), r]); return m; };
export const asTouch = (t: TouchRow): Touch => ({ kind: t.kind, outcome: t.outcome, person: t.person_name, at: new Date(t.at) });

/** Who to write to or speak with next about a bet. */
function personFor(b: { touches: TouchRow[]; approach: StoredApproach | null; evidence: EvidenceRow[] }, stage: BetStage, now: Date): string | null {
  const last = b.touches[b.touches.length - 1];
  const referral = [...b.touches].reverse().find((t) => t.referred_to);
  if (stage !== "hunch") return [...b.touches].reverse().find((t) => t.kind === "replied")?.person_name ?? [...b.evidence].reverse().find((e) => e.speaker && e.source_type !== "rep_entry")?.speaker ?? null;
  if (referral && !b.touches.some((t) => t.kind === "sent" && t.at > referral.at)) return referral.referred_to;
  const wrote = new Set(b.touches.filter((t) => t.kind === "sent").map((t) => t.person_name?.toLowerCase()));
  const step = outreach(b.touches.map(asTouch), now).step;
  if (step === "first" || step === "second") return b.approach?.people.find((p) => !wrote.has(p.name.toLowerCase()))?.name ?? null;
  return [...b.touches].reverse().find((t) => t.kind === "sent")?.person_name ?? last?.person_name ?? null;
}

/**
 * The bets on each account, how far each has got, and the account's next move. An open deal nobody has made a bet of
 * shows as one, because that's what it is, and is saved as a bet the first time something is recorded on it.
 */
export async function loadBets(db: Db, ids: string[], now: Date): Promise<Map<string, AccountBets>> {
  const [accounts, plans, bets, touches, deals, researched, signals, customers] = await Promise.all([
    db.query<{ account_id: string; name: string }>("SELECT id AS account_id, name FROM accounts WHERE id = ANY($1::uuid[])", [ids]),
    db.query<{ account_id: string; motion: Motion | null; chosen_bet_id: string | null; parked_at: Date | null }>("SELECT account_id, motion, chosen_bet_id, parked_at FROM account_plans WHERE account_id = ANY($1::uuid[])", [ids]),
    db.query<BetRow>("SELECT id, account_id, unit, product_id, product_name, statement, why_now, reasons, against, approach, origin, deal_id, amount::float8 AS amount, target_date::text AS target_date, created_at FROM account_bets WHERE account_id = ANY($1::uuid[]) AND dropped_at IS NULL ORDER BY created_at", [ids]),
    db.query<TouchRow & { account_id: string; bet_id: string }>("SELECT * FROM bet_touches WHERE account_id = ANY($1::uuid[]) ORDER BY at, id", [ids]),
    db.query<Omit<DealRow, "amount"> & { amount: string }>("SELECT id, account_id, name, amount, close_date, owner_id FROM deals WHERE account_id = ANY($1::uuid[]) AND NOT is_closed ORDER BY amount DESC", [ids]),
    db.query<{ account_id: string }>("SELECT DISTINCT account_id FROM account_research WHERE account_id = ANY($1::uuid[])", [ids]),
    db.query<{ account_id: string; headline: string; occurred_at: Date }>("SELECT DISTINCT ON (account_id) account_id, headline, occurred_at FROM account_signals WHERE account_id = ANY($1::uuid[]) AND dismissed_by IS NULL AND occurred_at <= $2 ORDER BY account_id, occurred_at DESC", [ids, now]),
    db.query<{ account_id: string; won: number; owned: number; customer: boolean }>(
      `SELECT a.id AS account_id, (SELECT count(*)::int FROM deals d WHERE d.account_id = a.id AND d.is_won) AS won, (SELECT count(*)::int FROM white_space w WHERE w.account_id = a.id AND w.status = 'owned') AS owned,
         EXISTS (SELECT 1 FROM customer_profiles c WHERE c.account_id = a.id) AS customer FROM accounts a WHERE a.id = ANY($1::uuid[])`, [ids]),
  ]);
  const dealRows: DealRow[] = deals.rows.map((d) => ({ ...d, amount: Number(d.amount) }));
  const linked = bets.rows.flatMap((b) => (b.deal_id ? [b.deal_id] : []));
  const evidence = (await db.query<EvidenceRow>("SELECT deal_id, question_key, status, source_type, speaker, quote, summary, occurred_at FROM evidence WHERE deal_id = ANY($1::uuid[]) ORDER BY occurred_at, created_at",
    [[...new Set([...dealRows.map((d) => d.id), ...linked])]])).rows;
  const [planOf, betsOf, touchesOf, dealsOf, signalOf, customerOf] = [byAccount(plans.rows), byAccount(bets.rows), byAccount(touches.rows), byAccount(dealRows), byAccount(signals.rows), byAccount(customers.rows)];
  const done = new Set(researched.rows.map((r) => r.account_id));

  return new Map(accounts.rows.map(({ account_id: id, name }) => {
    const plan = planOf.get(id)?.[0], mine = touchesOf.get(id) ?? [], open = dealsOf.get(id) ?? [], stored = betsOf.get(id) ?? [];
    const c = customerOf.get(id)?.[0];
    const motion = plan?.motion ?? inferMotion({ wonDeals: c?.won ?? 0, owned: c?.owned ?? 0, isCustomer: !!c?.customer });
    const own = open.filter((d) => !stored.some((b) => b.deal_id === d.id)).map((d): BetRow => ({
      id: `deal:${d.id}`, account_id: id, unit: d.name, product_id: null, statement: "You already have an open deal here.", why_now: null, reasons: [], against: [], approach: null, origin: "rep", deal_id: d.id, product_name: null, amount: null, target_date: null, created_at: now }));
    const all = [...stored, ...own].map((b): Bet => {
      const said = evidence.filter((e) => e.deal_id === b.deal_id), t = mine.filter((x) => x.bet_id === b.id);
      // The latest word on each question wins, so something taken back isn't confirmed any more.
      const latest = new Map(said.filter((e) => e.status !== "claimed").map((e) => [e.question_key, e.status]));
      const verified = new Set([...latest].filter(([, s]) => s === "verified").map(([k]) => k));
      const stage = betStage({ talked: t.some((x) => x.kind === "replied" && x.outcome === "talked"), buyerSpoke: said.some((e) => !["rep_entry", "crm_field"].includes(e.source_type)), problemConfirmed: verified.has("why_change") });
      const x = { ...b, touches: t, evidence: said };
      return { ...x, deal: open.find((d) => d.id === b.deal_id) ?? null, stage, verified, contradicted: [...latest.values()].includes("contradicted"), person: personFor(x, stage, now) };
    });
    const chosen = all.find((b) => b.id === plan?.chosen_bet_id) ?? null;
    // Nothing chosen yet: work on the biggest open deal, if there is one.
    const current = chosen ?? all.filter((b) => b.deal).sort((a, b) => b.deal!.amount - a.deal!.amount)[0] ?? null;
    const s = signalOf.get(id)?.[0], news = s ? { text: s.headline, at: new Date(s.occurred_at) } : null;
    const parkedAt = plan?.parked_at ? new Date(plan.parked_at) : null;
    const spoke = current?.evidence.filter((e) => e.source_type !== "rep_entry" && e.source_type !== "crm_field").map((e) => new Date(e.occurred_at).getTime()) ?? [];
    const replies = current?.touches.filter((t) => t.kind === "replied").map((t) => new Date(t.at).getTime()) ?? [];
    const heardAt = Math.max(0, ...spoke, ...replies);
    const move = accountMove({
      name, motion, researched: done.has(id), bets: stored.length, parkedAt, news, touches: mine.map(asTouch),
      bet: current && { unit: current.unit, stage: current.stage, touches: current.touches.map(asTouch), person: current.person, next: aheadOf(current.verified).next, contradicted: current.contradicted,
        hasDeal: !!current.deal, closeDate: current.deal?.close_date ? new Date(current.deal.close_date) : null, lastBuyerAt: heardAt ? new Date(heardAt) : null },
    }, now);
    return [id, { motion, researched: done.has(id), parkedAt, news, bets: all, current, chosenId: chosen?.id ?? null, touches: mine, openDeals: open, move }];
  }));
}

export const labelOf = (b: Bet) => betLabel({ whyNow: b.why_now, reasons: b.reasons, against: b.against });
