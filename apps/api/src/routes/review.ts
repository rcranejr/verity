import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { agreedPoint, fiscalQuarterOf, LEADER_ROLES, QUESTIONS, reviewList, type ReviewDealInput } from "@verity/core";
import { audit } from "@verity/db";
import type { InContext } from "../app.js";
import { loadOntology } from "../ontology.js";
import { weekStart } from "../momentum.js";
import { dealsFor, type Person } from "./orgToday.js";

const DAY = 86_400_000;
const LEADS: string[] = LEADER_ROLES;
const label = (k: string) => QUESTIONS.find((q) => q.key === k)?.label ?? k;
const reviewBody = z.object({ week: z.string().date(), outcome: z.enum(["holds", "coach", "move_call"]), note: z.string().trim().max(1000).optional().nullable() });

/**
 * Manager Hub v1: the weekly evidence review. For the leader's team and one week: what buyers confirmed, what they
 * contradicted, each person's week, and the deals worth reviewing, each with the reason and the question to ask.
 */
export const reviewRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  app.get<{ Querystring: { week?: string } }>("/review/week", (req, reply) =>
    inContext(req, async (db) => {
      const at = now();
      const me = (await db.query<{ id: string; role: string; name: string }>("SELECT id, role, name FROM users WHERE id = app_user_id()")).rows[0]!;
      if (!LEADS.includes(me.role)) return reply.code(403).send({ error: "The evidence review is for managers and leaders" });
      const start = new Date(weekStart(at).getTime() - (req.query.week === "last" ? 7 * DAY : 0));
      const end = req.query.week === "last" ? new Date(start.getTime() + 7 * DAY) : at;
      const weekKey = start.toISOString().slice(0, 10);

      const people = (await db.query<Person>(
        "SELECT id, name, role, manager_id FROM users WHERE active AND NOT is_system AND role = 'rep' AND id IN (SELECT app_visible_user_ids()) ORDER BY name")).rows;
      const ids = people.map((p) => p.id);
      const fy = (await db.query<{ m: number }>("SELECT fiscal_year_start_month AS m FROM tenant_settings")).rows[0]?.m ?? 1;
      const journey = (await loadOntology(db)).gates;
      const deals = (await dealsFor(db, ids, fiscalQuarterOf(at, fy), at, journey)).filter((d) => !d.isClosed);
      const dealIds = deals.map((d) => d.id);

      // This week's evidence on the team's deals (any close date), by kind.
      const ev = (await db.query<{ deal_id: string; deal_name: string; owner_id: string; question_key: string; status: string; source_type: string; created_by: string;
        speaker: string | null; quote: string | null; summary: string; occurred_at: Date }>(
        `SELECT e.deal_id, d.name AS deal_name, d.owner_id, e.question_key, e.status, e.source_type, e.created_by, e.speaker, e.quote, e.summary, e.occurred_at
         FROM evidence e JOIN deals d ON d.id = e.deal_id
         WHERE d.owner_id = ANY($1::uuid[]) AND e.occurred_at >= $2 AND e.occurred_at < $3 ORDER BY e.occurred_at DESC`, [ids, start, end])).rows;
      const buyerProof = ev.filter((e) => e.status === "verified" && e.created_by !== "user");
      const contra = ev.filter((e) => e.status === "contradicted");
      const claims = ev.filter((e) => e.status === "claimed");
      const moved = (await db.query<{ user_id: string; worth: string }>(
        "SELECT user_id, sum(worth) AS worth FROM move_outcomes WHERE user_id = ANY($1::uuid[]) AND outcome = 'answered' AND created_at >= $2 AND created_at < $3 GROUP BY user_id",
        [ids, start, end])).rows;

      // Per deal: stale claims and the last buyer word, for the review reasons.
      const facts = dealIds.length ? (await db.query<{ deal_id: string; stale: number; oldest: Date | null; last_buyer: Date | null }>(
        `SELECT d.id AS deal_id,
           (SELECT count(*)::int FROM evidence c WHERE c.deal_id = d.id AND c.status = 'claimed' AND c.occurred_at < $2
              AND NOT EXISTS (SELECT 1 FROM evidence v WHERE v.deal_id = d.id AND v.question_key = c.question_key AND v.status = 'verified')) AS stale,
           (SELECT min(c.occurred_at) FROM evidence c WHERE c.deal_id = d.id AND c.status = 'claimed' AND c.occurred_at < $2
              AND NOT EXISTS (SELECT 1 FROM evidence v WHERE v.deal_id = d.id AND v.question_key = c.question_key AND v.status = 'verified')) AS oldest,
           (SELECT max(v.occurred_at) FROM evidence v WHERE v.deal_id = d.id AND v.status = 'verified' AND v.created_by <> 'user' AND v.occurred_at <= $3) AS last_buyer
         FROM deals d WHERE d.id = ANY($1::uuid[])`, [dealIds, new Date(end.getTime() - 14 * DAY), end])).rows : [];
      const reviews = dealIds.length ? (await db.query<{ deal_id: string; outcome: string; note: string | null; reviewer: string; mine: boolean }>(
        `SELECT r.deal_id, r.outcome, r.note, u.name AS reviewer, r.reviewer_id = app_user_id() AS mine FROM evidence_reviews r JOIN users u ON u.id = r.reviewer_id
         WHERE r.deal_id = ANY($1::uuid[]) AND r.week_start = $2`, [dealIds, weekKey])).rows : [];

      const input: (ReviewDealInput & { ownerId: string; gate: number })[] = deals.map((d) => {
        const f = facts.find((x) => x.deal_id === d.id);
        return { id: d.id, name: d.name, amount: d.amount, call: d.call, evidence: d.evidence, truth: d.truth, ownerId: d.ownerId, gate: d.gate,
          contradictions: contra.filter((e) => e.deal_id === d.id).map((e) => ({ quote: e.quote, summary: e.summary, speaker: e.speaker })),
          staleClaims: f?.stale ?? 0, oldestClaimDays: f?.oldest ? Math.floor((end.getTime() - new Date(f.oldest).getTime()) / DAY) : null,
          daysSinceBuyer: f?.last_buyer ? Math.floor((end.getTime() - new Date(f.last_buyer).getTime()) / DAY) : null,
          verifiedThisWeek: buyerProof.filter((e) => e.deal_id === d.id).length };
      });
      const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "";
      const list = reviewList(input).map(({ deal: d, reasons }) => ({
        dealId: d.id, name: d.name, rep: nameOf(d.ownerId), amount: d.amount, call: d.call, evidence: d.evidence, truth: d.truth,
        gate: journey[Math.min(journey.length, d.gate) - 1]?.label ?? null, reasons,
        reviews: reviews.filter((r) => r.deal_id === d.id).map((r) => ({ outcome: r.outcome, note: r.note, reviewer: r.reviewer, mine: r.mine })),
      }));

      const reps = people.map((p) => ({
        id: p.id, name: p.name,
        confirmed: buyerProof.filter((e) => e.owner_id === p.id).length,
        claims: claims.filter((e) => e.owner_id === p.id && e.source_type === "rep_entry").length,
        contradicted: contra.filter((e) => e.owner_id === p.id).length,
        moved: Number(moved.find((m) => m.user_id === p.id)?.worth ?? 0),
        toReview: list.filter((l) => deals.find((d) => d.id === l.dealId)?.ownerId === p.id).length,
      })).sort((a, b) => b.confirmed - a.confirmed || a.name.localeCompare(b.name));

      return {
        week: { start: weekKey, label: req.query.week === "last" ? "Last week" : "This week", which: req.query.week === "last" ? "last" : "this" },
        totals: { confirmed: buyerProof.length, contradicted: contra.length, claims: claims.filter((e) => e.source_type === "rep_entry").length,
          moved: reps.reduce((a, r) => a + r.moved, 0), toReview: list.length, reviewed: list.filter((l) => l.reviews.some((r) => r.mine)).length },
        proof: buyerProof.slice(0, 8).map((e) => ({ dealId: e.deal_id, deal: e.deal_name, rep: nameOf(e.owner_id), question: label(e.question_key),
          speaker: e.speaker, quote: agreedPoint(e), at: e.occurred_at })),
        contradictions: contra.slice(0, 6).map((e) => ({ dealId: e.deal_id, deal: e.deal_name, rep: nameOf(e.owner_id), question: label(e.question_key),
          speaker: e.speaker, quote: agreedPoint(e), at: e.occurred_at })),
        reps, list,
      };
    }),
  );

  /** Record what the leader decided for a deal this week. Saving again replaces their earlier decision. */
  app.post<{ Params: { id: string } }>("/review/deals/:id", (req, reply) =>
    inContext(req, async (db) => {
      const b = reviewBody.safeParse(req.body);
      if (!b.success || !z.string().uuid().safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid review" });
      const role = (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role;
      if (!LEADS.includes(role)) return reply.code(403).send({ error: "The evidence review is for managers and leaders" });
      const deal = (await db.query("SELECT id FROM deals WHERE id = $1", [req.params.id])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      await db.query(
        `INSERT INTO evidence_reviews (tenant_id, deal_id, reviewer_id, week_start, outcome, note, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (deal_id, reviewer_id, week_start) DO UPDATE SET outcome = EXCLUDED.outcome, note = EXCLUDED.note, created_at = EXCLUDED.created_at`,
        [req.ctx.tenantId, deal.id, req.ctx.userId, b.data.week, b.data.outcome, b.data.note || null, now()]);
      await audit(db, req.ctx, { actorType: "user", action: "review.deal", entityType: "deal", entityId: deal.id, details: { outcome: b.data.outcome } });
      return { ok: true };
    }),
  );

  /** The latest leader review of a deal, for its Deal Room. */
  app.get<{ Params: { id: string } }>("/deals/:id/reviews", (req, reply) =>
    inContext(req, async (db) => {
      if (!z.string().uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: "Deal not found" });
      return (await db.query(
        `SELECT r.outcome, r.note, r.week_start::text AS "week", u.name AS reviewer, r.created_at AS "at" FROM evidence_reviews r JOIN users u ON u.id = r.reviewer_id
         WHERE r.deal_id = $1 ORDER BY r.created_at DESC LIMIT 3`, [req.params.id])).rows;
    }),
  );
};
