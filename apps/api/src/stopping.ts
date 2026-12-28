import { whenToStop, type Intent, type Stop, type Try } from "@verity/core";
import type { Db } from "@verity/db";
import { intentForDeals } from "./intent.js";

/**
 * Open deals where it's time to stop. Tries are our emails and calls and the pages we sent. What the buyer did, or a
 * meeting that took place, starts the count again.
 */
export async function stopsForDeals(db: Db, dealIds: string[], now: Date, intents?: Map<string, Intent>): Promise<Map<string, Stop>> {
  const out = new Map<string, Stop>();
  if (!dealIds.length) return out;
  const intent = intents ?? await intentForDeals(db, dealIds, now);
  const acts = (await db.query<{ deal_id: string; kind: string; occurred_at: Date; from_buyer: boolean | null; buyer: string | null }>(
    "SELECT deal_id, kind, occurred_at, from_buyer, buyer FROM activities WHERE deal_id = ANY($1::uuid[]) AND kind IN ('call', 'email', 'meeting')", [dealIds])).rows;
  const pages = (await db.query<{ deal_id: string; buyer_name: string; emailed_at: Date }>(
    "SELECT deal_id, buyer_name, emailed_at FROM confirm_requests WHERE deal_id = ANY($1::uuid[]) AND emailed_at IS NOT NULL AND passed_by IS NULL", [dealIds])).rows;
  // Proof is older than the two months intent looks back over, so the buyer's last word comes from the evidence too.
  const said = new Map((await db.query<{ deal_id: string; at: Date }>(
    "SELECT deal_id, max(occurred_at) AS at FROM evidence WHERE deal_id = ANY($1::uuid[]) AND status <> 'claimed' AND created_by <> 'user' AND occurred_at <= $2 GROUP BY deal_id", [dealIds, now])).rows.map((r) => [r.deal_id, r.at]));
  for (const id of dealIds) {
    const mine = acts.filter((a) => a.deal_id === id);
    const seen = [intent.get(id)?.last, said.get(id), ...mine.filter((a) => a.from_buyer || a.kind === "meeting").map((a) => a.occurred_at)]
      .filter((d): d is Date | string => !!d).map((d) => new Date(d).toISOString()).filter((d) => d <= now.toISOString()).sort();
    const tries: Try[] = [...mine.filter((a) => a.kind !== "meeting" && !a.from_buyer).map((a) => ({ at: new Date(a.occurred_at).toISOString(), person: a.buyer })),
      ...pages.filter((p) => p.deal_id === id).map((p) => ({ at: new Date(p.emailed_at).toISOString(), person: p.buyer_name }))];
    const stop = whenToStop({ tries, lastBuyer: seen.at(-1) ?? null, meetingAhead: mine.some((a) => a.kind === "meeting" && new Date(a.occurred_at) > now), now });
    if (stop) out.set(id, stop);
  }
  return out;
}
