import type { FastifyPluginAsync } from "fastify";
import { buyerNow, sidesApart, DEFAULT_ASKS, QUESTIONS, evidenceCategory, type QuestionKey } from "@verity/core";
import type { Db } from "@verity/db";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { confirmedRevenueFor } from "../confirmedRevenue.js";
import { buildCockpit } from "./cockpit.js";
import { buyersNow, closeLabelOf, openStages, pathsForDeals } from "../buyerPath.js";

const DAY = 86_400_000;
const short = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const first = (s: string) => s.split(" ")[0]!;

/** Where an account sits: Press (known, moving), Protect (known, going quiet), Build (moving, little known), Park. */
export function accountZone(truth: number, momentum: number): "press" | "protect" | "build" | "park" {
  if (truth >= 50) return momentum >= 0 ? "press" : "protect";
  return momentum >= 3 ? "build" : "park";
}

/** Every company's open deals, biggest first, each with our stage and the question its buyer may be on. */
export async function openDealsOf(db: Db, accountIds: string[], at: Date) {
  const rows = (await db.query<{ id: string; name: string; amount: string; stage: string; account_id: string }>(
    "SELECT id, name, amount, stage, account_id FROM deals WHERE NOT is_closed AND account_id = ANY($1::uuid[]) ORDER BY amount DESC, name", [accountIds])).rows;
  const truth = await truthForDeals(db, rows.map((r) => r.id), await loadWeights(db), at), stages = await openStages(db);
  const paths = await pathsForDeals(db, rows.map((r) => ({ id: r.id, accountId: r.account_id, isClosed: false, isWon: false, statuses: Object.fromEntries(truth.get(r.id)!.questions.map((q) => [q.key, q.status])) })));
  const out = new Map<string, { id: string; name: string; amount: number; stageLabel: string; question: string }[]>();
  for (const r of rows) out.set(r.account_id, [...(out.get(r.account_id) ?? []), { id: r.id, name: r.name, amount: Number(r.amount), stageLabel: stages.find((s) => s.key === r.stage)?.label ?? r.stage, question: buyerNow(paths.get(r.id)!)!.question }]);
  return out;
}

const quarterEnd = (at: Date) => new Date(Date.UTC(at.getUTCFullYear(), Math.floor(at.getUTCMonth() / 3) * 3 + 3, 0));

export const homeRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  const isLead = async (db: Db) => (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role !== "rep";

  /** Confirmed Revenue: one figure, read by every screen that shows it. */
  app.get<{ Querystring: { scope?: string } }>("/home/confirmed", (req) =>
    inContext(req, async (db) => {
      const team = req.query.scope === "team" && (await isLead(db));
      return { scope: team ? "team" : "mine", ...(await confirmedRevenueFor(db, team ? "team" : "mine", now())) };
    }),
  );

  /** Who is buying, and what they're asking themselves right now. Leaders see their team's buyers. */
  app.get("/home/buyers", (req) =>
    inContext(req, async (db) => {
      const team = await isLead(db), all = await buyersNow(db, team, now());
      return { team, count: all.length, buyers: all.slice(0, 5) };
    }),
  );

  /** The accounts landing page: how the territory is moving, the map, what moved this week, and the list by what to do. */
  app.get<{ Querystring: { scope?: string } }>("/home/accounts", (req) =>
    inContext(req, async (db) => {
      const at = now();
      const lead = await isLead(db);
      const scope = lead && req.query.scope !== "mine" ? "all" : "mine";
      const ids = (await db.query<{ id: string; owner_name: string | null; mine: boolean }>(
        `SELECT a.id, u.name AS owner_name, a.owner_id = app_user_id() AS mine FROM accounts a LEFT JOIN users u ON u.id = a.owner_id
         WHERE $1 = 'all' OR a.owner_id = app_user_id() OR EXISTS (SELECT 1 FROM deals d WHERE d.account_id = a.id AND d.owner_id = app_user_id())`, [scope])).rows;
      interface Row { id: string; name: string; owner: string | null; truth: number; momentum: number; zone: ReturnType<typeof accountZone>; quietDays: number | null; customer: boolean;
        trend: number[]; whiteSpace: number; openAmount: number; voices: number; gap: string | null; next: string; deals: { id: string; name: string; amount: number; stageLabel: string; question: string }[] }
      const accounts: Row[] = [];
      const openDeals = await openDealsOf(db, ids.map((r) => r.id), at);
      for (const r of ids) {
        const c = await buildCockpit(db, r.id, at);
        if (!c) continue;
        const act = (await db.query<{ last: Date | null; voices: number; customer: boolean }>(
          `SELECT greatest((SELECT max(occurred_at) FROM evidence WHERE deal_id IN (SELECT id FROM deals WHERE account_id = $1) AND source_type <> 'rep_entry'),
                           (SELECT max(occurred_at) FROM activities WHERE deal_id IN (SELECT id FROM deals WHERE account_id = $1) AND occurred_at <= $2)) AS last,
                  (SELECT count(DISTINCT lower(speaker))::int FROM evidence WHERE deal_id IN (SELECT id FROM deals WHERE account_id = $1) AND speaker IS NOT NULL AND source_type <> 'rep_entry') AS voices,
                  EXISTS (SELECT 1 FROM deals WHERE account_id = $1 AND is_won) AS customer,
                  (SELECT count(*)::int FROM account_signals WHERE account_id = $1 AND dismissed_by IS NULL AND occurred_at > $3) AS signals`, [r.id, at, new Date(at.getTime() - 14 * DAY)])).rows[0]! as { last: Date | null; voices: number; customer: boolean; signals: number };
        // An account with no plan yet takes its truth from its biggest open deal.
        const main = c.deal ? (await truthForDeals(db, [c.deal.id], await loadWeights(db), at)).get(c.deal.id)!.score : 0;
        const truthNow = Math.max(c.cockpit.truth, main);
        const quiet = act.last ? Math.floor((at.getTime() - new Date(act.last).getTime()) / DAY) : null;
        // Momentum: proof gained in 4 weeks, plus fresh outside signals. An account quiet for 2+ weeks counts as losing ground.
        const gained = Math.min(20, c.cockpit.gained4w) + Math.min(9, act.signals * 3);
        const momentum = quiet !== null && quiet >= 14 && gained <= 0 ? -Math.min(10, Math.round(quiet / 7)) : gained;
        const zone = accountZone(truthNow, momentum);
        const open = c.whiteSpace.cells.filter((x) => x.status === "open").reduce((a, x) => a + x.amount, 0);
        accounts.push({
          id: r.id, name: c.account.name, owner: r.owner_name, truth: truthNow, momentum, zone, quietDays: quiet, customer: act.customer,
          trend: c.cockpit.trend.map((t: { truth: number }) => t.truth), whiteSpace: open, openAmount: c.openAmount, voices: act.voices,
          gap: c.cockpit.gaps[0]?.title ?? null, next: c.cockpit.gaps[0] ? `${c.cockpit.gaps[0].title}` : c.openDeals ? "Keep the plan current" : "Start the account plan", deals: openDeals.get(r.id) ?? [],
        });
      }
      const ids2 = accounts.map((a) => a.id);
      const signals = (await db.query<{ account_id: string; headline: string; kind: string; occurred_at: Date }>(
        "SELECT account_id, headline, kind, occurred_at FROM account_signals WHERE account_id = ANY($1::uuid[]) AND dismissed_by IS NULL AND occurred_at > $2 ORDER BY occurred_at DESC",
        [ids2, new Date(at.getTime() - 7 * DAY)])).rows;
      const people = (await db.query<{ account_id: string; speaker: string; first_at: Date }>(
        `SELECT d.account_id, e.speaker, min(e.occurred_at) AS first_at FROM evidence e JOIN deals d ON d.id = e.deal_id
         WHERE d.account_id = ANY($1::uuid[]) AND e.speaker IS NOT NULL AND e.source_type <> 'rep_entry' GROUP BY d.account_id, e.speaker HAVING min(e.occurred_at) > $2`,
        [ids2, new Date(at.getTime() - 14 * DAY)])).rows;
      const reads = (await db.query<{ account_id: string; name: string; title: string | null; kind: string; section: string | null; note: string | null; at: Date }>(
        `SELECT d.account_id, r.name, r.title, e.kind, e.section, e.note, e.at FROM proposal_events e JOIN proposal_recipients r ON r.id = e.recipient_id
         JOIN proposal_versions v ON v.id = e.version_id JOIN proposals p ON p.id = v.proposal_id JOIN deals d ON d.id = p.deal_id
         WHERE d.account_id = ANY($1::uuid[]) AND e.at > $2 AND e.kind IN ('section','question','share') ORDER BY e.at DESC`, [ids2, new Date(at.getTime() - 7 * DAY)])).rows;
      const name = new Map(accounts.map((a) => [a.id, a.name]));
      const moving: { accountId: string; account: string; tag: string; tone: "accent" | "amber" | "red" | "green"; text: string; at: number }[] = [];
      for (const p of people) moving.push({ accountId: p.account_id, account: name.get(p.account_id)!, tag: "New person", tone: "accent", text: `${p.speaker} spoke with us for the first time.`, at: new Date(p.first_at).getTime() });
      for (const s of signals.slice(0, 3)) moving.push({ accountId: s.account_id, account: name.get(s.account_id)!, tag: s.kind === "risk" ? "Risk" : "Signal", tone: s.kind === "risk" ? "red" : "amber", text: s.headline, at: new Date(s.occurred_at).getTime() });
      const seen = new Set<string>();
      for (const e of reads) {
        if (seen.has(e.account_id)) continue;
        seen.add(e.account_id);
        moving.push({ accountId: e.account_id, account: name.get(e.account_id)!, tag: "Buyer action", tone: "green", at: new Date(e.at).getTime(),
          text: e.kind === "question" ? `${e.name} asked: "${e.note}"` : e.kind === "share" ? `${e.name} shared the proposal with ${e.note}.` : `${e.name}${e.title ? ` (${e.title})` : ""} read the proposal's ${e.section === "pricing" ? "pricing" : e.section === "value" ? "value" : "pages"}.` });
      }
      for (const a of accounts.filter((x) => x.zone === "protect")) moving.push({ accountId: a.id, account: a.name, tag: "Going quiet", tone: "red", text: `No buyer contact in ${a.quietDays} days.`, at: 0 });
      moving.sort((x, y) => y.at - x.at);

      const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
      const truthNow = avg(accounts.map((a) => a.truth));
      const truthThen = avg(accounts.map((a) => a.trend[0] ?? a.truth));
      const trend = Array.from({ length: 8 }, (_, i) => avg(accounts.map((a) => a.trend[i] ?? a.truth)));
      const press = accounts.filter((a) => a.zone === "press").sort((a, b) => b.openAmount - a.openAmount)[0];
      const order = { press: 0, build: 1, protect: 2, park: 3 };
      return {
        scope, isLead: lead,
        headline: `${truthNow >= truthThen ? `Your territory got stronger: account evidence is up ${truthNow - truthThen} in 8 weeks.` : `Account evidence slipped ${truthThen - truthNow} in 8 weeks.`}${press ? ` ${press.name.split(" ")[0]} is ready to press.` : ""}`,
        stats: { whiteSpace: accounts.reduce((a, x) => a + x.whiteSpace, 0), accounts: accounts.length, truth: truthNow, truthChange: truthNow - truthThen, trend,
          moved: accounts.filter((a) => a.momentum > 0).length, singleThreaded: accounts.filter((a) => a.voices <= 1 && (a.openAmount > 0 || a.customer)).length },
        accounts: accounts.sort((a, b) => order[a.zone] - order[b.zone] || b.whiteSpace + b.openAmount - (a.whiteSpace + a.openAmount)),
        moving: moving.slice(0, 5),
        /** Open deals with no company on them, so they aren't on the map. */
        loose: Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM deals WHERE NOT is_closed AND account_id IS NULL AND ($1 = 'all' OR owner_id = app_user_id())", [scope])).rows[0]!.n),
      };
    }),
  );

  /** The deals landing page: the call against the evidence, the board, deals that could slip, and what moved. */
  app.get<{ Querystring: { scope?: string } }>("/home/deals", (req) =>
    inContext(req, async (db) => {
      const at = now();
      const lead = await isLead(db);
      // Reps see their own deals; the team view is for managers.
      const asked = ["mine", "quarter", "team"].includes(req.query.scope ?? "") ? req.query.scope! : lead ? "team" : "mine";
      const scope = asked === "team" && !lead ? "mine" : asked;
      const qEnd = quarterEnd(at);
      const stages = await openStages(db);
      const rows = (await db.query<{ id: string; name: string; amount: string; stage: string; close_date: string | null; rep_category: string | null; owner_name: string; mine: boolean; account_id: string | null }>(
        `SELECT d.id, d.name, d.amount, d.stage, d.close_date::text AS close_date, d.rep_category, u.name AS owner_name, d.owner_id = app_user_id() AS mine, d.account_id
         FROM deals d JOIN users u ON u.id = d.owner_id
         WHERE NOT d.is_closed AND ($1 = 'team' OR d.owner_id = app_user_id()) AND ($1 <> 'quarter' OR d.close_date <= $2)
         ORDER BY d.amount DESC`, [scope, qEnd.toISOString().slice(0, 10)])).rows;
      const ids = rows.map((r) => r.id);
      const truth = await truthForDeals(db, ids, await loadWeights(db), at);
      const hist = (await db.query<{ deal_id: string; stage: string; entered_at: Date; n: number }>(
        `SELECT h.deal_id, h.stage, h.entered_at, count(*) OVER (PARTITION BY h.deal_id)::int AS n FROM deal_stage_history h WHERE h.deal_id = ANY($1::uuid[]) ORDER BY h.entered_at`, [ids])).rows;
      const lastTouch = new Map((await db.query<{ deal_id: string; last: Date }>(
        "SELECT deal_id, max(occurred_at) AS last FROM evidence WHERE deal_id = ANY($1::uuid[]) AND source_type <> 'rep_entry' GROUP BY deal_id", [ids])).rows.map((r) => [r.deal_id, new Date(r.last)]));
      const paths = await pathsForDeals(db, rows.map((r) => ({ id: r.id, accountId: r.account_id, isClosed: false, isWon: false, statuses: Object.fromEntries(truth.get(r.id)!.questions.map((q) => [q.key, q.status])) })));
      const rank = { pipeline: 0, best_case: 1, commit: 2 } as Record<string, number>;
      const deals = rows.map((r) => {
        const t = truth.get(r.id)!;
        const process = t.questions.find((q) => q.key === "process")?.status === "verified";
        const ev = evidenceCategory({ id: r.id, amount: Number(r.amount), stage: r.stage, isClosed: false, isWon: false, truthScore: t.score, closePlanVerified: process });
        const h = hist.filter((x) => x.deal_id === r.id);
        const entered = h.filter((x) => x.stage === r.stage).at(-1)?.entered_at ?? null;
        const firstSeen = h[0]?.entered_at ?? null;
        const daysInStage = entered ? Math.floor((at.getTime() - new Date(entered).getTime()) / DAY) : null;
        const quiet = lastTouch.get(r.id) ? Math.floor((at.getTime() - lastTouch.get(r.id)!.getTime()) / DAY) : null;
        const isNew = firstSeen ? at.getTime() - new Date(firstSeen).getTime() < 7 * DAY : false;
        const movedThisWeek = h.length > 1 && entered ? at.getTime() - new Date(entered).getTime() < 7 * DAY : false;
        const missing = t.questions.filter((q) => q.status !== "verified").map((q) => q.key as QuestionKey);
        const buyer = buyerNow(paths.get(r.id)!)!;
        return {
          id: r.id, name: r.name, owner: r.owner_name, mine: r.mine, amount: Number(r.amount), buyer, apart: sidesApart({ call: r.rep_category, stage: r.stage, stages, closeLabel: closeLabelOf(r.close_date) }, buyer), stage: r.stage, stageLabel: stages.find((s) => s.key === r.stage)?.label ?? r.stage,
          closeDate: r.close_date, closeLabel: r.close_date ? short(new Date(`${r.close_date}T12:00:00Z`)) : null,
          daysToClose: r.close_date ? Math.ceil((new Date(`${r.close_date}T12:00:00Z`).getTime() - at.getTime()) / DAY) : null,
          call: (r.rep_category ?? "pipeline") as "commit" | "best_case" | "pipeline" | "omit", evidence: ev as "commit" | "best_case" | "pipeline", truth: t.score,
          daysInStage, quietDays: quiet, isNew, movedThisWeek, stuck: daysInStage !== null && daysInStage >= 30, closePlanVerified: process, missing,
        };
      });
      const callSum = (c: string) => deals.filter((d) => d.call === c).reduce((a, d) => a + d.amount, 0);
      const backed = (c: string) => deals.filter((d) => d.call === c && rank[d.evidence]! >= rank[c]! && (c !== "pipeline" || d.evidence !== "pipeline")).reduce((a, d) => a + d.amount, 0);
      const cats = (["commit", "best_case", "pipeline"] as const).map((c) => ({ key: c, call: callSum(c), backed: backed(c) }));
      const inQuarter = deals.filter((d) => d.closeDate && new Date(`${d.closeDate}T12:00:00Z`) <= qEnd);
      const slips = [
        ...inQuarter.filter((d) => (d.call === "commit" || d.call === "best_case") && rank[d.evidence]! < rank[d.call]!).map((d) => ({
          id: d.id, name: d.name, amount: d.amount,
          why: `Called ${d.call === "commit" ? "Commit" : "Best case"} for ${d.closeLabel}. ${d.closePlanVerified ? "Too little of it is backed by the buyer." : "The close plan isn't agreed by the buyer."}`,
          ask: DEFAULT_ASKS[d.closePlanVerified ? (d.missing[0] ?? "process") : "process"] })),
        ...deals.filter((d) => d.stuck && !inQuarter.some((x) => x.id === d.id && (x.call === "commit" || x.call === "best_case"))).map((d) => ({
          id: d.id, name: d.name, amount: d.amount, why: `In ${d.stageLabel} for ${d.daysInStage} days${d.quietDays !== null ? `, no buyer activity in ${d.quietDays}` : ""}.`, ask: DEFAULT_ASKS.why_now })),
      ].slice(0, 3);
      // What moved: buyer words, stage moves and proposal reads in the last week.
      const since = new Date(at.getTime() - 7 * DAY);
      const feed: { dealId: string; deal: string; text: string; tone: "green" | "accent" | "red"; at: number }[] = [];
      const ev = (await db.query<{ deal_id: string; speaker: string | null; summary: string; occurred_at: Date }>(
        "SELECT deal_id, speaker, summary, occurred_at FROM evidence WHERE deal_id = ANY($1::uuid[]) AND status = 'verified' AND source_type <> 'rep_entry' AND occurred_at > $2 AND occurred_at <= $3 ORDER BY occurred_at DESC LIMIT 6",
        [ids, since, at])).rows;
      const nameOf = new Map(deals.map((d) => [d.id, d.name]));
      for (const e of ev) feed.push({ dealId: e.deal_id, deal: nameOf.get(e.deal_id)!, text: e.speaker && !e.summary.startsWith("Buyer") ? `${e.speaker}: ${e.summary}` : e.summary, tone: "green", at: new Date(e.occurred_at).getTime() });
      for (const d of deals.filter((x) => x.movedThisWeek)) feed.push({ dealId: d.id, deal: d.name, text: `moved to ${d.stageLabel}.`, tone: "green", at: at.getTime() - 3 * DAY });
      for (const d of deals.filter((x) => x.isNew)) feed.push({ dealId: d.id, deal: d.name, text: "is new this week.", tone: "accent", at: at.getTime() - 4 * DAY });
      const reads = (await db.query<{ deal_id: string; name: string; title: string | null; kind: string; section: string | null; at: Date }>(
        `SELECT p.deal_id, r.name, r.title, e.kind, e.section, e.at FROM proposal_events e JOIN proposal_recipients r ON r.id = e.recipient_id JOIN proposal_versions v ON v.id = e.version_id
         JOIN proposals p ON p.id = v.proposal_id WHERE p.deal_id = ANY($1::uuid[]) AND e.at > $2 AND e.kind IN ('section','question') ORDER BY e.at DESC LIMIT 3`, [ids, since])).rows;
      for (const r of reads) feed.push({ dealId: r.deal_id, deal: nameOf.get(r.deal_id)!, text: r.kind === "question" ? `${first(r.name)} asked a question on the proposal.` : `${r.name}${r.title ? ` (${r.title})` : ""} read the proposal.`, tone: "accent", at: new Date(r.at).getTime() });
      for (const d of deals.filter((x) => x.quietDays !== null && x.quietDays >= 10 && x.call !== "omit").slice(0, 2)) feed.push({ dealId: d.id, deal: d.name, text: `no buyer activity in ${d.quietDays} days.`, tone: "red", at: 0 });
      feed.sort((a, b) => b.at - a.at);
      const uniq = feed.filter((f, i) => feed.findIndex((g) => g.dealId === f.dealId && g.text === f.text) === i);

      // One pattern across the deals, with the move that fixes it.
      const commits = deals.filter((d) => d.call === "commit");
      const noPlan = commits.filter((d) => !d.closePlanVerified);
      const singleEb = deals.filter((d) => d.missing.includes("decider") && (d.call === "commit" || d.call === "best_case"));
      const pattern = noPlan.length
        ? { text: `${noPlan.length === commits.length && commits.length > 1 ? "All" : noPlan.length} of your ${commits.length} Commit deal${commits.length === 1 ? "" : "s"} lack a buyer-agreed close plan. Confirming ${noPlan.length === 1 ? "it" : "them"} moves $${Math.round(noPlan.reduce((a, d) => a + d.amount, 0) / 1000)}K into evidence.`, ask: DEFAULT_ASKS.process }
        : singleEb.length ? { text: `${singleEb.length} forecast deal${singleEb.length === 1 ? " has" : "s have"} no word from the person who signs.`, ask: DEFAULT_ASKS.decider } : null;
      const commit = cats[0]!;
      const total = deals.reduce((a, d) => a + d.amount, 0);
      return {
        scope, isLead: lead,
        headline: commit.call ? `You call $${Math.round(commit.call / 1000)}K Commit. Buyers back $${Math.round(commit.backed / 1000)}K of it.` : `$${Math.round(total / 1000)}K open. Nothing called Commit yet.`,
        total, cats, stages: stages.map((s) => ({ key: s.key, label: s.label })),
        counts: { moved: deals.filter((d) => d.movedThisWeek).length, slipping: slips.filter((s) => !s.why.startsWith("In ")).length, stuck: deals.filter((d) => d.stuck).length },
        pattern, deals, slips, feed: uniq.slice(0, 6),
        questions: Object.fromEntries(QUESTIONS.map((q) => [q.key, q.label])),
      };
    }),
  );
};
