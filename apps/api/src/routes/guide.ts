import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { aheadOf, FOLLOW_UPS, notePoints, outreach, rankBets, type Backed, type QuestionKey } from "@verity/core";
import { audit, type Db, type RequestContext } from "@verity/db";
import {
  chooseBetsV1, groundBets, groundLearned, groundPeople, learnAccountV1, planApproachV1, readReplyV1, unsourcedNumbers, writeOutreachV1,
  type AiGateway, type BetFacts, type EmailKind, type GroundedBet, type LearnInput,
} from "@verity/ai";
import type { InContext } from "../app.js";
import { asTouch, labelOf, loadBets, type AccountBets, type Bet, type StoredApproach, type TouchRow } from "../bets.js";
import { buyerWords, ensurePlan, loadBuild, profileFor, research } from "./accountBuild.js";
import { canSetWebsite, loadPlan } from "./accounts.js";
import { canEdit } from "./cockpit.js";
import { loadProfiles } from "./sellProfiles.js";

const uuid = z.string().uuid();
const betId = z.string().regex(/^(deal:)?[0-9a-f-]{36}$/);
const line = (max: number) => z.string().trim().min(1).max(max);
const settings = z.object({ chosen: betId, parked: z.boolean() }).partial();
const newBet = z.object({ unit: line(80), statement: line(600), productId: uuid.nullish() });
const betEdit = z.object({ statement: line(600), dealId: uuid.nullable(), dropped: z.literal(true) }).partial();
const touchBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sent"), person: z.string().trim().max(120).nullish() }),
  z.object({ kind: z.literal("warm"), person: line(120), note: z.string().trim().max(500).nullish() }),
  z.object({ kind: z.literal("replied"), person: line(120), outcome: z.enum(["talked", "referred", "no"]), note: z.string().trim().max(3000).nullish(), referredTo: z.string().trim().max(120).nullish() }),
]).refine((t) => t.kind !== "replied" || t.outcome !== "talked" || !!t.note, "Say what they told you")
  .refine((t) => t.kind !== "replied" || t.outcome !== "referred" || !!t.referredTo, "Add who they pointed you to");
const emailBody = z.object({
  kind: z.enum(["first", "share", "second", "intro", "after_reply"]), person: z.string().trim().max(120).nullish(), instruction: z.string().trim().max(500).nullish(),
  current: z.object({ subject: z.string().max(200), body: z.string().max(4000) }).nullish(),
});

type Build = NonNullable<Awaited<ReturnType<typeof loadBuild>>>;
type Person = { name: string; title: string | null; contacted: boolean; email: string | null; url: string | null };
interface Loaded { b: Build; a: AccountBets; people: Person[]; learned: { found: Backed[]; missing: string[] } | null; website: string | null; me: string }

const firstName = (s: string) => s.split(" ")[0]!;
const asText = (b: Backed) => b.text;

async function load(db: Db, id: string, now: Date): Promise<Loaded | null> {
  if (!uuid.safeParse(id).success) return null;
  const p = await loadPlan(db, id);
  if (!p) return null;
  const b = (await loadBuild(db, id))!, a = (await loadBets(db, [id], now)).get(id)!;
  // Until Claude has gone through the research, show the facts the plan already holds.
  const learned = p.plan?.learned ?? (p.plan?.snapshot?.length ? { found: p.plan.snapshot.map((f: { label: string; value: string; url?: string | null }) => ({ text: `${f.label}: ${f.value}`, quote: "", url: f.url ?? null, title: null })), missing: [] } : null);
  const me = (await db.query<{ id: string }>("SELECT app_user_id() AS id")).rows[0]!.id;
  return { b, a, learned, me, website: p.account.website, people: p.stakeholders.map((s) => ({ name: s.name, title: s.title, contacted: s.contacted, email: s.email ?? null, url: s.source_url ?? null })) };
}

/** What we'd sell for a bet, with the questions and proof that come with it. */
const productOf = (l: Loaded, x: Bet) => l.b.profile?.products.find((p) => p.id === x.product_id) ?? null;

/** The way in without Claude: the people and titles we know, and the product's own question. */
function plainApproach(l: Loaded, x: Bet, question: string | null): StoredApproach {
  const p = productOf(l, x), other = l.a.bets.find((o) => o.id !== x.id && o.stage === "hunch");
  const people = [...l.people].sort((m, n) => Number(n.contacted) - Number(m.contacted)).slice(0, 3);
  const blocked = x.against.find((r) => r.blocks);
  return {
    people: people.map((m) => ({ name: m.name, title: m.title, why: m.contacted ? "You've already spoken with them, so start here and ask for an introduction." : "They're on the list of people at this account." })),
    opener: question ?? "What takes up most of your team's time right now?",
    whyOpener: "It asks about their work and it's easy to answer. A pitch would be easy to ignore.",
    avoid: [...(blocked ? [`Don't pitch against what they already use. ${blocked.text}`] : []), `Don't describe ${p?.name ?? "the product"} until they've told you how they work today.`],
    followUps: {
      share: p?.proof[0] ? `Send them this, with no ask: ${p.proof[0].text}` : "Send something useful to them, with no ask.",
      second: people[1] ? `Write to ${people[1].name}. Say it's fine to point you to someone else.` : `Find a second person${p?.buyers[1] ? `, such as a ${p.buyers[1]}` : ""}, and say it's fine to point you to someone else.`,
      change: other ? `Move to ${other.unit} instead.` : "Look for another team, or let this account rest.",
    },
  };
}

const usual = (l: Loaded, x: Bet) => l.b.cells.find((c) => c.productId === x.product_id && c.unit === x.unit)?.question ?? l.b.cells.find((c) => c.productId === x.product_id)?.question ?? null;

function betView(l: Loaded, x: Bet, now: Date) {
  const touches = x.touches.map(asTouch), o = outreach(touches, now), ahead = aheadOf(x.verified), p = productOf(l, x), question = usual(l, x);
  const talked = [...x.touches].reverse().find((t) => t.kind === "replied" && t.outcome === "talked");
  const reading = talked?.reading ?? null;
  const ap = x.approach ?? plainApproach(l, x, question);
  const first = x.touches.filter((t) => t.kind === "sent")[0];
  const started = x.touches.slice(x.touches.map((t) => t.kind).lastIndexOf("replied") + 1).find((t) => t.kind === "sent") ?? null;
  return {
    id: x.id, unit: x.unit, statement: x.statement, whyNow: x.why_now, reasons: x.reasons, against: x.against, label: labelOf(x), stage: x.stage, byHand: x.origin === "rep", saved: !x.id.startsWith("deal:"),
    product: p ? { id: p.id, name: p.name } : null,
    deal: x.deal ? { id: x.deal.id, name: x.deal.name, amount: x.deal.amount, mine: x.deal.owner_id === l.me } : null,
    person: x.person, titles: p?.buyers ?? [],
    approach: { ...ap, tailored: !!x.approach, people: ap.people.map((m) => { const k = l.people.find((y) => y.name.toLowerCase() === m.name.toLowerCase()); return { ...m, title: m.title ?? k?.title ?? null, contacted: k?.contacted ?? false, email: k?.email ?? null, url: k?.url ?? null }; }) },
    outreach: { ...o, wrote: !!first, startedAt: started?.at ?? null, days: FOLLOW_UPS },
    touches: x.touches.map((t) => ({ id: t.id, kind: t.kind, outcome: t.outcome, person: t.person_name, referredTo: t.referred_to, note: t.note, at: t.at, canUndo: !t.evidence_saved })),
    // The buyer's own words first, then what the rep wrote down.
    said: [...x.evidence.filter((e) => e.status === "verified").slice(-3).reverse().map((e) => ({ who: e.speaker, text: e.quote ?? e.summary, at: e.occurred_at, confirmed: true })),
      ...x.touches.filter((t) => t.outcome === "talked").reverse().slice(0, 3).map((t) => ({ who: t.person_name, text: t.note!, at: t.at, confirmed: false }))],
    changed: reading ? { headline: reading.headline, changes: reading.changes } : null, contradicted: x.contradicted,
    ahead: ahead.steps,
    next: ahead.next && (reading?.topic === ahead.next.key ? { ...ahead.next, ask: reading.question, why: reading.why } : ahead.next.key === "why_change" && question ? { ...ahead.next, ask: question } : ahead.next),
  };
}

async function guide(db: Db, id: string, now: Date) {
  const l = await load(db, id, now);
  if (!l) return null;
  const views = new Map(l.a.bets.map((x) => [x.id, betView(l, x, now)]));
  const { move } = l.a;
  return {
    account: { id: l.b.account.id, name: l.b.account.name, website: l.website }, motion: l.a.motion, profile: l.b.profile && { id: l.b.profile.id, name: l.b.profile.name, products: l.b.profile.products.map((p) => ({ id: p.id, name: p.name })) }, profiles: l.b.profiles,
    owned: l.b.cells.filter((c) => c.status === "owned").map((c) => ({ product: c.product, unit: c.unit })),
    research: l.b.research, pasted: l.b.pasted, learned: l.learned, fitStale: l.b.fitStale, parkedAt: l.a.parkedAt,
    bets: rankBets([...views.values()]), chosenId: l.a.chosenId, currentId: l.a.current?.id ?? null,
    openDeals: l.a.openDeals.filter((d) => !l.a.bets.some((x) => !x.id.startsWith("deal:") && x.deal_id === d.id)).map((d) => ({ id: d.id, name: d.name })),
    people: l.people, move, canSetWebsite: await canSetWebsite(db, id),
  };
}

/** The guided plan: learn, choose a bet, get in, prove it. One screen at a time, one decision on each. */
export const guideRoutes: FastifyPluginAsync<{ inContext: InContext; gateway?: AiGateway; now: () => Date }> = async (app, { inContext, gateway, now }) => {
  const MISSING = { error: "Account not found, or it isn't yours" }, NO_BET = { error: "That bet isn't on this account" };
  const OFF = { error: "Claude is turned off on this server, so it can't do this part. You can still do it yourself." };
  const editable = async (db: Db, id: string) => uuid.safeParse(id).success && (await canEdit(db, id));
  const view = async (db: Db, id: string) => ({ ...(await guide(db, id, now()))!, canEdit: await canEdit(db, id), claude: !!gateway });
  const refs = (deals: string[], id: string) => deals.map((dealId) => ({ dealId, ref: `account:${id}` }));

  /** Every account with its one move. The three that matter most today come first. */
  app.get<{ Querystring: { scope?: string } }>("/accounts/today", (req) =>
    inContext(req, async (db) => {
      const isLead = (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role !== "rep";
      const scope = isLead && req.query.scope !== "mine" ? "all" : "mine";
      const rows = (await db.query<{ id: string; name: string; owner: string | null }>(
        `SELECT a.id, a.name, u.name AS owner FROM accounts a LEFT JOIN users u ON u.id = a.owner_id
         WHERE $1 = 'all' OR a.owner_id = app_user_id() OR EXISTS (SELECT 1 FROM deals d WHERE d.account_id = a.id AND d.owner_id = app_user_id()) ORDER BY a.name`, [scope])).rows;
      const bets = await loadBets(db, rows.map((r) => r.id), now());
      const accounts = rows.map((r) => {
        const x = bets.get(r.id)!;
        return { id: r.id, name: r.name, owner: r.owner, stage: x.current?.stage ?? null, client: x.motion === "expand", parked: !!x.parkedAt && x.move.urgency === 0,
          openAmount: x.openDeals.reduce((s, d) => s + d.amount, 0), ...x.move };
      }).sort((m, n) => n.urgency - m.urgency || n.openAmount - m.openAmount || m.name.localeCompare(n.name));
      return { scope, isLead, accounts, today: accounts.filter((x) => x.due && !x.letGo).slice(0, 3).map((x) => x.id), letGo: accounts.find((x) => x.letGo)?.id ?? null };
    }));

  app.get<{ Params: { id: string } }>("/accounts/:id/guide", (req, reply) =>
    inContext(req, async (db) => ((await load(db, req.params.id, now())) ? view(db, req.params.id) : reply.code(404).send({ error: "Account not found" }))));

  /** Picks the bet to work on, or parks the account until something changes there. */
  app.patch<{ Params: { id: string } }>("/accounts/:id/guide", (req, reply) =>
    inContext(req, async (db) => {
      const v = settings.safeParse(req.body), id = req.params.id;
      if (!v.success) return reply.code(400).send({ error: "Check the change" });
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      await ensurePlan(db, req.ctx, id);
      if (v.data.chosen) {
        const bet = await own(db, req.ctx, id, v.data.chosen);
        if (!bet) return reply.code(404).send(NO_BET);
        await db.query("UPDATE account_plans SET chosen_bet_id = $2, parked_at = NULL WHERE account_id = $1", [id, bet]);
      }
      if (v.data.parked !== undefined) await db.query("UPDATE account_plans SET parked_at = $2 WHERE account_id = $1", [id, v.data.parked ? now() : null]);
      await audit(db, req.ctx, { actorType: "user", action: "guide.settings", entityType: "account", entityId: id, details: v.data });
      return view(db, id);
    }));

  /** What was found and what wasn't, each fact resting on a sentence that's really in the research. */
  app.post<{ Params: { id: string } }>("/accounts/:id/guide/learn", (req, reply) =>
    inContext(req, async (db) => {
      const id = req.params.id;
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      if (!gateway) return reply.code(503).send(OFF);
      const m = await material(db, id);
      if (!m) return reply.code(409).send({ error: "Research the company first, or add what you know" });
      await ensurePlan(db, req.ctx, id);
      const { output } = await gateway.run(db, req.ctx, learnAccountV1, m.input, refs(m.deals, id));
      await db.query("UPDATE account_plans SET learned = $2 WHERE account_id = $1", [id, JSON.stringify(groundLearned(m.input, output))]);
      return view(db, id);
    }));

  /** Suggests bets. Anything already chosen, written by hand, worked on or linked to a deal stays. */
  app.post<{ Params: { id: string } }>("/accounts/:id/guide/suggest", (req, reply) =>
    inContext(req, async (db) => {
      const id = req.params.id;
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      await ensurePlan(db, req.ctx, id);
      const l = (await load(db, id, now()))!, profile = profileFor(await loadProfiles(db), l.b.profile?.id);
      const stays = l.a.bets.filter((x) => x.origin === "rep" || x.touches.length || x.deal_id || x.id === l.a.chosenId);
      const dropped = (await db.query<{ unit: string }>("SELECT unit FROM account_bets WHERE account_id = $1 AND dropped_at IS NOT NULL", [id])).rows.map((r) => r.unit);
      const taken = [...stays.map((x) => x.unit), ...dropped];
      const plays = l.b.cells.filter((c) => c.status === "open" && c.found > 0);
      let found: GroundedBet[];
      const m = gateway && profile ? await material(db, id) : null;
      if (gateway && profile && m) {
        const input = { ...m.input, profile, taken, fits: plays.map((c) => ({ unit: c.unit, productKey: profile.products.find((p) => p.id === c.productId)?.key ?? "", product: c.product, fit: c.fit, quotes: c.signals.flatMap((s) => (s.found ? [s.found.quote] : [])) })) };
        found = groundBets(input, (await gateway.run(db, req.ctx, chooseBetsV1, input, refs(m.deals, id))).output);
      } else {
        // Without Claude, the best match in each unit of the white space.
        const best = new Map<string, (typeof plays)[number]>();
        for (const c of [...plays].sort((x, y) => y.points - x.points)) if (!best.has(c.unit) && !taken.includes(c.unit)) best.set(c.unit, c);
        found = [...best.values()].slice(0, 3).map((c) => ({
          unit: c.unit, productKey: profile?.products.find((p) => p.id === c.productId)?.key ?? null, statement: c.useCase ?? `${c.product} could fit here.`, whyNow: null,
          reasons: c.signals.flatMap((s) => (s.found ? [{ text: s.text, quote: s.found.quote, url: s.found.url, title: s.found.title }] : [])), against: [] }));
      }
      if (!found.length && !stays.length) return reply.code(409).send({ error: "I couldn't find a bet I can back with a source. Add what you know about them, or write your own." });
      await db.query("DELETE FROM account_bets WHERE account_id = $1 AND origin = 'ai' AND dropped_at IS NULL AND NOT id = ANY($2::uuid[])", [id, stays.filter((x) => !x.id.startsWith("deal:")).map((x) => x.id)]);
      for (const x of found) await db.query(
        `INSERT INTO account_bets (tenant_id, account_id, unit, product_id, statement, why_now, reasons, against, origin, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ai',app_user_id()) ON CONFLICT (tenant_id, account_id, unit) DO NOTHING`,
        [req.ctx.tenantId, id, x.unit, profile?.products.find((p) => p.key === x.productKey)?.id ?? null, x.statement, x.whyNow ? JSON.stringify(x.whyNow) : null, JSON.stringify(x.reasons), JSON.stringify(x.against)]);
      await audit(db, req.ctx, { actorType: gateway ? "ai" : "user", action: "guide.bets", entityType: "account", entityId: id, details: { bets: found.length } });
      return view(db, id);
    }));

  /** The rep's own bet. */
  app.post<{ Params: { id: string } }>("/accounts/:id/guide/bets", (req, reply) =>
    inContext(req, async (db) => {
      const v = newBet.safeParse(req.body), id = req.params.id;
      if (!v.success) return reply.code(400).send({ error: "Add which team it's about, and what you think is going on there" });
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      const product = v.data.productId ? (await db.query("SELECT 1 FROM sell_products WHERE id = $1", [v.data.productId])).rowCount : 1;
      if (!product) return reply.code(400).send({ error: "That product isn't in what you sell" });
      await ensurePlan(db, req.ctx, id);
      const n = (await db.query(
        `INSERT INTO account_bets (tenant_id, account_id, unit, product_id, statement, origin, created_by) VALUES ($1,$2,$3,$4,$5,'rep',app_user_id())
         ON CONFLICT (tenant_id, account_id, unit) DO UPDATE SET statement = EXCLUDED.statement, product_id = EXCLUDED.product_id, why_now = NULL, reasons = '[]', against = '[]', approach = NULL, origin = 'rep', dropped_at = NULL WHERE account_bets.dropped_at IS NOT NULL`,
        [req.ctx.tenantId, id, v.data.unit, v.data.productId ?? null, v.data.statement])).rowCount;
      if (!n) return reply.code(409).send({ error: `There's already a bet on ${v.data.unit}` });
      await audit(db, req.ctx, { actorType: "user", action: "guide.bet_add", entityType: "account", entityId: id, details: { unit: v.data.unit } });
      return reply.code(201).send(await view(db, id));
    }));

  /** Reword a bet, say which deal it is, or drop it. */
  app.patch<{ Params: { id: string; bet: string } }>("/accounts/:id/guide/bets/:bet", (req, reply) =>
    inContext(req, async (db) => {
      const v = betEdit.safeParse(req.body), id = req.params.id;
      if (!v.success) return reply.code(400).send({ error: "Check the change" });
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      const bet = await own(db, req.ctx, id, req.params.bet);
      if (!bet) return reply.code(404).send(NO_BET);
      const { statement, dealId, dropped } = v.data;
      if (statement) await db.query("UPDATE account_bets SET statement = $2 WHERE id = $1", [bet, statement]);
      if (dealId !== undefined) {
        if (dealId && !(await db.query("SELECT 1 FROM deals WHERE id = $1 AND account_id = $2 AND NOT is_closed", [dealId, id])).rowCount) return reply.code(400).send({ error: "That isn't an open deal on this account" });
        if (dealId && (await db.query("SELECT 1 FROM account_bets WHERE deal_id = $1 AND id <> $2", [dealId, bet])).rowCount) return reply.code(409).send({ error: "Another bet is already tied to that deal" });
        await db.query("UPDATE account_bets SET deal_id = $2 WHERE id = $1", [bet, dealId]);
        await saveReplies(db, req.ctx, bet);
      }
      if (dropped) {
        await db.query("UPDATE account_bets SET dropped_at = $2, deal_id = NULL WHERE id = $1", [bet, now()]);
        await db.query("UPDATE account_plans SET chosen_bet_id = NULL WHERE account_id = $1 AND chosen_bet_id = $2", [id, bet]);
      }
      await audit(db, req.ctx, { actorType: "user", action: dropped ? "guide.bet_drop" : "guide.bet_edit", entityType: "account", entityId: id, details: { bet, ...v.data } });
      return view(db, id);
    }));

  /** Who to approach on a bet, what to say, what to avoid, and what to do if nobody answers. */
  app.post<{ Params: { id: string; bet: string } }>("/accounts/:id/guide/bets/:bet/approach", (req, reply) =>
    inContext(req, async (db) => {
      const id = req.params.id;
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      if (!gateway) return reply.code(503).send(OFF);
      const l = (await load(db, id, now()))!, x = l.a.bets.find((b) => b.id === req.params.bet);
      if (!x || !betId.safeParse(req.params.bet).success) return reply.code(404).send(NO_BET);
      await makeApproach(db, req.ctx, id, l, x);
      return view(db, id);
    }));

  async function makeApproach(db: Db, ctx: RequestContext, id: string, l: Loaded, x: Bet) {
    const m = await material(db, id), p = productOf(l, x);
    const input = {
      accountName: l.b.account.name, seller: l.b.profile?.name ?? "our products", pitch: m?.input.pitch ?? "", motion: l.a.motion, bet: facts(l, x), people: l.people, titles: p?.buyers ?? [], question: usual(l, x), notes: (m?.input.notes ?? "").slice(0, 60000),
      warm: x.touches.filter((t) => t.kind === "warm").map((t) => `${t.person_name}${t.note ? `: ${t.note}` : ""}`),
    };
    const { output } = await gateway!.run(db, ctx, planApproachV1, input, refs(m?.deals ?? [], id));
    if (!output.opener) return;
    const bet = await own(db, ctx, id, x.id);
    await db.query("UPDATE account_bets SET approach = $2 WHERE id = $1", [bet, JSON.stringify({ ...output, people: groundPeople(input, output) })]);
  }

  /** The rep wrote to someone, knows someone, or got a reply. */
  app.post<{ Params: { id: string; bet: string } }>("/accounts/:id/guide/bets/:bet/touches", (req, reply) =>
    inContext(req, async (db) => {
      const v = touchBody.safeParse(req.body), id = req.params.id;
      if (!v.success) return reply.code(400).send({ error: v.error.issues.find((i) => i.code === "custom")?.message ?? "Add who it was with" });
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      const before = (await load(db, id, now()))!, x = before.a.bets.find((b) => b.id === req.params.bet);
      const bet = x && (await own(db, req.ctx, id, x.id));
      if (!bet) return reply.code(404).send(NO_BET);
      const t = v.data, at = now();
      await ensurePlan(db, req.ctx, id);
      const row = (await db.query<{ id: string }>(
        "INSERT INTO bet_touches (tenant_id, account_id, bet_id, kind, outcome, person_name, referred_to, note, created_by, at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,app_user_id(),$9) RETURNING id",
        [req.ctx.tenantId, id, bet, t.kind, t.kind === "replied" ? t.outcome : null, t.person || null, t.kind === "replied" ? t.referredTo || null : null, t.kind === "sent" ? null : t.note || null, at])).rows[0]!;
      // Working an account brings it back, and settles which bet is in play.
      await db.query("UPDATE account_plans SET parked_at = NULL, chosen_bet_id = $2 WHERE account_id = $1", [id, bet]);
      // A message counts in the Signal Sprint and the team's pace, like any other first touch.
      if (t.kind === "sent") await db.query("INSERT INTO build_block_outcomes (tenant_id, user_id, account_id, outcome, created_at) VALUES ($1, app_user_id(), $2, 'sent', $3)", [req.ctx.tenantId, id, at]);
      if (t.kind === "replied") {
        for (const name of [t.person, t.referredTo].filter((n): n is string => !!n)) await db.query(
          `INSERT INTO plan_stakeholders (tenant_id, plan_id, name, source) SELECT $1, p.id, $3, 'rep' FROM account_plans p WHERE p.account_id = $2
             AND NOT EXISTS (SELECT 1 FROM plan_stakeholders s WHERE s.plan_id = p.id AND lower(s.name) = lower($3))`, [req.ctx.tenantId, id, name]);
        if (t.outcome === "talked") {
          await saveReplies(db, req.ctx, bet);
          await readReply(db, req.ctx, id, before, x, row.id, t.person, t.note!);
        }
      }
      if (t.kind === "warm" && gateway) { const l = (await load(db, id, at))!; await makeApproach(db, req.ctx, id, l, l.a.bets.find((b) => b.id === bet)!); }
      await audit(db, req.ctx, { actorType: "user", action: `guide.${t.kind}`, entityType: "account", entityId: id, details: { bet, ...(t.kind === "replied" ? { outcome: t.outcome } : {}) } });
      return reply.code(201).send(await view(db, id));
    }));

  /** Takes back something recorded by mistake. A reply already saved to a deal stays, because the deal relies on it. */
  app.delete<{ Params: { id: string; touch: string } }>("/accounts/:id/guide/touches/:touch", (req, reply) =>
    inContext(req, async (db) => {
      const { id, touch } = req.params;
      if (!uuid.safeParse(touch).success || !(await editable(db, id))) return reply.code(404).send(MISSING);
      const gone = (await db.query<{ kind: string; at: Date }>("DELETE FROM bet_touches WHERE id = $1 AND account_id = $2 AND NOT evidence_saved RETURNING kind, at", [touch, id])).rows[0];
      if (!gone) return reply.code(409).send({ error: "That reply is already on the deal, so it can't be undone here" });
      if (gone.kind === "sent") await db.query("DELETE FROM build_block_outcomes WHERE account_id = $1 AND user_id = app_user_id() AND outcome = 'sent' AND created_at = $2", [id, gone.at]);
      await audit(db, req.ctx, { actorType: "user", action: "guide.undo", entityType: "account", entityId: id, details: { kind: gone.kind } });
      return view(db, id);
    }));

  /** One short email for the rep to send themselves. Nothing is sent from here. */
  app.post<{ Params: { id: string; bet: string } }>("/accounts/:id/guide/bets/:bet/email", (req, reply) =>
    inContext(req, async (db) => {
      const v = emailBody.safeParse(req.body), id = req.params.id;
      if (!v.success) return reply.code(400).send({ error: "Pick who it's for" });
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      const l = (await load(db, id, now()))!, x = l.a.bets.find((b) => b.id === req.params.bet);
      if (!x) return reply.code(404).send(NO_BET);
      const w = betView(l, x, now()), { kind, person, instruction, current } = v.data, p = productOf(l, x);
      const rep = (await db.query<{ name: string }>("SELECT name FROM users WHERE id = app_user_id()")).rows[0]!.name;
      const known = [...w.approach.people, ...l.people].find((m) => m.name.toLowerCase() === person?.toLowerCase());
      const to = person ? { name: person, title: known?.title ?? null } : null;
      const question = kind === "after_reply" ? w.next?.ask ?? null : kind === "share" ? null : w.approach.opener;
      const warm = x.touches.filter((t) => t.kind === "warm");
      const given = [
        ...(x.why_now ? [`Read in public: ${x.why_now.text} "${x.why_now.quote}"`] : []), ...(kind === "after_reply" ? [] : x.reasons.map((r) => `Read in public: ${r.text}`)),
        ...(kind === "share" ? (p?.proof ?? []).map((r) => `A customer story to share: ${r.text}${r.url ? ` (${r.url})` : ""}`) : []),
        ...(kind === "after_reply" ? w.said.map((s) => `${s.who ?? "They"} said: ${s.text}`) : []),
        ...(kind === "intro" ? [`Who we'd like to meet: ${w.approach.people.filter((m) => m.name !== person).map((m) => `${m.name}${m.title ? `, ${m.title}` : ""}`).join("; ") || `whoever runs ${x.unit}`}`, ...warm.filter((t) => t.note).map((t) => `How they know each other: ${t.note}`)] : []),
      ];
      const draft = gateway
        ? (await gateway.run(db, req.ctx, writeOutreachV1, { kind, account: l.b.account.name, repName: rep, seller: l.b.profile?.name ?? "our products", to, facts: given, question, instruction: instruction || null, current: current ?? null }, refs(x.deal_id ? [x.deal_id] : [], id))).output
        : plainEmail(kind, l.b.account.name, x, to?.name ?? null, rep, question, p?.proof[0] ?? null);
      return { ...draft, to: to && { ...to, email: known && "email" in known ? known.email : null }, unsourced: unsourcedNumbers(draft, [...given, question ?? "", l.b.account.name, instruction ?? ""]) };
    }));

  // ---------- Shared ----------

  /** The research and the buyer's words, ready for Claude. Null when there's nothing to read. */
  async function material(db: Db, id: string): Promise<{ input: LearnInput; deals: string[] } | null> {
    const r = await research(db, id), said = await buyerWords(db, id);
    if (!r.rows.length && !said.rows.length) return null;
    const b = (await loadBuild(db, id))!, profile = profileFor(await loadProfiles(db), b.profile?.id);
    return { deals: said.deals, input: {
      accountName: b.account.name, seller: profile?.name ?? "our products", pitch: profile?.pitch ?? "", motion: b.motion, owned: [...new Set(b.cells.filter((c) => c.status === "owned").map((c) => c.product))],
      notes: r.notes, sources: r.sources, evidence: said.rows } };
  }

  /** The saved bet behind an id. An open deal becomes a bet the first time it's worked on. */
  async function own(db: Db, ctx: RequestContext, accountId: string, id: string): Promise<string | null> {
    if (!id.startsWith("deal:")) return (await db.query<{ id: string }>("SELECT id FROM account_bets WHERE id::text = $1 AND account_id = $2 AND dropped_at IS NULL", [id, accountId])).rows[0]?.id ?? null;
    const dealId = id.slice(5);
    const have = (await db.query<{ id: string }>("SELECT id FROM account_bets WHERE deal_id::text = $1 AND account_id = $2", [dealId, accountId])).rows[0];
    if (have) return have.id;
    return (await db.query<{ id: string }>(
      `INSERT INTO account_bets (tenant_id, account_id, unit, statement, origin, deal_id, created_by)
       SELECT $1, d.account_id, d.name || CASE WHEN EXISTS (SELECT 1 FROM account_bets b WHERE b.account_id = d.account_id AND b.unit = d.name) THEN ' (deal)' ELSE '' END, 'You already have an open deal here.', 'rep', d.id, app_user_id()
       FROM deals d WHERE d.id::text = $2 AND d.account_id = $3 AND NOT d.is_closed RETURNING id`, [ctx.tenantId, dealId, accountId])).rows[0]?.id ?? null;
  }

  /** Copies what the rep heard to the deal, as "To confirm". The buyer confirms it from there. */
  async function saveReplies(db: Db, ctx: RequestContext, bet: string) {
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

  const facts = (l: Loaded, x: Bet): BetFacts => ({ unit: x.unit, statement: x.statement, whyNow: x.why_now?.text ?? null, reasons: x.reasons.map(asText), against: x.against.map(asText), product: productOf(l, x)?.name ?? null });

  /** Says what a reply changes. If Claude can't, the note is saved all the same and the usual next question stands. */
  async function readReply(db: Db, ctx: RequestContext, id: string, l: Loaded, x: Bet, touch: string, person: string, note: string) {
    const next = aheadOf(x.verified).next;
    if (!gateway || !next) return;
    try {
      await db.query("SAVEPOINT reading");
      const { output } = await gateway.run(db, ctx, readReplyV1, {
        accountName: l.b.account.name, bet: facts(l, x), person, note, earlier: x.touches.filter((t) => t.outcome === "talked").map((t) => t.note!), nextTopic: TOPIC[next.key] ?? next.key, usualQuestion: next.key === "why_change" ? usual(l, x) ?? next.ask : next.ask,
      }, refs(x.deal_id ? [x.deal_id] : [], id));
      if (output.question) await db.query("UPDATE bet_touches SET reading = $2 WHERE id = $1", [touch, JSON.stringify({ topic: next.key, ...output })]);
      await db.query("RELEASE SAVEPOINT reading");
    } catch (err) {
      await db.query("ROLLBACK TO SAVEPOINT reading");
      app.log.warn({ err }, "couldn't read the reply");
    }
  }
};

const TOPIC: Partial<Record<QuestionKey, string>> = { why_change: "whether this is a problem worth fixing", worth: "what the problem costs them", decider: "who signs", criteria: "how they'd test a solution", process: "how they buy" };

/** Emails without Claude. */
function plainEmail(kind: EmailKind, account: string, x: Bet, to: string | null, rep: string, question: string | null, proof: { text: string; url: string | null } | null): { subject: string; body: string } {
  const hi = to ? `${firstName(to)},` : "Hi,", bye = `\n\n${firstName(rep)}`, q = question ?? "How do you handle this today?";
  const saw = x.why_now ? `I read this about ${account}: "${x.why_now.quote}"\n\n` : "";
  switch (kind) {
    case "share": return { subject: `Something useful for ${x.unit}`, body: `${hi}\n\n${proof ? `This may be useful for your team: ${proof.text}${proof.url ? ` ${proof.url}` : ""}` : "[Add something useful to them here.]"}\n\nNo need to reply.${bye}` };
    case "second": return { subject: `A question about ${x.unit}`, body: `${hi}\n\n${saw}${q}\n\nIf someone else looks after this, I'd be glad to know who.${bye}` };
    case "intro": return { subject: `Do you know who runs ${x.unit}?`, body: `${hi}\n\nI'd like to speak with whoever runs ${x.unit} at ${account}. Would you introduce us?\n\nYou could forward this: I'd like to ask how they handle this today, and it would take 15 minutes.${bye}` };
    case "after_reply": return { subject: "Thank you, and one question", body: `${hi}\n\nThank you for talking with me. One thing I'd like to understand better: ${q.charAt(0).toLowerCase() + q.slice(1)}${bye}` };
    default: return { subject: `A question about ${x.unit}`, body: `${hi}\n\n${saw}${q}\n\nA short answer is perfect.${bye}` };
  }
}
