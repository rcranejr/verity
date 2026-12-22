import { LEADER_ROLES } from "@verity/core";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  benchmarks, chainOf, classify, pluralName, inherit, personalityLabel, personalityMoves, personalityWarnings, resolve, triggerFor,
  type AccountFacts, type Resolved, type TraitKind, type VNode, type VTrait,
} from "@verity/core";
import { audit, type Db } from "@verity/db";
import { draftVerticalV1, type AiGateway } from "@verity/ai";
import { adapterFor, type ConnectionDeps } from "@verity/crm";
import type { InContext } from "../app.js";
import { loadPlan } from "./accounts.js";
import { buildCockpit } from "./cockpit.js";

const uuid = z.string().uuid();
const DAY = 86_400_000;
const KINDS = ["role", "buying", "step", "calendar", "trigger", "measure", "proof", "objection"] as const;
const LEADERS: string[] = LEADER_ROLES;
const STUDIO = ["revops", "admin"];

// ------------------------------------------------------------------------------------------- the library

export async function loadLibrary(db: Db) {
  const nodes: VNode[] = (await db.query(
    "SELECT id, parent_id, key, name, level, naics, synonyms, size_unit, norms, status FROM vertical_nodes ORDER BY level, name")).rows
    .map((n) => ({ id: n.id, parentId: n.parent_id, key: n.key, name: n.name, level: n.level, naics: n.naics, synonyms: n.synonyms, sizeUnit: n.size_unit, norms: n.norms, status: n.status }));
  const traits: VTrait[] = (await db.query(
    `SELECT t.id, t.node_id, t.key, t.kind, coalesce(v.name, t.key) AS term, t.text, t.strength, t.min_size, t.max_size, t.rule, t.source, t.origin, t.status
     FROM vertical_traits t LEFT JOIN vocab_terms v ON v.id = t.term_id ORDER BY t.kind, t.text`)).rows
    .map((t) => ({ id: t.id, nodeId: t.node_id, key: t.key, kind: t.kind, term: t.term, text: t.text, strength: t.strength, minSize: t.min_size, maxSize: t.max_size, rule: t.rule, source: t.source, origin: t.origin, status: t.status }));
  return { nodes, traits };
}
type Library = Awaited<ReturnType<typeof loadLibrary>>;

/** Text Selverity knows about the account, for classification: the plan, white space and research. */
async function accountText(db: Db, accountId: string) {
  const r = (await db.query<{ t: string | null }>(
    `SELECT concat_ws(' ', p.current_state, p.future_state, p.relationship_history, p.snapshot::text,
       (SELECT string_agg(business_unit || ' ' || coalesce(unit_note, ''), ' ') FROM white_space w WHERE w.account_id = $1)) AS t
     FROM accounts a LEFT JOIN account_plans p ON p.account_id = a.id WHERE a.id = $1`, [accountId])).rows[0];
  return r?.t ?? "";
}

/** The account's place in the taxonomy. Kept once a person has confirmed it; otherwise worked out again each day or when the library changes. */
export async function ensureClassification(db: Db, accountId: string, lib: Library, at: Date, force = false) {
  const row = (await db.query("SELECT * FROM account_classifications WHERE account_id = $1", [accountId])).rows[0];
  const nodeOk = row?.node_id ? lib.nodes.some((n) => n.id === row.node_id && n.status === "published") : false;
  if (row && (row.confirmed_by || (!force && nodeOk && at.getTime() - new Date(row.classified_at).getTime() < DAY))) return row;
  const a = (await db.query("SELECT name, industry, website FROM accounts WHERE id = $1", [accountId])).rows[0];
  if (!a) return null;
  const c = classify({ name: a.name, industry: a.industry, website: a.website, text: await accountText(db, accountId) }, lib.nodes);
  const tenant = (await db.query("SELECT tenant_id FROM accounts WHERE id = $1", [accountId])).rows[0]!.tenant_id;
  return (await db.query(
    `INSERT INTO account_classifications (account_id, tenant_id, node_id, confidence, clues, options, classified_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (account_id) DO UPDATE SET node_id = EXCLUDED.node_id, confidence = EXCLUDED.confidence, clues = EXCLUDED.clues, options = EXCLUDED.options, classified_at = EXCLUDED.classified_at
     WHERE account_classifications.confirmed_by IS NULL RETURNING *`,
    [accountId, tenant, c.nodeId, c.confidence, JSON.stringify(c.clues), JSON.stringify(c.options), at])).rows[0]
    ?? (await db.query("SELECT * FROM account_classifications WHERE account_id = $1", [accountId])).rows[0];
}

async function factsFor(db: Db, accountId: string, at: Date) {
  const p = await loadPlan(db, accountId);
  if (!p) return null;
  const [mutual, signals, states, acc] = await Promise.all([
    db.query<{ text: string }>("SELECT text FROM mutual_plan_steps WHERE account_id = $1", [accountId]),
    db.query<{ headline: string }>("SELECT headline FROM account_signals WHERE account_id = $1 AND dismissed_by IS NULL AND occurred_at > $2 ORDER BY occurred_at DESC", [accountId, new Date(at.getTime() - 180 * DAY)]),
    db.query<{ trait_id: string; state: "different" | "confirmed"; note: string | null }>("SELECT trait_id, state, note FROM account_trait_states WHERE account_id = $1", [accountId]),
    db.query<{ size_value: number | null }>("SELECT size_value FROM accounts WHERE id = $1", [accountId]),
  ]);
  const facts: AccountFacts = {
    accountName: p.account.name, size: acc.rows[0]?.size_value ?? null,
    stakeholders: p.stakeholders.map((s: { name: string; title: string | null; contacted: boolean; confirmed_role: string | null; email?: string | null }) =>
      ({ name: s.name, title: s.title, contacted: s.contacted, role: s.confirmed_role })),
    steps: [...mutual.rows.map((s) => s.text), ...p.steps.map((s: { text: string }) => s.text), ...(p.plan?.relationship_history ? [p.plan.relationship_history] : [])],
    signals: signals.rows,
    states: new Map(states.rows.map((s) => [s.trait_id, { state: s.state, note: s.note }])),
  };
  return { p, facts };
}

/** The whole personality of one account: where it sits, its traits checked against the evidence, and what that changes. */
export async function personalityFor(db: Db, accountId: string, at: Date, lib?: Library) {
  lib ??= await loadLibrary(db);
  const cls = await ensureClassification(db, accountId, lib, at);
  const f = await factsFor(db, accountId, at);
  if (!f) return null;
  const node = cls?.node_id ? lib.nodes.find((n) => n.id === cls.node_id) : undefined;
  if (!node) return { classification: cls, node: null, chain: [], label: null, traits: [] as Resolved[], moves: [], warnings: [], norms: {}, sizeUnit: null, facts: f.facts, plan: f.p };
  const inh = inherit(node.id, lib.nodes, lib.traits);
  const traits = resolve(inh.traits, f.facts);
  const open = f.p.deals.filter((d: { is_closed: boolean }) => !d.is_closed)[0] as { id: string; close_date: Date | string | null } | undefined;
  let deal: { closeDate: string | null; startedAt: Date | null } | null = null;
  if (open) {
    const s = (await db.query<{ at: Date | null }>(
      `SELECT least((SELECT min(entered_at) FROM deal_stage_history WHERE deal_id = $1), (SELECT min(occurred_at) FROM evidence WHERE deal_id = $1), (SELECT min(occurred_at) FROM activities WHERE deal_id = $1)) AS at`, [open.id])).rows[0];
    deal = { closeDate: open.close_date ? new Date(open.close_date).toISOString().slice(0, 10) : null, startedAt: s?.at ? new Date(s.at) : null };
  }
  return {
    classification: cls, node, chain: inh.chain.map((n) => ({ id: n.id, name: n.name, level: n.level })),
    label: personalityLabel(traits, node.name), traits,
    moves: personalityMoves(traits, f.facts, node.name, inh.sizeUnit, !!open),
    warnings: personalityWarnings(traits, inh.norms, node.name, deal),
    norms: inh.norms, sizeUnit: inh.sizeUnit, facts: f.facts, plan: f.p,
  };
}

async function canEdit(db: Db, accountId: string) {
  return (await db.query(
    `SELECT 1 FROM accounts a WHERE a.id = $1 AND (a.owner_id = app_user_id()
       OR EXISTS (SELECT 1 FROM account_team t WHERE t.account_id = a.id AND t.user_id = app_user_id())
       OR app_user_role() IN ('manager','vp','cro','cco','revops','admin'))`, [accountId])).rowCount! > 0;
}
const roleOf = async (db: Db) => (await db.query<{ role: string }>("SELECT app_user_role()::text AS role")).rows[0]!.role;

// ------------------------------------------------------------------------------------------- moves and asks

/** Account plan gaps, keyed by claim, and how to ask about each one. */
const GAP_ASK: Record<string, { question: string | null; who: "champion" | "economic_buyer"; channel: "email" | "meeting" | "call"; subject: string; ask: (first: string, ctx: { account: string; value: string | null }) => string }> = {
  date: { question: "process", who: "champion", channel: "meeting", subject: "Walking through the sign-off",
    ask: (n) => `${n}, could you walk me through what happens between your yes and a signed order form: who signs, in what order, and how long legal takes?` },
  goal: { question: "why_change", who: "champion", channel: "call", subject: "In your words",
    ask: (n) => `${n}, in your own words, what\u2019s the main thing you need this to fix, and why now?` },
  cost: { question: "worth", who: "economic_buyer", channel: "email", subject: "Checking one number",
    ask: (n, c) => c.value ? `${n}, we estimated this is worth about ${c.value} a year to ${c.account}. Does that match what you see, or is it higher?` : `${n}, roughly what does this problem cost ${c.account} a year today?` },
  champ: { question: "champion", who: "champion", channel: "call", subject: "Bringing in the right people",
    ask: (n) => `${n}, would you be open to setting up time with the people who need to sign off, before we finalize, so nothing surprises them?` },
  signs: { question: "decider", who: "champion", channel: "email", subject: "Quick check on sign-off",
    ask: (n) => `${n}, who needs to sign off on this, and in what order?` },
};
const money = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M` : `$${Math.round(n / 1000)}K`);
const firstName = (n: string | null | undefined) => (n ?? "").split(" ")[0] || "Hi";
const SOURCE: Record<string, "email" | "meeting" | "call" | "rep_entry"> = { email: "email", meeting: "meeting", call: "call", task: "rep_entry" };

export async function movesFor(db: Db, accountId: string, at: Date) {
  const cockpit = await buildCockpit(db, accountId, at);
  if (!cockpit) return null;
  const pers = await personalityFor(db, accountId, at);
  const people = (pers?.plan.stakeholders ?? []).map((s: { name: string; title: string | null; confirmed_role: string | null; contacted: boolean; email: string | null }) =>
    ({ name: s.name, title: s.title, role: s.confirmed_role, contacted: s.contacted, email: s.email ?? null }));
  const champ = people.find((s) => s.role === "champion") ?? people.find((s) => s.contacted) ?? null;
  const eb = people.find((s) => s.role === "economic_buyer") ?? champ;
  const annual = (pers?.plan.valueItems ?? []).filter((v: { kind: string }) => v.kind === "annual").reduce((a: number, v: { amount: number }) => a + v.amount, 0);
  const asks = (await db.query(
    `SELECT a.*, u.name AS asked_by FROM account_asks a JOIN users u ON u.id = a.user_id WHERE a.account_id = $1 ORDER BY a.asked_at DESC`, [accountId])).rows;
  const latest = new Map<string, any>();
  for (const a of asks) if (!latest.has(a.move_key)) latest.set(a.move_key, a);
  const node = pers?.node ?? null;
  const usualFor = (key: string) => {
    // A gap that the profile also calls usual gets the profile's tag: the close plan and the people who sign.
    if (!pers?.traits.length || !node) return null;
    const low = (t: string) => (/^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t);
    if (key === "date" || key === "signs") { const b = pers.traits.find((t) => t.kind === "buying"); return b ? `Usual for ${pluralName(node.name)}: ${low(b.text)}.` : null; }
    if (key === "cost") { const m = [...pers.traits].reverse().find((t) => t.kind === "measure"); return m ? `They measure it as ${low(m.text)}. Ask in those terms.` : null; }
    if (key.startsWith("meet-")) { const r = pers.traits.find((t) => t.kind === "role" && t.state !== "confirmed") ?? pers.traits.find((t) => t.kind === "buying"); return r ? `Usual for ${pluralName(node.name)}: ${low(r.text)}.` : null; }
    return null;
  };
  const stateOf = (a: any) => (!a || a.status === "reopened" ? "not" : a.status);
  const gapMoves = cockpit.cockpit.gaps.map((g: { id: string; chapter: string; title: string; gain: number; status: string; stake: string; target: string }) => {
    // "Kevin Wu, CIO: never met": ask the champion for the introduction.
    const meet = g.id.startsWith("meet-") ? g.title.split(":")[0]! : null;
    const spec = GAP_ASK[g.id] ?? (meet ? { question: null, who: "champion" as const, channel: "call" as const, subject: `Meeting ${meet.split(",")[0]}`,
      ask: (n: string) => `${n}, could you introduce us to ${meet.split(",")[0]} before we finalize? At this stage it helps if nothing surprises them.` } : undefined);
    const who = spec ? (spec.who === "economic_buyer" ? eb : champ) : null;
    const a = latest.get(g.id);
    return {
      key: g.id, source: "gap" as const, chapter: g.chapter, title: g.title, gain: g.gain, stake: g.stake, atRisk: g.status === "at_risk",
      sprint: g.target === "build", usual: usualFor(g.id), why: cockpit.cockpit.thesis.find((t: { id: string }) => t.id === g.id)?.evidence ?? null,
      person: who?.name ?? null, channel: spec?.channel ?? null, subject: spec?.subject ?? null,
      ask: spec ? spec.ask(firstName(who?.name), { account: cockpit.account.name, value: annual ? money(annual) : null }) : null,
      state: stateOf(a), lastAsk: a ? askView(a) : null,
    };
  });
  const traitMoves = (pers?.moves ?? []).map((m) => {
    const a = latest.get(m.id);
    return { key: m.id, source: "trait" as const, chapter: m.chapter, title: m.title, gain: null, stake: cockpit.deal ? `${money(cockpit.deal.amount)} deal` : "", atRisk: false,
      sprint: false, usual: m.usual, why: m.why, person: m.person, channel: m.channel, subject: m.subject, ask: m.ask, state: stateOf(a), lastAsk: a ? askView(a) : null };
  });
  // Signals check: things heard from outside (posts, filings, job ads) that nobody at the account has said to us yet.
  const inits = (await db.query<{ id: string; title: string; outside_quote: string | null; outside_source: string | null; status: "ask" | "risk" }>(
    "SELECT id, title, outside_quote, outside_source, status FROM account_initiatives WHERE account_id = $1 AND status IN ('ask','risk') ORDER BY created_at", [accountId])).rows;
  const signalMoves = inits.map((i) => {
    const key = `init:${i.id}`, a = latest.get(key);
    const src = (i.outside_source ?? "a public source").split(" \u00b7 ");
    const seen = src.length > 1 ? `${src[0]}\u2019s ${src[1]} post` : src[0]!;
    const topic = i.title.charAt(0).toLowerCase() + i.title.slice(1);
    return { key, source: "signal" as const, chapter: i.status === "risk" ? "Signals check \u00b7 risk" : "Signals check", gain: null, stake: cockpit.deal ? `${money(cockpit.deal.amount)} deal` : "", atRisk: i.status === "risk",
      title: i.status === "risk" ? `Check the risk: ${topic}` : `Confirm: ${topic}`, sprint: false, usual: null,
      why: `${i.outside_source ?? "Outside"}: \u201c${(i.outside_quote ?? i.title).replace(/[.!]+$/, "")}\u201d. Nobody at ${cockpit.account.name} has said this to you yet, so it doesn\u2019t count.`,
      person: champ?.name ?? null, channel: "call" as const, subject: i.title,
      ask: i.status === "risk"
        ? `${firstName(champ?.name)}, I saw ${seen} about ${topic}. Does that change anything on your side for our project?`
        : `${firstName(champ?.name)}, I saw ${seen} about ${topic}. Is that a priority for you this year, and how does it connect to what we\u2019re working on?`,
      state: stateOf(a), lastAsk: a ? askView(a) : null };
  });
  // Asks that were verified drop out of the gaps by themselves; trait asks stay until confirmed.
  const moves = [...gapMoves, ...traitMoves, ...signalMoves].filter((m) => m.state !== "verified");
  const nextCall = cockpit.deal ? (await db.query<{ subject: string | null; occurred_at: Date; kind: string }>(
    "SELECT subject, occurred_at, kind FROM activities WHERE deal_id = $1 AND kind IN ('meeting','call') AND occurred_at > $2 ORDER BY occurred_at LIMIT 1", [cockpit.deal.id, at])).rows[0] ?? null : null;
  const crm = (await db.query("SELECT 1 FROM crm_connections WHERE provider = 'hubspot' LIMIT 1")).rowCount! > 0;
  return {
    account: { id: cockpit.account.id, name: cockpit.account.name }, deal: cockpit.deal,
    truth: cockpit.cockpit.truth, available: cockpit.cockpit.available,
    personality: pers?.node ? {
      label: pers.label, node: pers.node.name, chain: pers.chain, confidence: pers.classification?.confidence ?? null, confirmed: !!pers.classification?.confirmed_by,
      traits: pers.traits.filter((t) => ["buying", "role", "step", "calendar", "trigger", "measure", "proof"].includes(t.kind)).slice(0, 12)
        .map((t) => ({ id: t.id, kind: t.kind, term: t.term, text: t.text, state: t.state, evidence: t.evidence, fromNode: t.fromNode })),
      warnings: pers.warnings,
    } : null,
    people, moves,
    inFlight: asks.filter((a) => a.status === "asked" || a.status === "answered").map(askView),
    nextCall: nextCall ? { subject: nextCall.subject, at: nextCall.occurred_at, kind: nextCall.kind } : null,
    hubspot: crm && !!cockpit.deal,
    canSeeEngine: LEADERS.includes(await roleOf(db)),
  };
}

function askView(a: any) {
  return { id: a.id, moveKey: a.move_key, person: a.person_name, channel: a.channel, text: a.ask_text, status: a.status, askedAt: a.asked_at,
    askedBy: a.asked_by ?? null, answer: a.answer_text, answerFrom: a.answer_from, answeredAt: a.answered_at, toConfirm: a.status === "answered" && !!a.evidence_id, dealId: a.deal_id, crmTaskId: a.crm_task_id };
}

// ------------------------------------------------------------------------------------------- routes

const askBody = z.object({ moveKey: z.string().min(2).max(60), personName: z.string().max(200).nullable(), channel: z.enum(["email", "meeting", "call", "task"]),
  askText: z.string().min(3).max(2000), subject: z.string().max(200).optional() });
const answerBody = z.object({ text: z.string().min(2).max(4000), from: z.string().min(1).max(200) });
const traitState = z.object({ state: z.enum(["different", "clear"]), note: z.string().max(300).nullable().optional() });
const placeBody = z.object({ nodeId: z.string().uuid() });
const nodeBody = z.object({ parentId: z.string().uuid(), name: z.string().min(2).max(80), naics: z.array(z.string().regex(/^\d{2,6}$/)).max(10).default([]),
  synonyms: z.array(z.string().min(2).max(60)).max(20).default([]), sizeUnit: z.string().max(30).nullable().optional() });
const nodeEdit = z.object({ name: z.string().min(2).max(80).optional(), naics: z.array(z.string().regex(/^\d{2,6}$/)).max(10).optional(),
  synonyms: z.array(z.string().min(2).max(60)).max(20).optional(), sizeUnit: z.string().max(30).nullable().optional(), draftStep: z.number().int().min(1).max(6).optional() });
const traitBody = z.object({ kind: z.enum(KINDS), term: z.string().min(2).max(60), text: z.string().min(5).max(200), strength: z.enum(["always", "usual", "sometimes"]).default("usual"),
  match: z.string().max(120).nullable().optional(), months: z.array(z.number().int().min(1).max(12)).max(12).nullable().optional() });
const traitEdit = z.object({ status: z.enum(["accepted", "dropped", "draft"]).optional(), text: z.string().min(5).max(200).optional(), strength: z.enum(["always", "usual", "sometimes"]).optional(),
  minSize: z.number().int().min(0).nullable().optional() });
const playsBody = z.object({ plays: z.array(z.object({ triggerKey: z.string().min(2).max(80), product: z.string().min(2).max(120), opener: z.string().min(5).max(400) })).max(30) });

export const personalityRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date; gateway?: AiGateway; crm?: { deps: ConnectionDeps } }> = async (app, { inContext, now, gateway, crm }) => {
  /** The rep's view of the account plan's moves: gaps, what the profile adds, who to ask and how, and asks in flight. */
  app.get<{ Params: { id: string } }>("/accounts/:id/moves", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Account not found" });
      return (await movesFor(db, req.params.id, now())) ?? reply.code(404).send({ error: "Account not found" });
    }),
  );

  /** "Not true here": the rep's word wins over the profile for this account. "clear" takes it back. */
  app.post<{ Params: { id: string; tid: string } }>("/accounts/:id/traits/:tid", (req, reply) =>
    inContext(req, async (db) => {
      const b = traitState.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success || !uuid.safeParse(req.params.tid).success) return reply.code(400).send({ error: "Invalid change" });
      if (!(await canEdit(db, req.params.id))) return reply.code(404).send({ error: "Account not found, or you can't change it" });
      if (!(await db.query("SELECT 1 FROM vertical_traits WHERE id = $1", [req.params.tid])).rowCount) return reply.code(404).send({ error: "Trait not found" });
      if (b.data.state === "clear") await db.query("DELETE FROM account_trait_states WHERE account_id = $1 AND trait_id = $2", [req.params.id, req.params.tid]);
      else await db.query(
        `INSERT INTO account_trait_states (tenant_id, account_id, trait_id, state, note, set_by, set_at) VALUES ($1,$2,$3,'different',$4,app_user_id(),$5)
         ON CONFLICT (account_id, trait_id) DO UPDATE SET state = 'different', note = EXCLUDED.note, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at`,
        [req.ctx.tenantId, req.params.id, req.params.tid, b.data.note ?? null, now()]);
      await audit(db, req.ctx, { actorType: "user", action: "personality.trait_state", entityType: "account", entityId: req.params.id, details: { traitId: req.params.tid, state: b.data.state } });
      return movesFor(db, req.params.id, now());
    }),
  );

  /** A person decides which vertical the account is in. */
  app.post<{ Params: { id: string } }>("/accounts/:id/classification", (req, reply) =>
    inContext(req, async (db) => {
      const b = placeBody.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Pick a vertical" });
      if (!(await canEdit(db, req.params.id))) return reply.code(404).send({ error: "Account not found, or you can't change it" });
      const node = (await db.query("SELECT id, name FROM vertical_nodes WHERE id = $1 AND status = 'published'", [b.data.nodeId])).rows[0];
      if (!node) return reply.code(400).send({ error: "That vertical isn't published" });
      await ensureClassification(db, req.params.id, await loadLibrary(db), now());
      await db.query("UPDATE account_classifications SET node_id = $2, confidence = 100, confirmed_by = app_user_id(), classified_at = $3 WHERE account_id = $1", [req.params.id, node.id, now()]);
      await audit(db, req.ctx, { actorType: "user", action: "personality.classify", entityType: "account", entityId: req.params.id, details: { nodeId: node.id } });
      return { ok: true, node: node.name };
    }),
  );

  /** Send an ask. Email and meetings open in the rep's own mailbox; Selverity records it here. A task can go to HubSpot. */
  app.post<{ Params: { id: string } }>("/accounts/:id/asks", (req, reply) =>
    inContext(req, async (db) => {
      const b = askBody.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid ask" });
      if (!(await canEdit(db, req.params.id))) return reply.code(404).send({ error: "Account not found, or you can't change it" });
      const deal = (await db.query<{ id: string; crm_id: string | null }>("SELECT id, crm_id FROM deals WHERE account_id = $1 AND NOT is_closed ORDER BY amount DESC LIMIT 1", [req.params.id])).rows[0];
      let crmTask: { ok: boolean; message: string; id?: string } | null = null;
      if (b.data.channel === "task") {
        const real = deal?.crm_id && !deal.crm_id.startsWith("demo") && (await db.query("SELECT 1 FROM crm_connections WHERE provider = 'hubspot'")).rowCount;
        if (!real || !crm) crmTask = { ok: false, message: "No HubSpot deal to attach it to, so it\u2019s saved as a Selverity task." };
        else {
          try {
            const adapter = await adapterFor(db, "hubspot", crm.deps);
            if (!adapter.createTask) throw new Error("This CRM can\u2019t create tasks yet");
            const t = await adapter.createTask({ dealCrmId: deal!.crm_id!, subject: b.data.subject ?? "Ask the buyer", body: b.data.askText, dueAt: new Date(now().getTime() + DAY) });
            crmTask = { ok: true, message: "Task created in HubSpot for tomorrow.", id: t.crmId };
          } catch (e) { crmTask = { ok: false, message: `Couldn\u2019t create it in HubSpot (${(e as Error).message}). Saved as a Selverity task.` }; }
        }
      }
      const row = (await db.query(
        `INSERT INTO account_asks (tenant_id, account_id, deal_id, user_id, move_key, person_name, channel, ask_text, crm_task_id, asked_at)
         VALUES ($1,$2,$3,app_user_id(),$4,$5,$6,$7,$8,$9) RETURNING id`,
        [req.ctx.tenantId, req.params.id, deal?.id ?? null, b.data.moveKey, b.data.personName, b.data.channel, b.data.askText, crmTask?.id ?? null, now()])).rows[0]!;
      await audit(db, req.ctx, { actorType: "user", action: "ask.sent", entityType: "account", entityId: req.params.id, details: { moveKey: b.data.moveKey, channel: b.data.channel } });
      return reply.code(201).send({ id: row.id, crmTask, moves: await movesFor(db, req.params.id, now()) });
    }),
  );

  /** Whether a call, meeting or email we hold has someone at this account saying these words. */
  const saidByBuyer = async (db: Db, accountId: string, text: string) => {
    const flat = (s: string) => ` ${s.toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
    const words = flat(text);
    if (words.trim().split(" ").length < 3) return false;
    const held = (await db.query<{ t: string }>(
      `SELECT string_agg(t.text, ' ' ORDER BY t.seq) AS t FROM transcript_lines t JOIN calls c ON c.id = t.call_id JOIN deals d ON d.id = c.deal_id
         WHERE d.account_id = $1 AND t.side = 'buyer' GROUP BY t.call_id
       UNION ALL SELECT e.quote FROM evidence e JOIN deals d ON d.id = e.deal_id
         WHERE d.account_id = $1 AND e.status = 'verified' AND e.created_by <> 'user' AND e.source_type <> 'rep_entry' AND e.quote IS NOT NULL`, [accountId])).rows;
    return held.some((h) => flat(h.t).includes(words));
  };

  const loadAsk = async (db: Db, id: string) => uuid.safeParse(id).success ? (await db.query("SELECT * FROM account_asks WHERE id = $1", [id])).rows[0] : undefined;

  /** Their reply, pasted or picked from a call. It doesn't count until someone confirms it is the buyer's own words. */
  app.post<{ Params: { id: string } }>("/asks/:id/answer", (req, reply) =>
    inContext(req, async (db) => {
      const b = answerBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Paste their reply and say who it\u2019s from" });
      const a = await loadAsk(db, req.params.id);
      if (!a || !(await canEdit(db, a.account_id))) return reply.code(404).send({ error: "Ask not found" });
      await db.query("UPDATE account_asks SET status = 'answered', answer_text = $2, answer_from = $3, answered_at = $4, evidence_id = NULL WHERE id = $1", [a.id, b.data.text.trim(), b.data.from.trim(), now()]);
      return movesFor(db, a.account_id, now());
    }),
  );

  /** Count it: the answer becomes verified evidence on the deal (gaps) or confirms the trait at this account. */
  app.post<{ Params: { id: string } }>("/asks/:id/verify", (req, reply) =>
    inContext(req, async (db) => {
      const a = await loadAsk(db, req.params.id);
      if (!a || !(await canEdit(db, a.account_id))) return reply.code(404).send({ error: "Ask not found" });
      if (a.status !== "answered" || !a.answer_text) return reply.code(409).send({ error: "Log their answer first" });
      let evidenceId: string | null = null;
      const spec = GAP_ASK[a.move_key];
      // A reply someone typed is their word for what the buyer said. It counts only when Selverity has the buyer
      // saying it: in a call, a meeting or an email. Otherwise it's saved "To confirm", and the buyer can confirm it.
      if (!(await saidByBuyer(db, a.account_id, a.answer_text))) {
        if (spec?.question && a.deal_id && !a.evidence_id) {
          evidenceId = (await db.query(
            `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, summary, occurred_at, created_by)
             VALUES ($1,$2,$3,'claimed','rep_entry',$4,$5,$6,$7,'user') RETURNING id`,
            [req.ctx.tenantId, a.deal_id, spec.question, `ask:${a.id}`, a.answer_from, a.answer_text.slice(0, 1000), a.answered_at ?? now()])).rows[0]!.id;
          await db.query("UPDATE account_asks SET evidence_id = $2 WHERE id = $1", [a.id, evidenceId]);
          await audit(db, req.ctx, { actorType: "user", action: "ask.to_confirm", entityType: "account", entityId: a.account_id, details: { moveKey: a.move_key } });
        }
        return { ...(await movesFor(db, a.account_id, now())), toConfirm: { dealId: a.deal_id, from: a.answer_from } };
      }
      if (spec) {
        if (!a.deal_id) return reply.code(409).send({ error: "There\u2019s no open deal to add this to" });
        evidenceId = (await db.query(
          `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
           VALUES ($1,$2,$3,'verified',$4,$5,$6,$7,$8,$9,'user') RETURNING id`,
          [req.ctx.tenantId, a.deal_id, spec.question, SOURCE[a.channel], `ask:${a.id}`, a.answer_from, a.answer_text.slice(0, 1000), `Answer to: ${a.ask_text.slice(0, 160)}`, a.answered_at ?? now()])).rows[0]!.id;
      } else if (a.move_key.startsWith("init:")) {
        // The buyer has now said it themselves: it moves from "heard from outside" to their words.
        await db.query(
          `UPDATE account_initiatives SET inside_quote = $3, inside_source = $4, status = CASE WHEN status = 'risk' THEN 'risk_cleared' ELSE 'verified' END
           WHERE id = $2 AND account_id = $1`,
          [a.account_id, a.move_key.slice(5), a.answer_text.slice(0, 500), `${a.answer_from} \u00b7 ${new Date(a.answered_at ?? now()).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`]);
      } else if (a.move_key.startsWith("trait:")) {
        await db.query(
          `INSERT INTO account_trait_states (tenant_id, account_id, trait_id, state, note, set_by, set_at) VALUES ($1,$2,$3,'confirmed',$4,app_user_id(),$5)
           ON CONFLICT (account_id, trait_id) DO UPDATE SET state = 'confirmed', note = EXCLUDED.note, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at`,
          [req.ctx.tenantId, a.account_id, a.move_key.slice(6), `${a.answer_from}: \u201C${a.answer_text.slice(0, 160)}\u201D`, now()]);
      }
      await db.query("UPDATE account_asks SET status = 'verified', verified_at = $2, evidence_id = $3 WHERE id = $1", [a.id, now(), evidenceId]);
      await audit(db, req.ctx, { actorType: "user", action: "ask.verified", entityType: "account", entityId: a.account_id, details: { moveKey: a.move_key } });
      return movesFor(db, a.account_id, now());
    }),
  );

  app.post<{ Params: { id: string } }>("/asks/:id/reopen", (req, reply) =>
    inContext(req, async (db) => {
      const a = await loadAsk(db, req.params.id);
      if (!a || !(await canEdit(db, a.account_id))) return reply.code(404).send({ error: "Ask not found" });
      await db.query("UPDATE account_asks SET status = 'reopened' WHERE id = $1", [a.id]);
      return movesFor(db, a.account_id, now());
    }),
  );

  /** My asks with no reply after three days, for Today. */
  app.get("/asks/waiting", (req) =>
    inContext(req, async (db) => {
      const rows = (await db.query(
        `SELECT a.id, a.account_id, ac.name AS account, a.person_name, a.channel, a.ask_text, a.asked_at FROM account_asks a JOIN accounts ac ON ac.id = a.account_id
         WHERE a.user_id = app_user_id() AND a.status = 'asked' AND a.asked_at < $1 ORDER BY a.asked_at`, [new Date(now().getTime() - 3 * DAY)])).rows;
      return { asks: rows.map((r) => ({ id: r.id, accountId: r.account_id, account: r.account, person: r.person_name, channel: r.channel, text: r.ask_text,
        days: Math.floor((now().getTime() - new Date(r.asked_at).getTime()) / DAY),
        nudge: `${firstName(r.person_name)}, just floating this back up: ${r.ask_text.replace(/^[A-Z][a-z]+, /, "").replace(/^./, (c: string) => c.toLowerCase())}` })) };
    }),
  );

  // ----------------------------------------------------------------------------------------- engine view (leaders)

  app.get<{ Params: { id: string } }>("/admin/personality/:id", (req, reply) =>
    inContext(req, async (db) => {
      if (!LEADERS.includes(await roleOf(db))) return reply.code(403).send({ error: "This view is for managers and admins" });
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Account not found" });
      const lib = await loadLibrary(db);
      const p = await personalityFor(db, req.params.id, now(), lib);
      if (!p) return reply.code(404).send({ error: "Account not found" });
      const acc = (await db.query("SELECT name, industry, employees, size_value, website FROM accounts WHERE id = $1", [req.params.id])).rows[0];
      const own = p.node ? lib.traits.filter((t) => p.chain.some((c) => c.id === t.nodeId) && t.status === "accepted") : [];
      const states = p.traits.reduce((m, t) => ({ ...m, [t.state]: (m[t.state] ?? 0) + 1 }), {} as Record<string, number>);
      // Closed deals in this vertical (and below it) that this person can see.
      let bench = null;
      if (p.node) {
        const below = new Set([p.node.id]); let grew = true;
        while (grew) { grew = false; for (const n of lib.nodes) if (n.parentId && below.has(n.parentId) && !below.has(n.id)) { below.add(n.id); grew = true; } }
        const closed = (await db.query<{ is_won: boolean; days: number | null; pilot: boolean }>(
          `SELECT d.is_won, (d.close_date - (SELECT min(h.entered_at) FROM deal_stage_history h WHERE h.deal_id = d.id)::date) AS days,
             EXISTS (SELECT 1 FROM mutual_plan_steps m WHERE m.account_id = d.account_id AND m.text ~* 'pilot|trial') AS pilot
           FROM deals d JOIN account_classifications c ON c.account_id = d.account_id WHERE d.is_closed AND c.node_id = ANY($1::uuid[])`, [[...below]])).rows;
        bench = benchmarks(closed.map((d) => ({ won: d.is_won, days: d.days, hadPilot: d.pilot })), p.norms);
      }
      return {
        account: { id: req.params.id, ...acc }, classification: p.classification, node: p.node && { id: p.node.id, name: p.node.name }, chain: p.chain, label: p.label,
        inherited: { total: p.traits.length, byLevel: p.chain.map((c) => ({ name: c.name, n: own.filter((t) => t.nodeId === c.id).length })),
          yours: own.filter((t) => t.origin === "yours").length },
        states, traits: p.traits, moves: p.moves, warnings: p.warnings, norms: p.norms, benchmarks: bench,
      };
    }),
  );

  /** Accounts Selverity is less than 70% sure about, with the places they could go. */
  app.get("/admin/classification-queue", (req, reply) =>
    inContext(req, async (db) => {
      if (!LEADERS.includes(await roleOf(db))) return reply.code(403).send({ error: "This view is for managers and admins" });
      const lib = await loadLibrary(db);
      const accounts = (await db.query<{ id: string; name: string; owner: string | null }>(
        "SELECT a.id, a.name, u.name AS owner FROM accounts a LEFT JOIN users u ON u.id = a.owner_id ORDER BY a.name LIMIT 500")).rows;
      const out = [];
      for (const a of accounts) {
        const c = await ensureClassification(db, a.id, lib, now());
        if (c && !c.confirmed_by && c.confidence < 70) out.push({ id: a.id, name: a.name, owner: a.owner, confidence: c.confidence, options: c.options, current: lib.nodes.find((n) => n.id === c.node_id)?.name ?? null });
      }
      return { accounts: out, total: accounts.length };
    }),
  );

  // ----------------------------------------------------------------------------------------- Vertical Studio (admins and RevOps)

  const studio = async (db: Db, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
    if (!STUDIO.includes(await roleOf(db))) { reply.code(403).send({ error: "Vertical Studio is for admins and RevOps" }); return false; }
    return true;
  };

  /** Suggested changes from the learning loop: a trait two or more reps have marked "Not true here". */
  async function suggestions(db: Db, lib: Library) {
    const counts = (await db.query<{ trait_id: string; overrides: string; reps: string }>("SELECT * FROM vertical_override_counts()")).rows;
    const decided = new Set((await db.query<{ trait_id: string }>("SELECT trait_id FROM vertical_suggestion_decisions")).rows.map((r) => r.trait_id));
    const coverage = new Map((await db.query<{ node_id: string; accounts: string }>("SELECT * FROM vertical_coverage()")).rows.map((r) => [r.node_id, Number(r.accounts)]));
    return counts.filter((c) => Number(c.overrides) >= 2 && Number(c.reps) >= 2 && !decided.has(c.trait_id)).map((c) => {
      const t = lib.traits.find((x) => x.id === c.trait_id);
      if (!t || t.strength === "sometimes") return null;
      const node = lib.nodes.find((n) => n.id === t.nodeId)!;
      const below = lib.nodes.filter((n) => n.id === node.id || chainOf(n.id, lib.nodes).some((x) => x.id === node.id)).reduce((a, n) => a + (coverage.get(n.id) ?? 0), 0);
      return { traitId: t.id, nodeId: node.id, node: node.name, text: t.text,
        head: `${c.reps} reps marked \u201C${t.text}\u201D as not true at ${c.overrides} of ${below} ${pluralName(node.name)}.`,
        detail: "Selverity stops suggesting moves from it if you make it \u201CSometimes\u201D. Their marks stay on those accounts either way.",
        cta: "Make it \u201CSometimes\u201D" };
    }).filter(Boolean);
  }

  app.get("/admin/verticals", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      const lib = await loadLibrary(db);
      await classifyAll(db, lib, now());
      const coverage = new Map((await db.query<{ node_id: string | null; accounts: string; unsure: string }>("SELECT * FROM vertical_coverage()")).rows.map((r) => [r.node_id, { n: Number(r.accounts), unsure: Number(r.unsure) }]));
      const classified = [...coverage.entries()].filter(([k]) => k).reduce((a, [, v]) => a + v.n, 0);
      const unsure = [...coverage.values()].reduce((a, v) => a + v.unsure, 0);
      const all = [...coverage.values()].reduce((a, v) => a + v.n, 0);
      const sugg = await suggestions(db, lib);
      const proposed = (await db.query<{ n: string }>("SELECT count(*) AS n FROM vocab_terms WHERE status = 'proposed'")).rows[0]!.n;
      return {
        stats: { verticals: lib.nodes.filter((n) => n.level !== "sector" && n.status === "published").length, sectors: lib.nodes.filter((n) => n.level === "sector").length,
          covered: all ? Math.round(((classified - unsure) / all) * 100) : null, unsure, drafts: lib.nodes.filter((n) => n.status === "draft").map((n) => n.name),
          suggestions: sugg.length, proposedTerms: Number(proposed) },
        nodes: lib.nodes.map((n) => ({ id: n.id, parentId: n.parentId, name: n.name, level: n.level, status: n.status, traits: lib.traits.filter((t) => t.nodeId === n.id && t.status !== "dropped").length,
          accounts: coverage.get(n.id)?.n ?? 0, drafts: lib.traits.filter((t) => t.nodeId === n.id && t.status === "draft").length,
          yours: lib.traits.some((t) => t.nodeId === n.id && t.origin === "yours") || n.status === "draft" })),
        suggestions: sugg,
      };
    }),
  );

  app.get<{ Params: { id: string } }>("/admin/verticals/:id", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Vertical not found" });
      const lib = await loadLibrary(db);
      const node = (await db.query("SELECT * FROM vertical_nodes WHERE id = $1", [req.params.id])).rows[0];
      if (!node) return reply.code(404).send({ error: "Vertical not found" });
      const chain = chainOf(node.id, lib.nodes);
      const inherited = inherit(node.id, lib.nodes, lib.traits, { includeDrafts: true });
      const ownKeys = new Set(lib.traits.filter((t) => t.nodeId === node.id).map((t) => t.key));
      const parentKeys = new Set(chain.slice(0, -1).flatMap((c) => lib.traits.filter((t) => t.nodeId === c.id && t.status === "accepted").map((t) => t.key)));
      const own = (await db.query(
        `SELECT t.id, t.key, t.kind, t.text, t.strength, t.min_size, t.source, t.origin, t.status, t.rule, v.id AS term_id, v.name AS term, v.status AS term_status
         FROM vertical_traits t LEFT JOIN vocab_terms v ON v.id = t.term_id WHERE t.node_id = $1 ORDER BY t.status = 'draft' DESC, t.kind, t.text`, [node.id])).rows;
      const plays = (await db.query("SELECT id, trigger_trait_key, product, opener FROM vertical_plays WHERE node_id = $1 ORDER BY created_at", [node.id])).rows;
      const triggers = inherited.traits.filter((t) => t.kind === "trigger").map((t) => ({ key: t.key, text: t.text }));
      // What publishing would change: accounts that would be placed here.
      const preview = lib.nodes.map((n) => (n.id === node.id ? { ...n, status: "published" } : n));
      const accounts = (await db.query<{ id: string; name: string; industry: string | null; website: string | null; owner_id: string }>("SELECT id, name, industry, website, owner_id FROM accounts LIMIT 500")).rows;
      const hits: { name: string; owner: string }[] = [];
      for (const a of accounts) {
        const c = classify({ name: a.name, industry: a.industry, website: a.website, text: await accountText(db, a.id) }, preview);
        if (c.nodeId === node.id) hits.push({ name: a.name, owner: a.owner_id });
      }
      const reps = new Set(hits.map((h) => h.owner)).size;
      return {
        node: { id: node.id, name: node.name, level: node.level, status: node.status, draftStep: node.draft_step, version: node.version, naics: node.naics, synonyms: node.synonyms,
          sizeUnit: node.size_unit, norms: inherited.norms, origin: node.origin, publishedAt: node.published_at },
        path: chain.slice(0, -1).map((c) => c.name), inheritedCount: inherited.traits.filter((t) => !ownKeys.has(t.key)).length,
        traits: own.map((t) => ({ id: t.id, kind: t.kind, term: t.term, termId: t.term_id, termProposed: t.term_status === "proposed", text: t.text, strength: t.strength,
          minSize: t.min_size, source: t.source, origin: t.origin, status: t.status, changesParent: parentKeys.has(t.key) })),
        plays: plays.map((p) => ({ id: p.id, triggerKey: p.trigger_trait_key, product: p.product, opener: p.opener })), triggers,
        impact: { accounts: hits.map((h) => h.name), reps, traits: own.filter((t) => t.status !== "dropped").length, triggers: triggers.length },
        suggestions: (await suggestions(db, lib)).filter((s) => s && (s.nodeId === node.id || chain.some((c) => c.id === s.nodeId))),
        canDraft: !!gateway,
      };
    }),
  );

  /** Add a vertical: placed under a parent as a draft, then Selverity drafts its traits with Claude when it can. */
  app.post("/admin/verticals", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      const b = nodeBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Give it a name and a parent", details: b.error.issues });
      const parent = (await db.query("SELECT id, key, level FROM vertical_nodes WHERE id = $1", [b.data.parentId])).rows[0];
      if (!parent) return reply.code(400).send({ error: "Parent not found" });
      const key = `${parent.key}.${b.data.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
      if ((await db.query("SELECT 1 FROM vertical_nodes WHERE key = $1", [key])).rowCount) return reply.code(409).send({ error: "That vertical already exists" });
      const id = (await db.query(
        `INSERT INTO vertical_nodes (tenant_id, parent_id, key, name, level, naics, synonyms, size_unit, origin, status, draft_step, version, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'yours','draft',2,0,app_user_id()) RETURNING id`,
        [req.ctx.tenantId, parent.id, key, b.data.name.trim(), parent.level === "sector" ? "vertical" : "sub", b.data.naics, b.data.synonyms, b.data.sizeUnit ?? null])).rows[0]!.id;
      await audit(db, req.ctx, { actorType: "user", action: "vertical.create", entityType: "vertical", entityId: id, details: { name: b.data.name } });
      const drafted = await draftTraits(db, req, id);
      return reply.code(201).send({ id, drafted });
    }),
  );

  async function draftTraits(db: Db, req: { ctx: Parameters<AiGateway["run"]>[1] }, nodeId: string): Promise<{ ok: boolean; count: number; message: string }> {
    if (!gateway) return { ok: false, count: 0, message: "Drafting with Claude is turned off on this server. Add traits yourself, or start from the parent\u2019s." };
    const lib = await loadLibrary(db);
    const node = lib.nodes.find((n) => n.id === nodeId)!;
    const chain = chainOf(nodeId, lib.nodes);
    const inh = node.parentId ? inherit(node.parentId, lib.nodes, lib.traits) : { traits: [] };
    const terms = (await db.query<{ kind: string; name: string }>("SELECT kind, name FROM vocab_terms WHERE status = 'approved' ORDER BY kind, name")).rows;
    try {
      const { output } = await gateway.run(db, req.ctx, draftVerticalV1, {
        name: node.name, parentPath: chain.slice(0, -1).map((c) => c.name).join(" > "), naics: node.naics, synonyms: node.synonyms, sizeUnit: node.sizeUnit,
        inherited: inh.traits.map((t) => ({ kind: t.kind, text: t.text })), terms }, []);
      let n = 0;
      for (const t of output.traits) {
        const known = terms.find((x) => x.kind === t.kind && x.name.toLowerCase() === t.term.toLowerCase());
        const termId = (await db.query(`INSERT INTO vocab_terms (tenant_id, kind, name, status) VALUES (app_tenant_id(),$1,$2,$3)
          ON CONFLICT (tenant_id, kind, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [t.kind, known?.name ?? t.term, known ? "approved" : "proposed"])).rows[0]!.id;
        const parentKey = inh.traits.find((x) => x.kind === t.kind && x.term.toLowerCase() === t.term.toLowerCase())?.key;
        const key = t.changesParent && parentKey ? parentKey : `${t.kind}.${t.term.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
        const rule = t.kind === "calendar" && t.months?.length ? { type: /budget/i.test(t.term) ? "budget" : "blackout", months: t.months } : t.match ? { match: t.match } : {};
        const r = await db.query(`INSERT INTO vertical_traits (tenant_id, node_id, key, kind, term_id, text, strength, rule, source, origin, status)
          VALUES (app_tenant_id(),$1,$2,$3,$4,$5,$6,$7,$8,'yours','draft') ON CONFLICT (tenant_id, node_id, key) DO NOTHING RETURNING id`,
          [nodeId, key, t.kind, termId, t.text, t.strength, JSON.stringify(rule), `Drafted by Selverity: ${t.source}`]);
        n += r.rows.length;
      }
      await db.query("UPDATE vertical_nodes SET draft_step = greatest(draft_step, 3) WHERE id = $1", [nodeId]);
      return { ok: true, count: n, message: `Selverity drafted ${n} traits. Review each one before you publish.` };
    } catch (e) {
      return { ok: false, count: 0, message: `Selverity couldn\u2019t draft this one (${(e as Error).message}). Add traits yourself.` };
    }
  }

  app.post<{ Params: { id: string } }>("/admin/verticals/:id/draft", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      if (!uuid.safeParse(req.params.id).success || !(await db.query("SELECT 1 FROM vertical_nodes WHERE id = $1", [req.params.id])).rowCount) return reply.code(404).send({ error: "Vertical not found" });
      return draftTraits(db, req, req.params.id);
    }),
  );

  app.patch<{ Params: { id: string } }>("/admin/verticals/:id", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      const b = nodeEdit.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid change" });
      const d = b.data;
      const r = await db.query(
        `UPDATE vertical_nodes SET name = coalesce($2, name), naics = coalesce($3, naics), synonyms = coalesce($4, synonyms),
           size_unit = CASE WHEN $5::boolean THEN $6 ELSE size_unit END, draft_step = coalesce($7, draft_step) WHERE id = $1 RETURNING id`,
        [req.params.id, d.name ?? null, d.naics ?? null, d.synonyms ?? null, d.sizeUnit !== undefined, d.sizeUnit ?? null, d.draftStep ?? null]);
      if (!r.rowCount) return reply.code(404).send({ error: "Vertical not found" });
      return { ok: true };
    }),
  );

  app.post<{ Params: { id: string } }>("/admin/verticals/:id/traits", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      const b = traitBody.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid trait", details: b.success ? undefined : b.error.issues });
      const node = (await db.query("SELECT id, status FROM vertical_nodes WHERE id = $1", [req.params.id])).rows[0];
      if (!node) return reply.code(404).send({ error: "Vertical not found" });
      const d = b.data;
      if (d.match) { try { new RegExp(d.match, "i"); } catch { return reply.code(400).send({ error: "The match pattern isn\u2019t valid" }); } }
      const termId = (await db.query(`INSERT INTO vocab_terms (tenant_id, kind, name, status) VALUES (app_tenant_id(),$1,$2,'approved')
        ON CONFLICT (tenant_id, kind, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [d.kind, d.term.trim()])).rows[0]!.id;
      const rule = d.kind === "calendar" && d.months?.length ? { type: /budget/i.test(d.term) ? "budget" : "blackout", months: d.months } : d.match ? { match: d.match } : {};
      const key = `${d.kind}.${d.term.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      const r = await db.query(`INSERT INTO vertical_traits (tenant_id, node_id, key, kind, term_id, text, strength, rule, source, origin, status)
        VALUES (app_tenant_id(),$1,$2,$3,$4,$5,$6,$7,'Added by your team','yours',$8) ON CONFLICT (tenant_id, node_id, key) DO NOTHING RETURNING id`,
        [node.id, key, d.kind, termId, d.text.trim(), d.strength, JSON.stringify(rule), node.status === "draft" ? "draft" : "accepted"]);
      if (!r.rowCount) return reply.code(409).send({ error: "This vertical already has a trait for that term" });
      await audit(db, req.ctx, { actorType: "user", action: "vertical.trait_add", entityType: "vertical", entityId: node.id, details: { kind: d.kind, term: d.term } });
      return reply.code(201).send({ id: r.rows[0].id });
    }),
  );

  app.patch<{ Params: { tid: string } }>("/admin/traits/:tid", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      const b = traitEdit.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.tid).success) return reply.code(400).send({ error: "Invalid change" });
      const d = b.data;
      const r = await db.query(
        `UPDATE vertical_traits SET status = coalesce($2, status), text = coalesce($3, text), strength = coalesce($4, strength),
           min_size = CASE WHEN $5::boolean THEN $6 ELSE min_size END,
           origin = CASE WHEN $3 IS NOT NULL OR $4 IS NOT NULL OR $5::boolean THEN 'yours' ELSE origin END WHERE id = $1 RETURNING node_id`,
        [req.params.tid, d.status ?? null, d.text ?? null, d.strength ?? null, d.minSize !== undefined, d.minSize ?? null]);
      if (!r.rowCount) return reply.code(404).send({ error: "Trait not found" });
      await audit(db, req.ctx, { actorType: "user", action: "vertical.trait_edit", entityType: "vertical", entityId: r.rows[0].node_id, details: { traitId: req.params.tid, ...d } });
      return { ok: true };
    }),
  );

  /** A new term Selverity proposed: add it to the shared list, or treat it as an existing term. */
  app.post<{ Params: { id: string } }>("/admin/terms/:id", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      const b = z.object({ sameAs: z.string().uuid().nullable().optional() }).safeParse(req.body ?? {});
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid choice" });
      if (b.data.sameAs) {
        await db.query("UPDATE vertical_traits SET term_id = $2 WHERE term_id = $1", [req.params.id, b.data.sameAs]);
        await db.query("UPDATE vocab_terms SET synonyms = array_append(synonyms, (SELECT name FROM vocab_terms WHERE id = $1)) WHERE id = $2", [req.params.id, b.data.sameAs]);
        await db.query("DELETE FROM vocab_terms WHERE id = $1", [req.params.id]);
      } else await db.query("UPDATE vocab_terms SET status = 'approved' WHERE id = $1", [req.params.id]);
      return { ok: true };
    }),
  );

  app.get("/admin/terms", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      return { terms: (await db.query("SELECT id, kind, name, status FROM vocab_terms ORDER BY kind, name")).rows };
    }),
  );

  app.put<{ Params: { id: string } }>("/admin/verticals/:id/plays", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      const b = playsBody.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid plays" });
      if (!(await db.query("SELECT 1 FROM vertical_nodes WHERE id = $1", [req.params.id])).rowCount) return reply.code(404).send({ error: "Vertical not found" });
      await db.query("DELETE FROM vertical_plays WHERE node_id = $1", [req.params.id]);
      for (const p of b.data.plays) await db.query("INSERT INTO vertical_plays (tenant_id, node_id, trigger_trait_key, product, opener) VALUES (app_tenant_id(),$1,$2,$3,$4)", [req.params.id, p.triggerKey, p.product.trim(), p.opener.trim()]);
      await db.query("UPDATE vertical_nodes SET draft_step = greatest(draft_step, 5) WHERE id = $1 AND status = 'draft'", [req.params.id]);
      return { ok: true };
    }),
  );

  /** Publish: accepted traits go live, dropped ones are left out, and accounts are placed again. */
  app.post<{ Params: { id: string } }>("/admin/verticals/:id/publish", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Vertical not found" });
      const open = (await db.query<{ n: string }>("SELECT count(*) AS n FROM vertical_traits WHERE node_id = $1 AND status = 'draft'", [req.params.id])).rows[0]!.n;
      if (Number(open)) return reply.code(409).send({ error: `${open} trait${open === "1" ? " is" : "s are"} still waiting for review` });
      const r = await db.query("UPDATE vertical_nodes SET status = 'published', draft_step = 6, version = version + 1, published_at = $2 WHERE id = $1 RETURNING version", [req.params.id, now()]);
      if (!r.rowCount) return reply.code(404).send({ error: "Vertical not found" });
      await db.query("DELETE FROM account_classifications WHERE confirmed_by IS NULL");
      await audit(db, req.ctx, { actorType: "user", action: "vertical.publish", entityType: "vertical", entityId: req.params.id, details: { version: r.rows[0].version } });
      return { ok: true, version: r.rows[0].version };
    }),
  );

  app.post<{ Params: { tid: string } }>("/admin/vertical-suggestions/:tid", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await studio(db, reply))) return;
      const b = z.object({ decision: z.enum(["accepted", "kept"]) }).safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.tid).success) return reply.code(400).send({ error: "Invalid decision" });
      if (b.data.decision === "accepted") await db.query("UPDATE vertical_traits SET strength = 'sometimes', origin = 'yours' WHERE id = $1", [req.params.tid]);
      await db.query(`INSERT INTO vertical_suggestion_decisions (tenant_id, trait_id, decision, decided_by) VALUES (app_tenant_id(),$1,$2,app_user_id())
        ON CONFLICT (tenant_id, trait_id) DO UPDATE SET decision = EXCLUDED.decision, decided_by = EXCLUDED.decided_by, decided_at = now()`, [req.params.tid, b.data.decision]);
      await audit(db, req.ctx, { actorType: "user", action: "vertical.suggestion", entityType: "trait", entityId: req.params.tid, details: { decision: b.data.decision } });
      return { ok: true };
    }),
  );

};

/** Places every account the person can see (classifications are kept a day, so this is cheap after the first run). */
async function classifyAll(db: Db, lib: Library, at: Date) {
  for (const a of (await db.query<{ id: string }>("SELECT id FROM accounts ORDER BY name LIMIT 500")).rows) await ensureClassification(db, a.id, lib, at);
}

/** Signal Sprint uses this to rank and tag signals by what matters in each account's vertical. */
export async function sprintPersonality(db: Db, accountId: string, headline: string, at: Date, lib: Library) {
  const p = await personalityFor(db, accountId, at, lib);
  if (!p?.node) return null;
  const t = triggerFor(p.traits as { id: string; kind: TraitKind; term: string; rule: { match?: string } }[], headline);
  if (!t) return { tag: null, play: null, label: p.label };
  const full = p.traits.find((x) => x.id === t.id)!;
  const play = (await db.query("SELECT product, opener FROM vertical_plays WHERE trigger_trait_key = $1 AND node_id = ANY($2::uuid[]) ORDER BY created_at DESC LIMIT 1",
    [full.key, p.chain.map((c) => c.id)])).rows[0];
  return { tag: `Strong signal for ${pluralName(p.node.name)}: ${full.term.toLowerCase()}`, play: play ? { product: play.product, opener: play.opener } : null, label: p.label };
}
