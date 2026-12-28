import { buyerIntent, type BuyerAction, type Intent } from "@verity/core";
import type { Db } from "@verity/db";

const DAY = 86_400_000;
/** "Dana Ortiz (VP Ops)" and "Dana Ortiz" are one person. */
const person = (s: string) => s.replace(/\s*\([^)]*\)\s*$/, "").trim();

/**
 * What buyers did on each deal lately, from what Selverity already sees: visits to their page from their own mailbox,
 * passing it on, answering, reading or asking on the proposal, writing to us, and someone new joining a conversation.
 */
export async function intentForDeals(db: Db, dealIds: string[], now: Date): Promise<Map<string, Intent>> {
  const by = new Map<string, BuyerAction[]>(dealIds.map((id) => [id, []]));
  if (!dealIds.length) return new Map();
  const add = (deal: string, kind: BuyerAction["kind"], who: string, text: string, at: Date) => by.get(deal)?.push({ kind, who: person(who), text, at: new Date(at).toISOString() });
  const since = new Date(now.getTime() - 60 * DAY);

  for (const r of (await db.query<{ deal_id: string; buyer_name: string; opens: number; last_seen_at: Date | null; checked_at: Date | null; passed_from: string | null; emailed_at: Date | null }>(
    `SELECT r.deal_id, r.buyer_name, r.opens, r.last_seen_at, r.checked_at, r.emailed_at, p.buyer_name AS passed_from FROM confirm_requests r LEFT JOIN confirm_requests p ON p.id = r.passed_by
     WHERE r.deal_id = ANY($1::uuid[]) AND r.created_at > $2`, [dealIds, since])).rows) {
    if (r.passed_from && r.emailed_at) add(r.deal_id, "passed_on", r.passed_from, `${r.passed_from} passed what you agreed to ${r.buyer_name}`, r.emailed_at);
    if (r.checked_at) add(r.deal_id, "answered", r.buyer_name, `${r.buyer_name} answered what you sent`, r.checked_at);
    else if (r.last_seen_at) add(r.deal_id, "opened", r.buyer_name, `${r.buyer_name} opened what you agreed${r.opens > 1 ? ` ${r.opens} times` : ""}`, r.last_seen_at);
  }

  for (const p of (await db.query<{ deal_id: string; buyer_name: string; text: string; kept_at: Date }>(
    "SELECT deal_id, buyer_name, text, kept_at FROM promises WHERE deal_id = ANY($1::uuid[]) AND kept_by = 'buyer' AND kept_at > $2", [dealIds, since])).rows)
    add(p.deal_id, "kept_promise", p.buyer_name, `${p.buyer_name} did what they promised: ${p.text}`, p.kept_at);

  const seen = new Set<string>();
  for (const e of (await db.query<{ deal_id: string; name: string; kind: string; section: string | null; note: string | null; at: Date }>(
    `SELECT p.deal_id, r.name, e.kind, e.section, e.note, e.at FROM proposal_events e JOIN proposal_recipients r ON r.id = e.recipient_id JOIN proposal_versions v ON v.id = e.version_id
     JOIN proposals p ON p.id = v.proposal_id WHERE p.deal_id = ANY($1::uuid[]) AND e.at > $2 AND e.kind IN ('open', 'section', 'question', 'share') ORDER BY e.at DESC`, [dealIds, since])).rows) {
    // One line per person and kind of thing, the latest.
    const key = `${e.deal_id}|${e.name}|${e.kind === "section" ? `section:${e.section}` : e.kind}`;
    if (seen.has(key) || (e.kind === "section" && !["value", "pricing"].includes(e.section ?? ""))) continue;
    seen.add(key);
    if (e.kind === "share") add(e.deal_id, "passed_on", e.name, `${e.name} passed the proposal to ${e.note ?? "a colleague"}`, e.at);
    else if (e.kind === "question") add(e.deal_id, "asked", e.name, `${e.name} asked a question on the proposal`, e.at);
    else if (e.kind === "section") add(e.deal_id, "read", e.name, `${e.name} read the proposal's ${e.section} page`, e.at);
    else add(e.deal_id, "opened", e.name, `${e.name} opened the proposal`, e.at);
  }

  // Someone new on a call or an email, once others have already spoken, and buyers writing to us.
  for (const s of (await db.query<{ deal_id: string; speaker: string; first_at: Date; deal_first: Date; wrote_at: Date | null }>(
    `SELECT deal_id, speaker, min(occurred_at) AS first_at, min(min(occurred_at)) OVER (PARTITION BY deal_id) AS deal_first, max(occurred_at) FILTER (WHERE source_type = 'email') AS wrote_at
     FROM evidence WHERE deal_id = ANY($1::uuid[]) AND speaker IS NOT NULL AND source_type IN ('call', 'meeting', 'email') GROUP BY deal_id, speaker`, [dealIds])).rows) {
    if (new Date(s.first_at) > since && new Date(s.first_at).getTime() - new Date(s.deal_first).getTime() > DAY) add(s.deal_id, "new_person", s.speaker, `${person(s.speaker)} joined the conversation`, s.first_at);
    else if (s.wrote_at && new Date(s.wrote_at) > since) add(s.deal_id, "wrote", s.speaker, `${person(s.speaker)} wrote to you`, s.wrote_at);
  }
  for (const a of (await db.query<{ deal_id: string; buyer: string; at: Date }>(
    "SELECT deal_id, buyer, max(occurred_at) AS at FROM activities WHERE deal_id = ANY($1::uuid[]) AND from_buyer AND buyer IS NOT NULL AND occurred_at > $2 GROUP BY deal_id, buyer", [dealIds, since])).rows)
    if (!by.get(a.deal_id)?.some((x) => x.who.toLowerCase() === a.buyer && x.at >= new Date(a.at).toISOString())) add(a.deal_id, "wrote", a.buyer, `${a.buyer} wrote to you`, a.at);
  return new Map([...by].map(([id, actions]) => [id, buyerIntent(actions, now)]));
}
