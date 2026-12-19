import type { FastifyPluginAsync } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { DISCOUNT_LIMIT, SEND_LINE, draftProposal, type ProposalDraft, type ProposalInput } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";

const uuid = z.string().uuid();
const DAY = 86_400_000;
const LEADS = ["manager", "vp", "admin"];
const BUYER_WORDS = ["call", "email", "meeting", "document"];
const edit = z.object({
  title: z.string().max(200).nullable().optional(),
  phased: z.boolean().optional(),
  povPrice: z.number().min(0).max(100_000_000).nullable().optional(),
  povDays: z.number().int().min(7).max(365).nullable().optional(),
  povScope: z.string().max(300).nullable().optional(),
});
const lines = z.array(z.object({
  product: z.string().min(1).max(200), unit: z.string().max(100).nullable().optional(), qty: z.number().min(0).max(10_000_000),
  listPrice: z.number().min(0).max(100_000_000), discountPct: z.number().min(0).max(100), recurring: z.boolean(),
})).max(40);
const send = z.object({ recipients: z.array(z.object({ name: z.string().min(1).max(120), email: z.string().email().max(200).nullable().optional(), title: z.string().max(120).nullable().optional() })).min(1).max(10) });
const buyerEvent = z.object({
  kind: z.enum(["open", "section", "question", "share"]), section: z.string().max(40).nullable().optional(), note: z.string().max(2000).nullable().optional(),
  name: z.string().max(120).nullable().optional(), email: z.string().max(200).nullable().optional(), title: z.string().max(120).nullable().optional(),
});
export const SECTION_NAMES: Record<string, string> = { summary: "Summary", why_now: "Why now", what_you_get: "What you'll get", value: "The value", investment: "Investment", next_steps: "Next steps" };

const day = (d: Date | string | null) => (d ? new Date(typeof d === "string" ? `${d.slice(0, 10)}T12:00:00Z` : d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : null);
const firstName = (s: string) => s.split(" ")[0];
const role = async (db: Db) => (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role;

interface ProposalRow { id: string; deal_id: string; title: string | null; summary_quote_evidence_id: string | null; phased: boolean; pov_price: string | null; pov_days: number | null; pov_scope: string | null;
  discount_approved_by: string | null; discount_approved_pct: string | null; discount_reason: string | null; approver_name: string | null; send_approved_by: string | null; send_approved_truth: number | null; send_approver_name: string | null;
  deal_name: string; amount: string; owner_id: string; owner_name: string; account_id: string | null; account_name: string | null; mine: boolean }

async function loadProposal(db: Db, id: string) {
  return (await db.query<ProposalRow>(
    `SELECT p.*, d.name AS deal_name, d.amount, d.owner_id, u.name AS owner_name, d.account_id, a.name AS account_name, d.owner_id = app_user_id() AS mine,
            da.name AS approver_name, sa.name AS send_approver_name
     FROM proposals p JOIN deals d ON d.id = p.deal_id JOIN users u ON u.id = d.owner_id LEFT JOIN accounts a ON a.id = d.account_id
     LEFT JOIN users da ON da.id = p.discount_approved_by LEFT JOIN users sa ON sa.id = p.send_approved_by WHERE p.id = $1`, [id])).rows[0];
}

/** Everything the draft is built from: the account plan, the cockpit, the SE's story, the technical win, the value model, the quote and the mutual plan. */
async function inputFor(db: Db, p: ProposalRow): Promise<ProposalInput> {
  const acct = p.account_id;
  const plan = acct ? (await db.query("SELECT * FROM account_plans WHERE account_id = $1", [acct])).rows[0] : null;
  const [stakeholders, valueItems, capabilities, initiatives, steps, preps, criteria, lineRows] = await Promise.all([
    plan ? db.query("SELECT name, title, confirmed_role FROM plan_stakeholders WHERE plan_id = $1", [plan.id]).then((r) => r.rows) : [],
    plan ? db.query("SELECT label, amount, buyer_confirmed, kind FROM plan_value_items WHERE plan_id = $1 ORDER BY kind, amount DESC", [plan.id]).then((r) => r.rows) : [],
    plan ? db.query("SELECT capability, coverage FROM plan_capabilities WHERE plan_id = $1", [plan.id]).then((r) => r.rows) : [],
    acct ? db.query("SELECT title, inside_quote, inside_source, status FROM account_initiatives WHERE account_id = $1 ORDER BY created_at", [acct]).then((r) => r.rows) : [],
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
  };
}

/** What the buyer sees: the words, no highlights or internal sources. */
function buyerContent(d: ProposalDraft) {
  return {
    title: d.title, preparedFor: d.preparedFor,
    sections: d.sections.map((s) => ({ key: s.key, title: s.title, text: s.segments.map((g) => g.text), figures: s.figures?.map((f) => ({ label: f.label, value: f.value })), note: s.note, phases: s.phases })),
  };
}

/** After-send activity for the latest version, and the moves it suggests. */
async function activityFor(db: Db, proposalId: string, metNames: string[], ebName: string | null, at: Date) {
  const v = (await db.query<{ id: string; version: number; sent_at: Date; truth: number }>(
    "SELECT id, version, sent_at, truth FROM proposal_versions WHERE proposal_id = $1 ORDER BY version DESC LIMIT 1", [proposalId])).rows[0];
  if (!v) return null;
  const recipients = (await db.query<{ id: string; name: string; title: string | null; token: string; shared_by_name: string | null }>(
    `SELECT r.id, r.name, r.title, r.token, s.name AS shared_by_name FROM proposal_recipients r LEFT JOIN proposal_recipients s ON s.id = r.shared_by WHERE r.version_id = $1 ORDER BY r.created_at`, [v.id])).rows;
  const events = (await db.query<{ recipient_id: string; kind: string; section: string | null; note: string | null; at: Date }>(
    "SELECT recipient_id, kind, section, note, at FROM proposal_events WHERE version_id = $1 ORDER BY at DESC", [v.id])).rows;
  const who = new Map(recipients.map((r) => [r.id, r]));
  const reads = (rid: string, sec: string) => events.filter((e) => e.recipient_id === rid && e.kind === "section" && e.section === sec).length;
  const heat = Object.entries(SECTION_NAMES).map(([key, name]) => {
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
    const priceReads = reads(r.id, "investment") + reads(r.id, "value");
    if (r.shared_by_name && !known.has(r.name.toLowerCase()) && priceReads > 0)
      moves.push({ kind: "intro", to: r.shared_by_name, text: `${r.name}${r.title ? ` (${r.title})` : ""} read the ${reads(r.id, "investment") ? "investment" : "value"} ${priceReads > 1 ? `${priceReads} times` : ""} and hasn't met you. Ask ${firstName(r.shared_by_name)} for an intro.`.replace(/  +/g, " ") });
  }
  for (const e of events.filter((x) => x.kind === "question").slice(0, 2)) moves.push({ kind: "answer", to: who.get(e.recipient_id)!.name, text: `Answer ${firstName(who.get(e.recipient_id)!.name)}'s question: "${e.note}"` });
  const days = Math.floor((at.getTime() - new Date(v.sent_at).getTime()) / DAY);
  for (const r of recipients.filter((x) => !x.shared_by_name && !events.some((e) => e.recipient_id === x.id && e.kind === "open")))
    if (days >= 3) moves.push({ kind: "nudge", to: r.name, text: `${r.name} hasn't opened it in ${days} days. Send a two-line summary${ebName && r.name === ebName ? " with the payback" : ""}.` });
  return {
    version: v.version, sentAt: day(v.sent_at), truth: v.truth, opens: events.filter((e) => e.kind === "open").length, people: recipients.length,
    recipients: recipients.map((r) => ({ name: r.name, title: r.title, token: r.token, sharedBy: r.shared_by_name, opened: events.some((e) => e.recipient_id === r.id && e.kind === "open") })),
    heat, feed, moves: moves.slice(0, 3),
  };
}

export const proposalRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  const view = async (db: Db, id: string) => {
    const p = await loadProposal(db, id);
    if (!p) return null;
    const input = await inputFor(db, p);
    const draft = draftProposal(input);
    const asks = (await db.query<{ fix_key: string; asked_at: Date }>("SELECT fix_key, asked_at FROM proposal_asks WHERE proposal_id = $1", [id])).rows;
    const lineRows = (await db.query("SELECT id, product, unit, qty::float8 AS qty, list_price::float8 AS list_price, discount_pct::float8 AS discount_pct, recurring FROM proposal_lines WHERE proposal_id = $1 ORDER BY position", [id])).rows;
    const r = await role(db);
    const versions = (await db.query("SELECT version, truth, sent_at FROM proposal_versions WHERE proposal_id = $1 ORDER BY version DESC", [id])).rows
      .map((v) => ({ version: v.version, truth: v.truth, sentAt: day(v.sent_at) }));
    const eb = input.stakeholders.find((s) => s.role === "economic_buyer");
    const needsDiscountOk = draft.totals.maxDiscount > DISCOUNT_LIMIT && !(p.discount_approved_pct !== null && Number(p.discount_approved_pct) >= draft.totals.maxDiscount);
    const sendOk = draft.truth >= SEND_LINE || (p.send_approved_truth !== null && draft.truth >= p.send_approved_truth);
    return {
      id: p.id, dealId: p.deal_id, dealName: p.deal_name, accountId: p.account_id, accountName: p.account_name, owner: p.owner_name,
      canEdit: p.mine, canApprove: LEADS.includes(r) && !p.mine,
      draft: { ...draft, fixes: draft.fixes.map((f) => ({ ...f, asked: asks.some((a) => a.fix_key === f.key) ? day(asks.find((a) => a.fix_key === f.key)!.asked_at) : null })) },
      sendLine: SEND_LINE, discountLimit: DISCOUNT_LIMIT,
      settings: { title: p.title, phased: p.phased, povPrice: p.pov_price === null ? null : Number(p.pov_price), povDays: p.pov_days, povScope: p.pov_scope },
      lines: lineRows,
      forecast: { dealAmount: Number(p.amount), quoteAnnual: Math.round(draft.totals.annual), inSync: Math.round(Number(p.amount)) === Math.round(draft.totals.annual) },
      gates: {
        send: sendOk ? null : `Below ${SEND_LINE}%. A manager needs to OK sending it.`,
        sendApprovedBy: p.send_approver_name,
        discount: needsDiscountOk ? `${draft.totals.maxDiscount}% is over the ${DISCOUNT_LIMIT}% limit, so a manager approves it.` : null,
        discountApprovedBy: p.discount_approved_pct !== null && !needsDiscountOk && draft.totals.maxDiscount > DISCOUNT_LIMIT ? { name: p.approver_name, reason: p.discount_reason } : null,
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
        out.push({ id: v.id, dealId: v.dealId, dealName: v.dealName, accountName: v.accountName, owner: v.owner, annual: v.draft.totals.annual, truth: v.draft.truth,
          sent: v.activity ? { version: v.activity.version, sentAt: v.activity.sentAt, opens: v.activity.opens, people: v.activity.people } : null, move: v.activity?.moves[0]?.text ?? v.draft.fixes[0]?.title ?? null });
      }
      const open = (await db.query("SELECT d.id, d.name, d.amount::float8 AS amount FROM deals d WHERE NOT d.is_closed AND d.owner_id = app_user_id() AND NOT EXISTS (SELECT 1 FROM proposals p WHERE p.deal_id = d.id) ORDER BY d.amount DESC")).rows;
      return { proposals: out, startable: open };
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
           pov_price = CASE WHEN $5 THEN $6 ELSE pov_price END, pov_days = CASE WHEN $7 THEN $8 ELSE pov_days END, pov_scope = CASE WHEN $9 THEN $10 ELSE pov_scope END, updated_at = now()
         WHERE id = $1`,
        [req.params.id, x.title !== undefined, x.title?.trim() || null, x.phased ?? null, x.povPrice !== undefined, x.povPrice ?? null, x.povDays !== undefined, x.povDays ?? null, x.povScope !== undefined, x.povScope?.trim() || null]);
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
      await db.query("UPDATE deals SET amount = $2, updated_at = now() WHERE id = $1", [v.dealId, v.forecast.quoteAnnual]);
      await audit(db, req.ctx, { actorType: "user", action: "deal.amount_from_quote", entityType: "deal", entityId: v.dealId, details: { from: v.forecast.dealAmount, to: v.forecast.quoteAnnual } });
      return view(db, req.params.id);
    }),
  );

  /** Freeze this version and make one private link per person. Verity doesn't email it: the rep sends the links. */
  app.post<{ Params: { id: string } }>("/proposals/:id/send", (req, reply) =>
    inContext(req, async (db) => {
      const b = send.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Add at least one person to send it to" });
      if (bad(req.params.id) || !(await mine(db, req.params.id))) return reply.code(404).send({ error: "Proposal not found, or it isn't yours" });
      const v = (await view(db, req.params.id))!;
      if (v.gates.discount) return reply.code(409).send({ error: v.gates.discount });
      if (v.gates.send) return reply.code(409).send({ error: v.gates.send });
      const next = (v.versions[0]?.version ?? 0) + 1;
      const p = (await loadProposal(db, req.params.id))!;
      const content = buyerContent(draftProposal(await inputFor(db, p)));
      const ver = (await db.query<{ id: string }>(
        "INSERT INTO proposal_versions (tenant_id, proposal_id, version, content, truth, account_name, sent_by) VALUES ($1,$2,$3,$4,$5,$6,app_user_id()) RETURNING id",
        [req.ctx.tenantId, req.params.id, next, JSON.stringify(content), v.draft.truth, v.accountName ?? v.dealName])).rows[0]!;
      const links = [];
      for (const r of b.data.recipients)
        links.push((await db.query<{ name: string; token: string }>("INSERT INTO proposal_recipients (tenant_id, version_id, name, email, title) VALUES ($1,$2,$3,$4,$5) RETURNING name, token",
          [req.ctx.tenantId, ver.id, r.name.trim(), r.email ?? null, r.title ?? null])).rows[0]!);
      await audit(db, req.ctx, { actorType: "user", action: "proposal.send", entityType: "proposal", entityId: req.params.id, details: { version: next, truth: v.draft.truth, recipients: links.length } });
      return reply.code(201).send({ version: next, links });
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
    if (x.section && !SECTION_NAMES[x.section]) return reply.code(400).send({ error: "Invalid" });
    const r = (await pool.query("SELECT proposal_record_event($1,$2,$3,$4,$5,$6,$7) AS r",
      [req.params.token, x.kind, x.section ?? null, x.note ?? null, x.name ?? null, x.email ?? null, x.title ?? null])).rows[0]?.r;
    return r ?? reply.code(404).send({ error: "This link isn't valid" });
  });
};
