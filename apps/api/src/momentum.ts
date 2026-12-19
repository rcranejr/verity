/**
 * Loads what Today v2 and Team pace need from the database and hands it to the pure rules in @verity/core.
 */
import { dayKey, fiscalQuarterOf, median, pipelineRunway, quarterBounds, type Runway } from "@verity/core";
import type { Db } from "@verity/db";

const DAY = 86_400_000;
const WEEKS_OF_HISTORY = 8;

/** Monday 00:00 UTC of the week a moment falls in. */
export const weekStart = (at: Date) => {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
};

/**
 * First meetings per week for one person: the earliest meeting on each deal, meetings not tied to a deal yet
 * (a first conversation usually comes before the deal exists), and meetings booked in a Signal Sprint.
 */
async function firstMeetingsByWeek(db: Db, userId: string, from: Date, to: Date) {
  const meetings = (await db.query<{ occurred_at: Date; first: boolean }>(
    `SELECT a.occurred_at,
            (a.deal_id IS NULL OR a.occurred_at = (SELECT min(b.occurred_at) FROM activities b WHERE b.deal_id = a.deal_id AND b.kind = 'meeting')) AS first
     FROM activities a WHERE a.owner_id = $1 AND a.kind = 'meeting' AND a.occurred_at >= $2 AND a.occurred_at < $3`,
    [userId, from, to])).rows.filter((m) => m.first).map((m) => m.occurred_at);
  const booked = (await db.query<{ created_at: Date }>(
    "SELECT created_at FROM build_block_outcomes WHERE user_id = $1 AND outcome = 'booked' AND created_at >= $2 AND created_at < $3",
    [userId, from, to])).rows.map((b) => b.created_at);
  const counts = new Map<number, number>();
  for (const at of [...meetings, ...booked]) {
    const k = weekStart(new Date(at)).getTime();
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

/** The quarter a first meeting held now will most likely close in. */
export const targetQuarter = (now: Date, fyStartMonth: number, cycleDays: number) => fiscalQuarterOf(new Date(now.getTime() + cycleDays * DAY), fyStartMonth);

/** Next quarter's runway for one person. Null when they have no quota to work back from. */
export async function runwayFor(db: Db, userId: string, now: Date): Promise<(Runway & { quarterLabel: string }) | null> {
  const s = (await db.query<{ fiscal_year_start_month: number; meeting_to_deal_rate: string; sales_cycle_days: number }>(
    "SELECT fiscal_year_start_month, meeting_to_deal_rate, sales_cycle_days FROM tenant_settings")).rows[0]!;
  const cur = fiscalQuarterOf(now, s.fiscal_year_start_month);
  // The quarter today's first meetings will close in, and the last week a first meeting can still close inside it.
  const cycle = s.sales_cycle_days * DAY;
  const next = targetQuarter(now, s.fiscal_year_start_month, s.sales_cycle_days);
  const buildUntil = next.end.getTime() - cycle;
  const quotas = (await db.query<{ fiscal_year: number; fiscal_quarter: number; amount: string }>(
    "SELECT fiscal_year, fiscal_quarter, amount FROM quotas WHERE user_id = $1 AND (fiscal_year, fiscal_quarter) IN (($2, $3), ($4, $5))",
    [userId, next.fiscalYear, next.quarter, cur.fiscalYear, cur.quarter])).rows;
  const q = quotas.find((r) => r.fiscal_year === next.fiscalYear && r.fiscal_quarter === next.quarter) ?? quotas[0];
  if (!q || Number(q.amount) <= 0) return null;

  const yearAgo = quarterBounds(cur.fiscalYear - 1, cur.quarter, s.fiscal_year_start_month);
  const closed = (await db.query<{ won: string | null; total: string | null }>(
    "SELECT sum(amount) FILTER (WHERE is_won) AS won, sum(amount) AS total FROM deals WHERE owner_id = $1 AND is_closed AND close_date >= $2 AND close_date < $3",
    [userId, yearAgo.start, cur.start])).rows[0]!;
  const winRate = closed.total && Number(closed.total) > 0 ? Number(closed.won ?? 0) / Number(closed.total) : null;

  const open = (await db.query<{ id: string; amount: string; close_date: Date | null; backed: boolean }>(
    `SELECT d.id, d.amount, d.close_date,
            EXISTS (SELECT 1 FROM evidence e WHERE e.deal_id = d.id AND e.status = 'verified') AS backed
     FROM deals d WHERE d.owner_id = $1 AND NOT d.is_closed`, [userId])).rows;
  const wins = (await db.query<{ amount: string }>(
    "SELECT amount FROM deals WHERE owner_id = $1 AND is_won AND close_date >= $2 AND close_date < $3", [userId, yearAgo.start, cur.start])).rows;
  const avgDeal = median(wins.map((w) => Number(w.amount))) ?? median(open.map((d) => Number(d.amount)).filter((a) => a > 0));
  const inNext = open.filter((d) => d.close_date && new Date(d.close_date) >= next.start && new Date(d.close_date) < next.end);
  const backed = inNext.filter((d) => d.backed).reduce((a, d) => a + Number(d.amount), 0);
  const unverified = inNext.filter((d) => !d.backed).reduce((a, d) => a + Number(d.amount), 0);

  const thisWeek = weekStart(now);
  const histFrom = new Date(thisWeek.getTime() - WEEKS_OF_HISTORY * 7 * DAY);
  const byWeek = await firstMeetingsByWeek(db, userId, histFrom, new Date(thisWeek.getTime() + 7 * DAY));
  const weekly = Array.from({ length: WEEKS_OF_HISTORY }, (_, i) => byWeek.get(histFrom.getTime() + i * 7 * DAY) ?? 0);

  const touches = (await db.query<{ total: number; landed: number }>(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE kind IN ('call', 'meeting'))::int AS landed
     FROM activities WHERE owner_id = $1 AND occurred_at > $2 AND occurred_at <= $3`,
    [userId, new Date(now.getTime() - 7 * DAY), now])).rows[0]!;

  const r = pipelineRunway({
    nextQuota: Number(q.amount), winRate, avgDeal: avgDeal ?? null, meetingToDeal: Number(s.meeting_to_deal_rate),
    backed, unverified, weeksLeft: Math.ceil((buildUntil - now.getTime()) / (7 * DAY)),
    meetingsThisWeek: byWeek.get(thisWeek.getTime()) ?? 0, weeklyMeetings: weekly,
    touches7d: touches.total, landed7d: touches.landed,
  });
  return { ...r, quarterLabel: `Q${next.quarter} FY${String(next.fiscalYear).slice(-2)}` };
}

/** Working days on which a buyer confirmed something on this person's deals, in their time zone. */
export async function verifiedDays(db: Db, userId: string, now: Date, timeZone: string) {
  const rows = (await db.query<{ occurred_at: Date }>(
    `SELECT e.occurred_at FROM evidence e JOIN deals d ON d.id = e.deal_id
     WHERE d.owner_id = $1 AND e.status = 'verified' AND e.created_by <> 'user' AND e.occurred_at > $2 AND e.occurred_at <= $3`,
    [userId, new Date(now.getTime() - 120 * DAY), now])).rows;
  return [...new Set(rows.map((r) => dayKey(new Date(r.occurred_at), timeZone)))];
}
