import type { FastifyPluginAsync } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { DISCOUNT_LIMIT, SEND_LINE, SECTIONS, draftProposal, onePageFill, proposalFacts, resolveSections, type Format, type LayoutItem, type LibraryItem, type ProposalDraft, type ProposalInput } from "@verity/core";
import { rewriteProposalSectionV1, type AiGateway } from "@verity/ai";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";

const uuid = z.string().uuid();
const DAY = 86_400_000;
const LEADS = ["manager", "vp", "cro", "admin"];
const BUYER_WORDS = ["call", "email", "meeting", "document"];
const edit = z.object({
  title: z.string().max(200).nullable().optional(),
  phased: z.boolean().optional(),
  povPrice: z.number().min(0).max(100_000_000).nullable().optional(),
  povDays: z.number().int().min(7).max(365).nullable().optional(),
  povScope: z.string().max(300).nullable().optional(),
  initialAmount: z.number().min(0).max(100_000_000).nullable().optional(),
});
const layoutItem = z.object({
  key: z.string().regex(/^([a-z_]+|lib:[0-9a-f-]{36}|custom:[a-z0-9]{1,20})$/), hidden: z.boolean().optional(), locked: z.boolean().optional(),
  heading: z.string().max(120).optional(), text: z.string().max(3000).optional(), title: z.string().max(80).optional(),
  layout: z.enum(["numbers", "chart", "quote", "text", "tiles", "table", "timeline"]).optional(),
});
const layoutBody = z.object({ format: z.enum(["one", "full"]), items: z.array(layoutItem).max(20) });
const assist = z.object({ format: z.enum(["one", "full"]), key: z.string().max(60), action: z.enum(["shorter", "buyer_words", "chart", "rewrite"]), instruction: z.string().max(300).optional() });
const brandBody = z.object({
  companyName: z.string().max(120).nullable().optional(), logo: z.string().max(400000).regex(/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/).nullable().optional(),
  mainColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(), headingFont: z.enum(["space_grotesk", "fraunces", "plex"]).optional(), coverStyle: z.enum(["dark", "brand", "light"]).optional(),
  footer: z.string().max(200).nullable().optional(), discountLimit: z.number().min(0).max(100).optional(), sendLine: z.number().int().min(0).max(100).optional(),
});
const libBody = z.object({ kind: z.enum(["story", "security", "team", "terms", "custom"]), title: z.string().min(1).max(120), body: z.string().max(3000), stat: z.string().max(24).nullable().optional(), required: z.boolean().optional() });
const lines = z.array(z.object({
  product: z.string().min(1).max(200), unit: z.string().max(100).nullable().optional(), qty: z.number().min(0).max(10_000_000),
  listPrice: z.number().min(0).max(100_000_000), discountPct: z.number().min(0).max(100), recurring: z.boolean(),
})).max(40);
const send = z.object({ format: z.enum(["one", "full"]).default("full"), recipients: z.array(z.object({ name: z.string().min(1).max(120), email: z.string().email().max(200).nullable().optional(), title: z.string().max(120).nullable().optional() })).min(1).max(10) });
const buyerEvent = z.object({
  kind: z.enum(["open", "section", "question", "share"]), section: z.string().max(40).nullable().optional(), note: z.string().max(2000).nullable().optional(),
  name: z.string().max(120).nullable().optional(), email: z.string().max(200).nullable().optional(), title: z.string().max(120).nullable().optional(),
});
const SECTION_KEY = /^([a-z_]{1,30}|lib:[0-9a-f-]{36}|custom:[a-z0-9]{1,20})$/;

const day = (d: Date | string | null) => (d ? new Date(typeof d === "string" ? `${d.slice(0, 10)}T12:00:00Z` : d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : null);
const firstName = (s: string) => s.split(" ")[0];
const role = async (db: Db) => (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role;

interface ProposalRow { id: string; deal_id: string; title: string | null; summary_quote_evidence_id: string | null; phased: boolean; pov_price: string | null; pov_days: number | null; pov_scope: string | null;
  discount_approved_by: string | null; discount_approved_pct: string | null; discount_reason: string | null; approver_name: string | null; send_approved_by: string | null; send_approved_truth: number | null; send_approver_name: string | null;
  layout: unknown; initial_amount: string | null; forecast_basis: "initial" | "actual" | null; deal_name: string; amount: string; owner_id: string; owner_name: string; account_id: string | null; account_name: string | null; mine: boolean }

async function loadProposal(db: Db, id: string) {
  return (await db.query<ProposalRow>(
    `SELECT p.*, d.name AS deal_name, d.amount, d.owner_id, u.name AS owner_name, d.account_id, a.name AS account_name, d.owner_id = app_user_id() AS mine,
            da.name AS approver_name, sa.name AS send_approver_name
     FROM proposals p JOIN deals d ON d.id = p.deal_id JOIN users u ON u.id = d.owner_id LEFT JOIN accounts a ON a.id = d.account_id
     LEFT JOIN users da ON da.id = p.discount_approved_by LEFT JOIN users sa ON sa.id = p.send_approved_by WHERE p.id = $1`, [id])).rows[0];
}

/** Everything the draft is built from: the account plan, the cockpit, the SE's story, the technical win, the value model, the quote and the mutual plan. */
async function inputFor(db: Db, p: ProposalRow): Promise<ProposalInput & { meta: Meta }> {
  const acct = p.account_id;
  const plan = acct ? (await db.query("SELECT * FROM account_plans WHERE account_id = $1", [acct])).rows[0] : null;
  const [stakeholders, valueItems, capabilities, initiatives, steps, preps, criteria, lineRows] = await Promise.all([
    plan ? db.query("SELECT name, title, confirmed_role FROM plan_stakeholders WHERE plan_id = $1", [plan.id]).then((r) => r.rows) : [],
    plan ? db.query("SELECT label, amount, buyer_confirmed, kind FROM plan_value_items WHERE plan_id = $1 ORDER BY kind, amount DESC", [plan.id]).then((r) => r.rows) : [],
    plan ? db.query("SELECT capability, coverage FROM plan_capabilities WHERE plan_id = $1", [plan.id]).then((r) => r.rows) : [],
    acct ? db.query("SELECT title, inside_quote, inside_source, status, created_at::date::text AS created FROM account_initiatives WHERE account_id = $1 ORDER BY created_at", [acct]).then((r) => r.rows) : [],
    acct ? db.query("SELECT text, due_date::text AS due_date, buyer_agreed, status FROM mutual_plan_steps WHERE account_id = $1 ORDER BY position", [acct]).then((r) => r.rows) : [],
    db.query("SELECT story FROM demo_preps WHERE deal_id = $1 ORDER BY created_at DESC LIMIT 1", [p.deal_id]).then((r) => r.rows),
    db.query("SELECT status, detail FROM tech_win_items WHERE deal_id = $1 AND key = 'criteria'", [p.deal_id]).then((r) => r.rows[0] ?? null),
    db.query("SELECT product, unit, qty, list_price, discount_pct, recurring FROM proposal_lines WHERE proposal_id = $1 ORDER BY position", [p.id]).then((r) => r.rows),
  ]);
  const eb = stakeholders.find((s) => s.confirmed_role === "economic_buyer");
  const quoteRow = async (where: string, args: unknown[]) => (await db.query<{ id: string; quote: string; speaker: string; occurred_at: Date }>(
    `SELECT e.id, e.quote, e.speaker, e.occurred_at FROM evidence e WHERE ${where} AND e.quote IS NOT NULL AND e.source_type <> 'rep_entry' AND e.status = 'verified'
     ORDER BY (e.question_key = 'decider') DESC, e.occurred_at DESC LIMIT 1`, args)).rows[0];
  const chosen = p.summary_quote_evidence_id ? await quoteRow("e.id = $1", [p.summary_quote_evidence_id]) : undefined;
  const available = eb && acct ? await quoteRow("e.deal_id IN (SELECT id FROM deals WHERE account_id = $1) AND lower(e.speaker) = lower($2)", [acct, eb.name]) : undefined;
  const src = (text: string | null, source: string | null, label: string) => (text?.trim() ? { text, sourced: BUYER_WORDS.includes(source ?? ""), source: BUYER_WORDS.includes(source ?? "") ? label : undefined } : null);
  const champ = stakeholders.find((s) => s.confirmed_role === "champion");
  return {
    accountName: p.account_name ?? p.deal_name,
    title: p.title,
    priority: plan ? src(plan.priority_text, plan.priority_source, "Discovery call") : null,
    currentState: plan ? src(plan.current_state, plan.current_state_source, "Discovery call") : null,
    futureState: plan ? src(plan.future_state, plan.future_state_source, "Business case call") : null,
    stakeholders: stakeholders.map((s) => ({ name: s.name, title: s.title, role: s.confirmed_role })),
    summaryQuote: chosen ? { quote: chosen.quote, speaker: chosen.speaker, when: day(chosen.occurred_at)! } : null,
    availableQuote: available ? { evidenceId: available.id, quote: available.quote, speaker: available.speaker, when: day(available.occurred_at)! } : null,
    initiatives: initiatives.map((i) => ({ title: i.title, insideQuote: i.inside_quote, insideSource: i.inside_source, verified: i.status === "verified" })),
    story: ((preps[0]?.story ?? []) as { words: string; who: string; capability: string }[]).filter((s) => s.words && s.capability),
    capabilities: capabilities.map((c) => ({ capability: c.capability, coverage: c.coverage })),
    criteria: criteria ? { status: criteria.status, detail: criteria.detail } : null,
    valueItems: valueItems.map((v) => ({ label: v.label, amount: Number(v.amount), confirmed: v.buyer_confirmed, kind: v.kind })),
    lines: lineRows.map((l) => ({ product: l.product, unit: l.unit, qty: Number(l.qty), listPrice: Number(l.list_price), discountPct: Number(l.discount_pct), recurring: l.recurring })),
    phased: p.phased && p.pov_price !== null && p.pov_days ? { price: Number(p.pov_price), days: p.pov_days, scope: p.pov_scope } : null,
    steps: steps.map((s) => ({ text: s.text, due: day(s.due_date), agreed: s.buyer_agreed, done: s.status === "done" })),
    champion: champ?.name ?? null,
    meta: {
      stepsIso: steps.map((s) => s.due_date as string | null),
      initiativeDates: initiatives.map((i) => i.created as string | null),
      ebQuote: chosen ? { text: chosen.quote, who: chosen.speaker } : available ? { text: available.quote, who: available.speaker } : null,
      firstMet: (await db.query<{ at: Date | null }>(
        `SELECT least((SELECT min(occurred_at) FROM activities WHERE deal_id IN (SELECT id FROM deals WHERE account_id = $1 OR id = $2)),
                      (SELECT min(occurred_at) FROM evidence WHERE deal_id IN (SELECT id FROM deals WHERE account_id = $1 OR id = $2) AND source_type <> 'rep_entry')) AS at`,
        [acct, p.deal_id])).rows[0]?.at ?? null,
      closeDate: (await db.query<{ d: string | null }>("SELECT close_date::text AS d FROM deals WHERE id = $1", [p.deal_id])).rows[0]?.d ?? null,
    },
  };
}
interface Meta { stepsIso: (string | null)[]; initiativeDates: (string | null)[]; ebQuote: { text: string; who: string } | null; firstMet: Date | null; closeDate: string | null }

export interface Branding { companyName: string; logo: string | null; mainColor: string; headingFont: "space_grotesk" | "fraunces" | "plex"; coverStyle: "dark" | "brand" | "light"; footer: string | null; discountLimit: number; sendLine: number }
export async function brandingFor(db: Db): Promise<Branding> {
  const b = (await db.query("SELECT * FROM tenant_branding WHERE tenant_id = app_tenant_id()")).rows[0];
  const name = (await db.query<{ name: string }>("SELECT name FROM tenants WHERE id = app_tenant_id()")).rows[0]?.name ?? "";
  return { companyName: b?.company_name ?? name, logo: b?.logo ?? null, mainColor: b?.main_color ?? "#3442B8", headingFont: b?.heading_font ?? "space_grotesk", coverStyle: b?.cover_style ?? "dark",
    footer: b?.footer ?? null, discountLimit: b ? Number(b.discount_limit) : DISCOUNT_LIMIT, sendLine: b?.send_line ?? SEND_LINE };
}
export async function libraryFor(db: Db): Promise<LibraryItem[]> {
  return (await db.query("SELECT id, kind, title, body, stat, required FROM proposal_library WHERE tenant_id = app_tenant_id() ORDER BY kind, created_at")).rows;
}

/** Draft prose by section, for the "Text" layout: the same sentences the proof score counts. */
const SEG_FOR: Record<string, string[]> = { cover: ["summary"], waiting: ["why_now"], today_after: ["why_now"], why_now: ["why_now"], solution: ["what_you_get"], value: ["value"], roi: ["value"],
  why_us: ["what_you_get"], pricing: ["investment"], plan: ["next_steps"], next: ["next_steps"] };
function segsBySection(d: ProposalDraft) {
  return Object.fromEntries(Object.entries(SEG_FOR).map(([k, keys]) => [k, d.sections.filter((s) => keys.includes(s.key)).flatMap((s) => s.segments)]));
}
/** The buyer's copy carries no internal marks: no said/estimate flags and no sources. */
function clean<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (k, val) => (k === "kind" || k === "source" ? undefined : val)));
}

/** One format, built from the deal: the facts it draws, the rep's sections, and (for the one-pager) how full the page is. */
function buildFormat(p: ProposalRow, input: ProposalInput & { meta: Meta }, draft: ProposalDraft, library: LibraryItem[], format: Format, at: Date) {
  const layout = (p.layout ?? {}) as Partial<Record<Format, LayoutItem[]>>;
  const sections = resolveSections(layout[format], format, library);
  const facts = proposalFacts(input, { now: at, firstMet: input.meta.firstMet, closeDate: input.meta.closeDate, initialAmount: p.initial_amount === null ? null : Number(p.initial_amount),
    useInitial: format === "one", ebQuote: input.meta.ebQuote, stepsIso: input.meta.stepsIso, initiativeDates: input.meta.initiativeDates, title: draft.title, preparedFor: draft.preparedFor });
  return { sections, facts, fill: format === "one" ? onePageFill(sections) : null };
}

/** The frozen copy the buyer gets: no said/estimate marks, no internal sources, no approval limits. */
export async function proposalSnapshot(db: Db, id: string, format: Format, at: Date) {
  const p = (await loadProposal(db, id))!;
  const input = await inputFor(db, p);
  const draft = draftProposal(input);
  const brand = await brandingFor(db);
  const b = buildFormat(p, input, draft, await libraryFor(db), format, at);
  return { truth: draft.truth, content: clean({ format, brand: { ...brand, discountLimit: undefined, sendLine: undefined }, facts: b.facts, sections: b.sections.filter((x) => !x.hidden), segs: segsBySection(draft) }) };
}

/** Demo versions are seeded without content; this fills them in as their sender would have sent them. */
export async function materializeSeededVersions(appPool: pg.Pool, adminPool: { query: pg.Pool["query"] }, at = new Date()) {
  const rows = (await adminPool.query<{ id: string; tenant_id: string; sent_by: string; proposal_id: string; format: Format }>(
    "SELECT id, tenant_id, sent_by, proposal_id, format FROM proposal_versions WHERE content ? 'pending'")).rows;
  const { withContext } = await import("@verity/db");
  for (const r of rows) {
    await withContext(appPool, { tenantId: r.tenant_id, userId: r.sent_by }, async (db) => {
      const snap = await proposalSnapshot(db, r.proposal_id, r.format, at);
      await db.query("UPDATE proposal_versions SET content = $2 WHERE id = $1", [r.id, JSON.stringify(snap.content)]);
    });
  }
  return rows.length;
}

/** After-send activity for the latest version, and the moves it suggests. */
async function activityFor(db: Db, proposalId: string, metNames: string[], ebName: string | null, at: Date) {
  const v = (await db.query<{ id: string; version: number; sent_at: Date; truth: number; format: Format; content: { sections?: { key: string; name: string }[] } }>(
    "SELECT id, version, sent_at, truth, format, content FROM proposal_versions WHERE proposal_id = $1 ORDER BY version DESC LIMIT 1", [proposalId])).rows[0];
  if (!v) return null;
  const recipients = (await db.query<{ id: string; name: string; title: string | null; token: string; shared_by_name: string | null }>(
    `SELECT r.id, r.name, r.title, r.token, s.name AS shared_by_name FROM proposal_recipients r LEFT JOIN proposal_recipients s ON s.id = r.shared_by WHERE r.version_id = $1 ORDER BY r.created_at`, [v.id])).rows;
  const events = (await db.query<{ recipient_id: string; kind: string; section: string | null; note: string | null; at: Date }>(
    "SELECT recipient_id, kind, section, note, at FROM proposal_events WHERE version_id = $1 ORDER BY at DESC", [v.id])).rows;
  const who = new Map(recipients.map((r) => [r.id, r]));
  const reads = (rid: string, sec: string) => events.filter((e) => e.recipient_id === rid && e.kind === "section" && e.section === sec).length;
  const secs = v.content.sections?.length ? v.content.sections.map((x) => [x.key, x.name] as const)
    : [...new Set(events.filter((e) => e.section).map((e) => e.section!))].map((k) => [k, SECTIONS[k]?.name ?? "Section"] as const);
  const heat = secs.map(([key, name]) => {
    const by = recipients.filter((r) => reads(r.id, key) > 0);
    return { key, name, reads: events.filter((e) => e.kind === "section" && e.section === key).length, who: by.map((r) => firstName(r.name)) };
  });
  const feed = events.filter((e) => e.kind !== "section").slice(0, 12).map((e) => {
    const r = who.get(e.recipient_id)!;
    const what = e.kind === "open" ? `${r.name} opened it${r.shared_by_name ? ` (shared by ${firstName(r.shared_by_name)})` : ""}`
      : e.kind === "question" ? `${r.name} asked: "${e.note}"` : `${r.name} shared it with ${e.note}`;
    return { when: day(e.at), what, kind: e.kind };
  });
  const moves: { text: string; to: string | null; kind: string }[] = [];
  const known = new Set(metNames.map((n) => n.toLowerCase()));
  for (const r of recipients) {
    const priceReads = ["pricing", "value", "roi"].reduce((a, k) => a + reads(r.id, k), 0);
    if (r.shared_by_name && !known.has(r.name.toLowerCase()) && priceReads > 0)
      moves.push({ kind: "intro", to: r.shared_by_name, text: `${r.name}${r.title ? ` (${r.title})` : ""} read the ${reads(r.id, "pricing") ? "pricing" : "value"} ${priceReads > 1 ? `${priceReads} times` : ""} and hasn't met you. Ask ${firstName(r.shared_by_name)} for an intro.`.replace(/  +/g, " ") });
  }
  for (const e of events.filter((x) => x.kind === "question").slice(0, 2)) moves.push({ kind: "answer", to: who.get(e.recipient_id)!.name, text: `Answer ${firstName(who.get(e.recipient_id)!.name)}'s question: "${e.note}"` });
  const days = Math.floor((at.getTime() - new Date(v.sent_at).getTime()) / DAY);
  for (const r of recipients.filter((x) => !x.shared_by_name && !events.some((e) => e.recipient_id === x.id && e.kind === "open")))
    if (days >= 3) moves.push({ kind: "nudge", to: r.name, text: `${r.name} hasn't opened it in ${days} days. Send a two-line summary${ebName && r.name === ebName ? " with the payback" : ""}.` });
  return {
    version: v.version, format: v.format, sentAt: day(v.sent_at), truth: v.truth, opens: events.filter((e) => e.kind === "open").length, people: recipients.length,
    recipients: recipients.map((r) => ({ name: r.name, title: r.title, token: r.token, sharedBy: r.shared_by_name, opened: events.some((e) => e.recipient_id === r.id && e.kind === "open") })),
    heat, feed, moves: moves.slice(0, 3),
  };
}

export interface ScreenProposal { id: string; title: string; /** The summary, line by line, with whether the buyer said it (null for a plain fact, such as the price). */ summary: { text: string; said: boolean | null; source: string | null }[]; status: string; annual: number; sentOn: string | null; /** How much of it is in the buyer's words, in percent. */ words: number }
/** Every proposal the signed-in person can see, by deal, for the screens a company builds. Steps match the Proposals page. */
export async function proposalsForScreens(db: Db): Promise<Map<string, ScreenProposal>> {
  const rows = (await db.query<{ id: string; deal_id: string; sent_on: string | null; opened: boolean; shared: boolean; asked: boolean }>(
    `SELECT p.id, p.deal_id, v.sent_at::date::text AS sent_on,
       EXISTS (SELECT 1 FROM proposal_events e WHERE e.version_id = v.id AND e.kind = 'open') AS opened,
       EXISTS (SELECT 1 FROM proposal_recipients r WHERE r.version_id = v.id AND r.shared_by IS NOT NULL) AS shared,
       EXISTS (SELECT 1 FROM proposal_events e WHERE e.version_id = v.id AND e.kind = 'question') AS asked
     FROM proposals p LEFT JOIN LATERAL (SELECT id, sent_at FROM proposal_versions x WHERE x.proposal_id = p.id ORDER BY version DESC LIMIT 1) v ON true`)).rows;
  const out = new Map<string, ScreenProposal>();
  for (const r of rows) {
    const d = draftProposal(await inputFor(db, (await loadProposal(db, r.id))!)), c = d.claims;
    out.set(r.deal_id, {
      id: r.id, title: d.title, annual: d.totals.annual, sentOn: r.sent_on, words: Math.round((c.said / Math.max(1, c.said + c.ours + c.missing)) * 100),
      // Until the buyer's goals are in the account plan there's no written summary, so it says what's on offer.
      summary: (d.sections.find((s) => s.key === "summary") ?? d.sections.find((s) => s.key === "investment"))?.segments.map((s) => ({ text: s.text, said: s.kind === "plain" ? null : s.kind === "said", source: s.source ?? null })) ?? [],
      status: !r.sent_on ? "drafted" : r.asked ? "questions" : r.shared ? "shared" : r.opened ? "opened" : "sent",
    });
  }
  return out;
}

export const proposalRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date; gateway?: AiGateway }> = async (app, { inContext, now, gateway }) => {
  const view = async (db: Db, id: string) => {
    const p = await loadProposal(db, id);
    if (!p) return null;
    const input = await inputFor(db, p);
    const draft = draftProposal(input);
    const brand = await brandingFor(db);
    const library = await libraryFor(db);
    const built = (format: Format) => buildFormat(p, input, draft, library, format, now());
    const asks = (await db.query<{ fix_key: string; asked_at: Date }>("SELECT fix_key, asked_at FROM proposal_asks WHERE proposal_id = $1", [id])).rows;
    const lineRows = (await db.query("SELECT id, product, unit, qty::float8 AS qty, list_price::float8 AS list_price, discount_pct::float8 AS discount_pct, recurring FROM proposal_lines WHERE proposal_id = $1 ORDER BY position", [id])).rows;
    const r = await role(db);
    const versions = (await db.query("SELECT version, truth, sent_at FROM proposal_versions WHERE proposal_id = $1 ORDER BY version DESC", [id])).rows
      .map((v) => ({ version: v.version, truth: v.truth, sentAt: day(v.sent_at) }));
    const eb = input.stakeholders.find((s) => s.role === "economic_buyer");
    const needsDiscountOk = draft.totals.maxDiscount > brand.discountLimit && !(p.discount_approved_pct !== null && Number(p.discount_approved_pct) >= draft.totals.maxDiscount);
    const sendOk = draft.truth >= brand.sendLine || (p.send_approved_truth !== null && draft.truth >= p.send_approved_truth);
    return {
      id: p.id, dealId: p.deal_id, dealName: p.deal_name, accountId: p.account_id, accountName: p.account_name, owner: p.owner_name,
      canEdit: p.mine, canApprove: LEADS.includes(r) && !p.mine,
      draft: { ...draft, fixes: draft.fixes.map((f) => ({ ...f, asked: asks.some((a) => a.fix_key === f.key) ? day(asks.find((a) => a.fix_key === f.key)!.asked_at) : null })) },
      sendLine: brand.sendLine, discountLimit: brand.discountLimit,
      brand, library: library.map((l) => ({ id: l.id, kind: l.kind, title: l.title, required: l.required })),
      formats: { one: built("one"), full: built("full") }, segs: segsBySection(draft),
      sectionCatalog: Object.values(SECTIONS).filter((x) => x.key !== "cover").map((x) => ({ key: x.key, name: x.name })),
      forecastNumbers: { initial: p.initial_amount === null ? null : Number(p.initial_amount), actual: Math.round(draft.totals.annual), basis: p.forecast_basis, dealAmount: Number(p.amount) },
      settings: { title: p.title, phased: p.phased, povPrice: p.pov_price === null ? null : Number(p.pov_price), povDays: p.pov_days, povScope: p.pov_scope },
      lines: lineRows,
      forecast: { dealAmount: Number(p.amount), quoteAnnual: Math.round(draft.totals.annual), inSync: Math.round(Number(p.amount)) === Math.round(draft.totals.annual) },
      gates: {
        send: sendOk ? null : `Below ${brand.sendLine}%. A manager needs to OK sending it.`,
        sendApprovedBy: p.send_approver_name,
        discount: needsDiscountOk ? `${draft.totals.maxDiscount}% is over the ${brand.discountLimit}% limit, so a manager approves it.` : null,
        discountApprovedBy: p.discount_approved_pct !== null && !needsDiscountOk && draft.totals.maxDiscount > brand.discountLimit ? { name: p.approver_name, reason: p.discount_reason } : null,
      },
      suggestedRecipients: input.stakeholders.filter((s) => s.role === "economic_buyer" || s.role === "champion").map((s) => ({ name: s.name, title: s.title })),
      versions,
      // People who have spoken with us, on any of this account's deals.
      activity: await activityFor(db, p.id, (await db.query<{ speaker: string }>(
        "SELECT DISTINCT speaker FROM evidence WHERE deal_id IN (SELECT id FROM deals WHERE account_id = $1 OR id = $2) AND speaker IS NOT NULL AND source_type <> 'rep_entry'",
        [p.account_id, p.deal_id])).rows.map((x) => x.speaker), eb?.name ?? null, now()),
    };
  };
  const mine = async (db: Db, id: string) => (await db.query("SELECT 1 FROM proposals p JOIN deals d ON d.id = p.deal_id WHERE p.id = $1 AND d.owner_id = app_user_id()", [id])).rowCount! > 0;
  const bad = (id: string) => !uuid.safeParse(id).success;

  app.get("/proposals", (req) =>
    inContext(req, async (db) => {
      const rows = (await db.query<{ id: string }>(
        `SELECT p.id FROM proposals p JOIN deals d ON d.id = p.deal_id WHERE NOT d.is_closed ORDER BY d.amount DESC`)).rows;
      const out = [];
      for (const r of rows) {
        const v = (await view(db, r.id))!;
        const a = v.activity;
        // Where it is on the track: drafted, sent, opened, shared inside the buyer, questions asked.
        const stage = !a ? 0 : a.feed.some((f) => f.kind === "question") ? 4 : a.recipients.some((r) => r.sharedBy) ? 3 : a.recipients.some((r) => r.opened) ? 2 : 1;
        out.push({ id: v.id, dealId: v.dealId, dealName: v.dealName, accountName: v.accountName, owner: v.owner, annual: v.draft.totals.annual, truth: v.draft.truth,
          claims: v.draft.claims, stage,
          sent: a ? { version: a.version, sentAt: a.sentAt, opens: a.opens, people: a.people } : null,
          recipients: a?.recipients.map((r) => ({ name: r.name, title: r.title, sharedBy: r.sharedBy, opened: r.opened })) ?? [],
          pages: a?.heat.map((h) => ({ key: h.key, name: h.name, reads: h.reads, who: h.who })) ?? [],
          question: a?.feed.find((f) => f.kind === "question")?.what ?? null,
          move: a?.moves[0]?.text ?? v.draft.fixes[0]?.title ?? null });
      }
      const open = (await db.query<{ id: string; name: string; amount: number }>("SELECT d.id, d.name, d.amount::float8 AS amount FROM deals d WHERE NOT d.is_closed AND d.owner_id = app_user_id() AND NOT EXISTS (SELECT 1 FROM proposals p WHERE p.deal_id = d.id) ORDER BY d.amount DESC")).rows;
      // Ready to draft: how much of the deal's case is already in the buyer's words, best first.
      const truth = await truthForDeals(db, open.map((d) => d.id), await loadWeights(db), now());
      const startable = open.map((d) => {
        const t = truth.get(d.id)!;
        const verified = t.questions.filter((x) => x.status === "verified").length;
        const missing = t.questions.filter((x) => x.status === "missing").map((x) => x.key);
        return { ...d, ready: t.score, verified, total: t.questions.length, missing: missing.slice(0, 2) };
      }).sort((a, b) => b.ready - a.ready || b.amount - a.amount);
      return { proposals: out, startable };
    }),
  );

  /** The rep starts a proposal from a deal: one per deal, priced from the deal amount until they edit the lines. */
  app.post<{ Params: { id: string } }>("/deals/:id/proposal", (req, reply) =>
    inContext(req, async (db) => {
      if (bad(req.params.id)) return reply.code(404).send({ error: "Deal not found" });
      const d = (await db.query<{ id: string; amount: string; name: string; owner_id: string }>("SELECT id, amount, name, owner_id FROM deals WHERE id = $1 AND owner_id = app_user_id()", [req.params.id])).rows[0];
      if (!d) return reply.code(404).send({ error: "Deal not found, or it isn't yours" });
      const existing = (await db.query<{ id: string }>("SELECT id FROM proposals WHERE deal_id = $1", [d.id])).rows[0];
      if (existing) return { id: existing.id };
      const id = (await db.query<{ id: string }>("INSERT INTO proposals (tenant_id, deal_id, created_by) VALUES ($1,$2,app_user_id()) RETURNING id", [req.ctx.tenantId, d.id])).rows[0]!.id;
      await db.query("INSERT INTO proposal_lines (tenant_id, proposal_id, product, unit, qty, list_price, recurring) VALUES ($1,$2,'Annual subscription','per year',1,$3,true)", [req.ctx.tenantId, id, d.amount]);
      await audit(db, req.ctx, { actorType: "user", action: "proposal.create", entityType: "deal", entityId: d.id, details: {} });
      return reply.code(201).send({ id });
    }),
  );

  app.get<{ Params: { id: string } }>("/proposals/:id", (req, reply) =>
    inContext(req, async (db) => {
      const v = bad(req.params.id) ? null : await view(db, req.params.id);
      return v ?? reply.code(404).send({ error: "Proposal not found" });
    }),
  );

  app.patch<{ Params: { id: string } }>("/proposals/:id", (req, reply) =>
    inContext(req, async (db) => {
      const b = edit.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid change" });
      if (bad(req.params.id) || !(await mine(db, req.params.id))) return reply.code(404).send({ error: "Proposal not found, or it isn't yours" });
      const x = b.data;
      if (x.phased) {
        const cur = (await db.query("SELECT pov_price, pov_days FROM proposals WHERE id = $1", [req.params.id])).rows[0];
        if ((x.povPrice ?? cur.pov_price) === null || (x.povDays ?? cur.pov_days) === null) return reply.code(400).send({ error: "A phased start needs a price and a length" });
      }
      await db.query(
        `UPDATE proposals SET title = CASE WHEN $2 THEN $3 ELSE title END, phased = coalesce($4, phased),
           pov_price = CASE WHEN $5 THEN $6 ELSE pov_price END, pov_days = CASE WHEN $7 THEN $8 ELSE pov_days END, pov_scope = CASE WHEN $9 THEN $10 ELSE pov_scope END,
           initial_amount = CASE WHEN $11 THEN $12 ELSE initial_amount END, updated_at = now()
         WHERE id = $1`,
        [req.params.id, x.title !== undefined, x.title?.trim() || null, x.phased ?? null, x.povPrice !== undefined, x.povPrice ?? null, x.povDays !== undefined, x.povDays ?? null, x.povScope !== undefined, x.povScope?.trim() || null,
         x.initialAmount !== undefined, x.initialAmount ?? null]);
      // While the forecast runs on the initial number, a new initial number moves it too.
      if (x.initialAmount != null) await db.query("UPDATE deals SET amount = $2, updated_at = now() WHERE id = (SELECT deal_id FROM proposals WHERE id = $1 AND forecast_basis = 'initial')", [req.params.id, x.initialAmount]);
      await audit(db, req.ctx, { actorType: "user", action: "proposal.edit", entityType: "proposal", entityId: req.params.id, details: x });
      return view(db, req.params.id);
    }),
  );

  app.put<{ Params: { id: string } }>("/proposals/:id/lines", (req, reply) =>
    inContext(req, async (db) => {
      const b = lines.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid quote lines" });
      if (bad(req.params.id) || !(await mine(db, req.params.id))) return reply.code(404).send({ error: "Proposal not found, or it isn't yours" });
      await db.query("DELETE FROM proposal_lines WHERE proposal_id = $1", [req.params.id]);
      for (const [i, l] of b.data.entries())
        await db.query("INSERT INTO proposal_lines (tenant_id, proposal_id, position, product, unit, qty, list_price, discount_pct, recurring) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [req.ctx.tenantId, req.params.id, i, l.product, l.unit ?? null, l.qty, l.listPrice, l.discountPct, l.recurring]);
      // A bigger discount than the one approved needs approving again.
      const max = Math.max(0, ...b.data.map((l) => l.discountPct));
      await db.query("UPDATE proposals SET discount_approved_by = NULL, discount_approved_pct = NULL, discount_reason = NULL WHERE id = $1 AND discount_approved_pct < $2", [req.params.id, max]);
      await audit(db, req.ctx, { actorType: "user", action: "proposal.lines", entityType: "proposal", entityId: req.params.id, details: { lines: b.data.length, maxDiscount: max } });
      return view(db, req.params.id);
    }),
  );

  /** A fix from the side panel. Using a quote changes the proposal now; an ask drafts a note for the rep to send, and lands on Today. */
  app.post<{ Params: { id: string; key: string } }>("/proposals/:id/fixes/:key", (req, reply) =>
    inContext(req, async (db) => {
      if (bad(req.params.id) || !(await mine(db, req.params.id))) return reply.code(404).send({ error: "Proposal not found, or it isn't yours" });
      const v = (await view(db, req.params.id))!;
      const fix = v.draft.fixes.find((f) => f.key === req.params.key);
      if (!fix) return reply.code(409).send({ error: "That fix no longer applies" });
      if (fix.action === "use_quote") {
        await db.query("UPDATE proposals SET summary_quote_evidence_id = $2, updated_at = now() WHERE id = $1", [req.params.id, fix.evidenceId]);
      } else {
        const to = fix.to ? firstName(fix.to) : "there";
        const fu = (await db.query<{ id: string }>(
          `INSERT INTO follow_ups (tenant_id, deal_id, meeting_title, subject, body, next_steps) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [req.ctx.tenantId, v.dealId, `Proposal · ${v.accountName ?? v.dealName}`, `Quick check before I send the proposal`,
           `Hi ${to},\n\nBefore I send the proposal over, could you help me with one thing: ${fix.ask.replace(/^./, (c) => c.toLowerCase())}?\n\nI'd rather it use your numbers and words than ours.\n\nThanks,`,
           JSON.stringify([{ text: fix.ask, owner: fix.to, due: null }])])).rows[0]!;
        await db.query(
          `INSERT INTO proposal_asks (tenant_id, proposal_id, fix_key, follow_up_id, asked_by) VALUES ($1,$2,$3,$4,app_user_id())
           ON CONFLICT (proposal_id, fix_key) DO UPDATE SET follow_up_id = excluded.follow_up_id, asked_at = now()`, [req.ctx.tenantId, req.params.id, fix.key, fu.id]);
      }
      await audit(db, req.ctx, { actorType: "user", action: "proposal.fix", entityType: "proposal", entityId: req.params.id, details: { key: fix.key, action: fix.action } });
      return view(db, req.params.id);
    }),
  );

  app.post<{ Params: { id: string } }>("/proposals/:id/discount-approval", (req, reply) =>
    inContext(req, async (db) => {
      const reason = z.object({ reason: z.string().min(3).max(300) }).safeParse(req.body);
      if (!reason.success) return reply.code(400).send({ error: "Give the reason for the discount" });
      if (bad(req.params.id)) return reply.code(404).send({ error: "Proposal not found" });
      if (!LEADS.includes(await role(db))) return reply.code(403).send({ error: "Only managers approve discounts" });
      const v = await view(db, req.params.id);
      if (!v) return reply.code(404).send({ error: "Proposal not found" });
      if (v.canEdit) return reply.code(403).send({ error: "You can't approve a discount on your own deal" });
      await db.query("UPDATE proposals SET discount_approved_by = app_user_id(), discount_approved_pct = $2, discount_reason = $3 WHERE id = $1", [req.params.id, v.draft.totals.maxDiscount, reason.data.reason]);
      await audit(db, req.ctx, { actorType: "user", action: "proposal.discount_approve", entityType: "proposal", entityId: req.params.id, details: { pct: v.draft.totals.maxDiscount, reason: reason.data.reason } });
      return view(db, req.params.id);
    }),
  );

  app.post<{ Params: { id: string } }>("/proposals/:id/send-approval", (req, reply) =>
    inContext(req, async (db) => {
      if (bad(req.params.id)) return reply.code(404).send({ error: "Proposal not found" });
      if (!LEADS.includes(await role(db))) return reply.code(403).send({ error: "Only managers approve sending below the line" });
      const v = await view(db, req.params.id);
      if (!v) return reply.code(404).send({ error: "Proposal not found" });
      if (v.canEdit) return reply.code(403).send({ error: "You can't approve your own proposal" });
      await db.query("UPDATE proposals SET send_approved_by = app_user_id(), send_approved_truth = $2 WHERE id = $1", [req.params.id, v.draft.truth]);
      await audit(db, req.ctx, { actorType: "user", action: "proposal.send_approve", entityType: "proposal", entityId: req.params.id, details: { truth: v.draft.truth } });
      return view(db, req.params.id);
    }),
  );

  /** The quote changed: bring the deal amount (and so the forecast) in line with it. */
  app.post<{ Params: { id: string } }>("/proposals/:id/sync-forecast", (req, reply) =>
    inContext(req, async (db) => {
      if (bad(req.params.id) || !(await mine(db, req.params.id))) return reply.code(404).send({ error: "Proposal not found, or it isn't yours" });
      const v = (await view(db, req.params.id))!;
      await setBasis(db, req.params.id, "actual");
      await audit(db, req.ctx, { actorType: "user", action: "deal.amount_from_quote", entityType: "deal", entityId: v.dealId, details: { from: v.forecast.dealAmount, to: v.forecast.quoteAnnual } });
      return view(db, req.params.id);
    }),
  );

  /** Freeze this version and make one private link per person. Selverity doesn't email it: the rep sends the links. */
  app.post<{ Params: { id: string } }>("/proposals/:id/send", (req, reply) =>
    inContext(req, async (db) => {
      const b = send.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Add at least one person to send it to" });
      if (bad(req.params.id) || !(await mine(db, req.params.id))) return reply.code(404).send({ error: "Proposal not found, or it isn't yours" });
      const v = (await view(db, req.params.id))!;
      if (v.gates.discount) return reply.code(409).send({ error: v.gates.discount });
      if (v.gates.send) return reply.code(409).send({ error: v.gates.send });
      const next = (v.versions[0]?.version ?? 0) + 1;
      const f = b.data.format;
      const { content } = await proposalSnapshot(db, req.params.id, f, now());
      const ver = (await db.query<{ id: string }>(
        "INSERT INTO proposal_versions (tenant_id, proposal_id, version, content, truth, account_name, sent_by, format) VALUES ($1,$2,$3,$4,$5,$6,app_user_id(),$7) RETURNING id",
        [req.ctx.tenantId, req.params.id, next, JSON.stringify(content), v.draft.truth, v.accountName ?? v.dealName, f])).rows[0]!;
      // The one-pager's starting number is the forecast until a priced full proposal goes out; then the quote is.
      if (f === "full") await setBasis(db, req.params.id, "actual");
      else if (v.forecastNumbers.basis !== "actual") {
        if (v.forecastNumbers.initial === null) await db.query("UPDATE proposals SET initial_amount = $2 WHERE id = $1", [req.params.id, v.forecastNumbers.actual]);
        await setBasis(db, req.params.id, "initial");
      }
      const links = [];
      for (const r of b.data.recipients)
        links.push((await db.query<{ name: string; token: string }>("INSERT INTO proposal_recipients (tenant_id, version_id, name, email, title) VALUES ($1,$2,$3,$4,$5) RETURNING name, token",
          [req.ctx.tenantId, ver.id, r.name.trim(), r.email ?? null, r.title ?? null])).rows[0]!);
      await audit(db, req.ctx, { actorType: "user", action: "proposal.send", entityType: "proposal", entityId: req.params.id, details: { version: next, format: f, truth: v.draft.truth, recipients: links.length } });
      return reply.code(201).send({ version: next, links });
    }),
  );

  /** The rep's sections for one format: order, hidden, headings, words and layout. */
  app.put<{ Params: { id: string } }>("/proposals/:id/layout", (req, reply) =>
    inContext(req, async (db) => {
      const b = layoutBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid sections" });
      if (bad(req.params.id) || !(await mine(db, req.params.id))) return reply.code(404).send({ error: "Proposal not found, or it isn't yours" });
      const lib = await libraryFor(db);
      const unknown = b.data.items.find((i) => !SECTIONS[i.key] && !i.key.startsWith("custom:") && !lib.some((l) => `lib:${l.id}` === i.key));
      if (unknown) return reply.code(400).send({ error: "Unknown section" });
      const missing = b.data.format === "full" && lib.find((l) => l.required && !b.data.items.some((i) => i.key === `lib:${l.id}` && !i.hidden));
      if (missing && b.data.items.length) return reply.code(409).send({ error: `${missing.title} is required in every full proposal` });
      await db.query("UPDATE proposals SET layout = jsonb_set(layout, $2, $3::jsonb, true), updated_at = now() WHERE id = $1", [req.params.id, `{${b.data.format}}`, JSON.stringify(b.data.items)]);
      return view(db, req.params.id);
    }),
  );

  /** Ask Selverity to change one section. Quick changes are rules; a free-form rewrite uses only the deal's facts and keeps the numbers. */
  app.post<{ Params: { id: string } }>("/proposals/:id/assist", (req, reply) =>
    inContext(req, async (db) => {
      const b = assist.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid request" });
      if (bad(req.params.id) || !(await mine(db, req.params.id))) return reply.code(404).send({ error: "Proposal not found, or it isn't yours" });
      const v = (await view(db, req.params.id))!;
      const sections = v.formats[b.data.format].sections;
      const sec = sections.find((x) => x.key === b.data.key);
      if (!sec) return reply.code(404).send({ error: "Section not found" });
      const current = sec.text ?? (v.segs[sec.key] ?? []).map((g) => g.text).join(" ") ?? sec.library?.body ?? "";
      let change: { text?: string; layout?: string; note: string };
      if (b.data.action === "chart") {
        if (!sec.layouts.includes("chart")) return reply.code(409).send({ error: "This section has no chart" });
        change = { layout: "chart", note: "Shown as a chart." };
      } else if (b.data.action === "buyer_words") {
        if (sec.layouts.includes("quote")) change = { layout: "quote", note: "Leads with the buyer's own words." };
        else {
          const said = (v.segs[sec.key] ?? []).filter((g) => g.kind === "said").map((g) => g.text).join(" ");
          if (!said) return reply.code(409).send({ error: "The buyer hasn't said anything on this yet" });
          change = { text: said, layout: "text", note: "Kept only what the buyer said." };
        }
      } else if (b.data.action === "shorter") {
        const first = current.split(/(?<=[.!?"])\s+/).slice(0, 2).join(" ");
        if (!first) return reply.code(409).send({ error: "Nothing to shorten" });
        change = { text: first, layout: "text", note: "Cut to the first two sentences." };
      } else {
        if (!gateway) return reply.code(503).send({ error: "Rewriting with AI is turned off on this server" });
        if (!b.data.instruction?.trim()) return reply.code(400).send({ error: "Say what to change" });
        const facts = (v.segs[sec.key] ?? []).map((g) => ({ text: g.text, buyerSaid: g.kind === "said" }));
        const { output } = await gateway.run(db, req.ctx, rewriteProposalSectionV1, { heading: sec.heading ?? sec.name, current, instruction: b.data.instruction.trim(), facts }, [{ dealId: v.dealId, ref: `proposal:${v.id}` }]);
        change = { text: output.text, layout: "text", note: "Rewritten. Check it before you send." };
      }
      const items = sections.map((x) => ({ key: x.key, hidden: x.hidden || undefined, locked: x.locked || undefined, heading: x.heading ?? undefined, text: x.text ?? undefined, layout: x.layout,
        ...(x.key === sec.key ? { text: change.text ?? x.text ?? undefined, layout: change.layout ?? x.layout } : {}) }));
      await db.query("UPDATE proposals SET layout = jsonb_set(layout, $2, $3::jsonb, true), updated_at = now() WHERE id = $1", [req.params.id, `{${b.data.format}}`, JSON.stringify(items)]);
      await audit(db, req.ctx, { actorType: "user", action: "proposal.assist", entityType: "proposal", entityId: req.params.id, details: { key: sec.key, action: b.data.action } });
      return { note: change.note, proposal: await view(db, req.params.id) };
    }),
  );

  /** Which number the forecast uses: the one-pager's initial number or the full proposal's priced actual. */
  app.post<{ Params: { id: string } }>("/proposals/:id/forecast", (req, reply) =>
    inContext(req, async (db) => {
      const b = z.object({ basis: z.enum(["initial", "actual"]) }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid choice" });
      if (bad(req.params.id) || !(await mine(db, req.params.id))) return reply.code(404).send({ error: "Proposal not found, or it isn't yours" });
      const v = (await view(db, req.params.id))!;
      if (b.data.basis === "initial" && v.forecastNumbers.initial === null) return reply.code(409).send({ error: "Set the one-pager's starting number first" });
      await setBasis(db, req.params.id, b.data.basis);
      await audit(db, req.ctx, { actorType: "user", action: "proposal.forecast_basis", entityType: "proposal", entityId: req.params.id, details: b.data });
      return view(db, req.params.id);
    }),
  );

  app.get("/branding", (req) => inContext(req, async (db) => ({ ...(await brandingFor(db)), library: await libraryFor(db) })));
  const admin = async (db: Db) => (await role(db)) === "admin";
  app.put("/admin/branding", (req, reply) =>
    inContext(req, async (db) => {
      const b = brandBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.path.join(".") === "logo" ? "The logo must be a PNG, JPG, WebP or SVG under 300 KB" : "Invalid settings" });
      if (!(await admin(db))) return reply.code(403).send({ error: "Only admins change the branding" });
      const cur = await brandingFor(db);
      const x = { ...cur, ...Object.fromEntries(Object.entries(b.data).filter(([, val]) => val !== undefined)) } as Branding;
      await db.query(
        `INSERT INTO tenant_branding (tenant_id, company_name, logo, main_color, heading_font, cover_style, footer, discount_limit, send_line, updated_by, updated_at)
         VALUES (app_tenant_id(),$1,$2,$3,$4,$5,$6,$7,$8,app_user_id(),now())
         ON CONFLICT (tenant_id) DO UPDATE SET company_name = $1, logo = $2, main_color = $3, heading_font = $4, cover_style = $5, footer = $6, discount_limit = $7, send_line = $8, updated_by = app_user_id(), updated_at = now()`,
        [x.companyName, x.logo, x.mainColor, x.headingFont, x.coverStyle, x.footer, x.discountLimit, x.sendLine]);
      await audit(db, req.ctx, { actorType: "user", action: "branding.update", entityType: "tenant", entityId: req.ctx.tenantId, details: { ...b.data, logo: b.data.logo === undefined ? undefined : b.data.logo ? "set" : "removed" } });
      return { ...(await brandingFor(db)), library: await libraryFor(db) };
    }),
  );
  app.post("/admin/proposal-library", (req, reply) =>
    inContext(req, async (db) => {
      const b = libBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid section" });
      if (!(await admin(db))) return reply.code(403).send({ error: "Only admins change the library" });
      await db.query("INSERT INTO proposal_library (tenant_id, kind, title, body, stat, required) VALUES (app_tenant_id(),$1,$2,$3,$4,$5)", [b.data.kind, b.data.title, b.data.body, b.data.stat ?? null, b.data.required ?? false]);
      return reply.code(201).send({ ...(await brandingFor(db)), library: await libraryFor(db) });
    }),
  );
  app.put<{ Params: { id: string } }>("/admin/proposal-library/:id", (req, reply) =>
    inContext(req, async (db) => {
      const b = libBody.safeParse(req.body);
      if (!b.success || bad(req.params.id)) return reply.code(400).send({ error: "Invalid section" });
      if (!(await admin(db))) return reply.code(403).send({ error: "Only admins change the library" });
      const r = await db.query("UPDATE proposal_library SET kind = $2, title = $3, body = $4, stat = $5, required = $6 WHERE id = $1", [req.params.id, b.data.kind, b.data.title, b.data.body, b.data.stat ?? null, b.data.required ?? false]);
      if (!r.rowCount) return reply.code(404).send({ error: "Section not found" });
      return { ...(await brandingFor(db)), library: await libraryFor(db) };
    }),
  );
  app.delete<{ Params: { id: string } }>("/admin/proposal-library/:id", (req, reply) =>
    inContext(req, async (db) => {
      if (bad(req.params.id)) return reply.code(404).send({ error: "Section not found" });
      if (!(await admin(db))) return reply.code(403).send({ error: "Only admins change the library" });
      const r = await db.query("DELETE FROM proposal_library WHERE id = $1", [req.params.id]);
      if (!r.rowCount) return reply.code(404).send({ error: "Section not found" });
      return { ...(await brandingFor(db)), library: await libraryFor(db) };
    }),
  );

  /** After-send moves across the rep's proposals, for Today. */
  app.get("/proposals/moves", (req) =>
    inContext(req, async (db) => {
      const rows = (await db.query<{ id: string }>(
        "SELECT p.id FROM proposals p JOIN deals d ON d.id = p.deal_id WHERE d.owner_id = app_user_id() AND NOT d.is_closed AND EXISTS (SELECT 1 FROM proposal_versions v WHERE v.proposal_id = p.id)")).rows;
      const out = [];
      for (const r of rows) {
        const v = (await view(db, r.id))!;
        for (const m of v.activity?.moves ?? []) out.push({ proposalId: v.id, dealName: v.dealName, ...m });
      }
      return out.slice(0, 5);
    }),
  );
};

/** The buyer's link. No sign-in: the private token is the key, and it only ever reaches its own proposal. */
export const publicProposalRoutes: FastifyPluginAsync<{ pool: pg.Pool }> = async (app, { pool }) => {
  const token = z.string().regex(/^[0-9a-f]{64}$/);
  app.get<{ Params: { token: string } }>("/p/:token", async (req, reply) => {
    if (!token.safeParse(req.params.token).success) return reply.code(404).send({ error: "This link isn't valid" });
    const r = (await pool.query("SELECT proposal_for_token($1) AS p", [req.params.token])).rows[0]?.p;
    return r ?? reply.code(404).send({ error: "This link isn't valid" });
  });
  app.post<{ Params: { token: string } }>("/p/:token/events", async (req, reply) => {
    const b = buyerEvent.safeParse(req.body);
    if (!b.success || !token.safeParse(req.params.token).success) return reply.code(400).send({ error: "Invalid" });
    const x = b.data;
    if (x.section && !SECTION_KEY.test(x.section)) return reply.code(400).send({ error: "Invalid" });
    const r = (await pool.query("SELECT proposal_record_event($1,$2,$3,$4,$5,$6,$7) AS r",
      [req.params.token, x.kind, x.section ?? null, x.note ?? null, x.name ?? null, x.email ?? null, x.title ?? null])).rows[0]?.r;
    return r ?? reply.code(404).send({ error: "This link isn't valid" });
  });
};

/** Point the forecast at the initial number or the priced actual, and move the deal amount to match. */
async function setBasis(db: Db, proposalId: string, basis: "initial" | "actual") {
  await db.query("UPDATE proposals SET forecast_basis = $2 WHERE id = $1", [proposalId, basis]);
  if (basis === "initial") await db.query("UPDATE deals SET amount = p.initial_amount, updated_at = now() FROM proposals p WHERE p.id = $1 AND deals.id = p.deal_id AND p.initial_amount IS NOT NULL", [proposalId]);
  else await db.query(
    `UPDATE deals SET amount = q.total, updated_at = now() FROM (SELECT p.deal_id, sum(l.qty * l.list_price * (1 - l.discount_pct / 100)) FILTER (WHERE l.recurring) AS total
       FROM proposals p JOIN proposal_lines l ON l.proposal_id = p.id WHERE p.id = $1 GROUP BY p.deal_id) q WHERE deals.id = q.deal_id AND q.total IS NOT NULL`, [proposalId]);
}
