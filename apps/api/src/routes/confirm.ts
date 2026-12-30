import type { FastifyPluginAsync } from "fastify";
import type pg from "pg";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { agreedPoint, agreesToAll, BUYER_QUESTIONS, buyerEmailProblem, domainOfEmail, domainOfWebsite, emailLines, forBuyer, forTheBuyer, FREE_MAIL, QUESTION_KEYS, type QuestionKey } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { emailBuyer, type NotifyDeps } from "../notify.js";

const uuid = z.string().uuid();
const token = z.string().regex(/^[0-9a-f]{64}$/);
const qk = z.enum(QUESTION_KEYS as [string, ...string[]]);
const sendBody = z.object({
  buyerName: z.string().trim().min(1).max(120),
  buyerTitle: z.string().trim().max(120).optional().nullable(),
  buyerEmail: z.string().trim().email().max(200).optional().nullable().or(z.literal("")),
  intro: z.string().trim().max(1000).optional().nullable(),
  /** Selverity emails the link to the buyer, so one tap from their inbox counts. */
  emailIt: z.boolean().default(false),
  items: z.array(z.object({ questionKey: qk.nullable(), askId: uuid.optional().nullable(), kind: z.enum(["claim", "agreed", "question"]).default("claim"), statement: z.string().trim().min(3).max(500) }).refine((i) => i.questionKey || i.askId)).min(1).max(16).refine((x) => x.some((i) => i.kind !== "agreed"), "Ask them at least one thing"),
});
const answerBody = z.object({
  answers: z.array(z.object({ id: uuid, answer: z.enum(["confirmed", "corrected"]), correction: z.string().max(1000).optional().nullable() })).max(20),
  note: z.string().max(2000).optional().nullable(),
  /** From the emailed link, or from the code sent to the buyer. */
  key: token.optional().nullable(),
});
const passBody = z.object({
  name: z.string().trim().min(1).max(120), title: z.string().trim().max(120).optional().nullable(), email: z.string().trim().email().max(200), key: token,
});
const PASS_PROBLEMS: Record<string, string> = {
  not_checked: "Send your own answers first, so we know this is coming from you.",
  other_company: "Use a work address at your own company.",
  same_person: "That's your own address. Add a colleague's.",
  already_sent: "They already have it.",
  too_many: "This has been passed on five times. Ask for a new link to share it further.",
};
const codeBody = z.object({ code: z.string().trim().regex(/^\d{6}$/) });

const cut = (s: string) => (s.length <= 500 ? s : `${s.slice(0, 497)}...`);

/**
 * What still waits on the buyer: the latest claim on each question (a rep entry, or a line Claude read that the buyer
 * didn't say outright) and everything else heard in that same conversation, unless the buyer has confirmed that question
 * since. News on a question already confirmed counts: buyers change their minds. sentAt is set
 * when the buyer has been asked about it since. Rules, no AI.
 */
export async function openClaims(db: Db, dealId: string) {
  const rows = (await db.query<{ question_key: string; summary: string; ask_id: string | null; sent_at: Date | null }>(
    `SELECT question_key, summary, ask_id, sent_at FROM (
       SELECT e.question_key, e.summary, k.id AS ask_id, e.occurred_at, e.created_at, rank() OVER (PARTITION BY e.question_key ORDER BY e.occurred_at DESC) AS n,
         (SELECT max(r.created_at) FROM confirm_items i JOIN confirm_requests r ON r.id = i.request_id WHERE r.deal_id = e.deal_id AND i.question_key = e.question_key
            AND i.answer IS NULL AND r.expires_at > now() AND r.created_at >= e.occurred_at) AS sent_at
       FROM evidence e LEFT JOIN account_asks k ON k.evidence_id = e.id AND k.status = 'answered'
       WHERE e.deal_id = $1 AND e.status = 'claimed' AND e.summary NOT LIKE '%Waiting for the buyer''s own words.'   -- a placeholder, nothing to confirm
         AND NOT EXISTS (SELECT 1 FROM evidence v WHERE v.deal_id = e.deal_id AND v.question_key = e.question_key AND v.status = 'verified' AND v.occurred_at >= e.occurred_at)
     ) x WHERE n = 1 ORDER BY occurred_at DESC, created_at`, [dealId])).rows;
  const order = QUESTION_KEYS as string[];
  return rows.sort((a, b) => order.indexOf(a.question_key) - order.indexOf(b.question_key))
    .map((r) => ({ questionKey: r.question_key, askId: r.ask_id, statement: cut(forBuyer(r.summary)), sentAt: r.sent_at }));
}

/** What the rep would ask the buyer to confirm next. Anything already sent waits for their answer instead. */
export async function confirmDraft(db: Db, dealId: string): Promise<{ questionKey: string | null; askId: string | null; statement: string }[]> {
  const claims = (await openClaims(db, dealId)).filter((c) => !c.sentAt);
  // Replies the rep typed that aren't about one of the deal's questions: a trait of the account, or something seen in public.
  const asks = (await db.query<{ id: string; answer_text: string }>(
    `SELECT k.id, k.answer_text FROM account_asks k JOIN deals d ON d.account_id = k.account_id
     WHERE d.id = $1 AND k.user_id = d.owner_id AND k.status = 'answered' AND length(k.answer_text) >= 3 AND (k.move_key LIKE 'init:%' OR k.move_key LIKE 'trait:%')
     ORDER BY k.answered_at DESC LIMIT 5`, [dealId])).rows;
  return [...claims.map(({ questionKey, askId, statement }) => ({ questionKey, askId, statement })),
    ...asks.map((k) => ({ questionKey: null, askId: k.id, statement: cut(forBuyer(k.answer_text)) }))].slice(0, 10);
}

/** What the buyer already agreed to, to set the scene on their page, and what nobody has heard yet, as questions they can answer. */
export async function agreedAndOpen(db: Db, dealId: string) {
  const rows = (await db.query<{ question_key: string; status: string; quote: string | null; summary: string; speaker: string | null }>(
    `SELECT DISTINCT ON (question_key) question_key, status, quote, summary, speaker FROM evidence WHERE deal_id = $1 ORDER BY question_key, occurred_at DESC, created_at DESC`, [dealId])).rows;
  const agreed = rows.filter((x) => x.status === "verified" && forTheBuyer(x.question_key)).map((x) => ({ questionKey: x.question_key, statement: cut(agreedPoint(x)), by: x.speaker?.replace(/\s*\([^)]*\)$/, "") ?? null }));
  const open = (Object.entries(BUYER_QUESTIONS) as [QuestionKey, string][]).filter(([k]) => !rows.some((x) => x.question_key === k)).map(([questionKey, statement]) => ({ questionKey, statement }));
  return { agreed, open };
}

/** Our own email domains: nobody at one can stand for a buyer. */
export async function ourDomains(db: Db): Promise<string[]> {
  return [...new Set((await db.query<{ email: string }>("SELECT email FROM users WHERE NOT is_system")).rows
    .map((u) => domainOfEmail(u.email)).filter((d): d is string => !!d && !FREE_MAIL.has(d)))];
}

/** What an address has to match to stand for the buyer on this deal. */
async function emailRules(db: Db, dealId: string) {
  const ours = await ourDomains(db);
  const site = (await db.query<{ website: string | null }>("SELECT a.website FROM deals d JOIN accounts a ON a.id = d.account_id WHERE d.id = $1", [dealId])).rows[0]?.website;
  return { ours, account: domainOfWebsite(site) };
}

/** The recap's subject, which a reply carries back. */
export const RECAP_SUBJECT = "Did I get this right?";

/**
 * A buyer who answers the recap by email instead of the link. A plain yes, from the address it was sent to, confirms
 * what was in it. Anything else is left to be read like any other email. Returns how many points it confirmed.
 */
export async function confirmFromReply(db: Db, msg: { subject: string; from: string; at: string; text: string }): Promise<number> {
  if (!new RegExp(`^(re|aw|sv|antw)\\s*:.*${RECAP_SUBJECT.replace("?", "\\?")}`, "i").test(msg.subject.trim())) return 0;
  if (!agreesToAll(emailLines(msg.text).join("\n"))) return 0;
  const r = (await db.query<{ id: string; token: string; mail_key: string }>(
    `SELECT id, token, mail_key FROM confirm_requests WHERE created_by = app_user_id() AND lower(buyer_email) = lower($1) AND emailed_at <= $2
       AND completed_at IS NULL AND expires_at > now() ORDER BY emailed_at DESC LIMIT 1`, [msg.from, msg.at])).rows[0];
  if (!r) return 0;
  const items = (await db.query<{ id: string }>("SELECT id FROM confirm_items WHERE request_id = $1 AND answer IS NULL AND kind = 'claim'", [r.id])).rows;
  const done = (await db.query("SELECT confirm_answer($1, $2::jsonb, NULL, $3) AS r", [r.token, JSON.stringify(items.map((i) => ({ id: i.id, answer: "confirmed" }))), r.mail_key])).rows[0]?.r;
  return done?.confirmed ?? 0;
}

/** The rep's side: draft, send, see answers, withdraw. */
export const confirmRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date; notify?: NotifyDeps }> = async (app, { inContext, now, notify }) => {
  app.get<{ Params: { id: string } }>("/deals/:id/confirm", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Deal not found" });
      const deal = (await db.query<{ id: string; owner_id: string }>("SELECT id, owner_id FROM deals WHERE id = $1", [req.params.id])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      const reqs = (await db.query<{ id: string; token: string; buyer_name: string; buyer_title: string | null; created_at: Date; opened_at: Date | null;
        completed_at: Date | null; expired: boolean; buyer_note: string | null; created_by: string; buyer_email: string | null; emailed_at: Date | null; checked_at: Date | null; passed_from: string | null }>(
        "SELECT r.*, r.expires_at <= now() AS expired, p.buyer_name AS passed_from FROM confirm_requests r LEFT JOIN confirm_requests p ON p.id = r.passed_by WHERE r.deal_id = $1 ORDER BY r.created_at DESC LIMIT 10", [deal.id])).rows;
      const items = reqs.length ? (await db.query<{ request_id: string; question_key: string | null; statement: string; kind: string; answer: string | null; correction: string | null }>(
        "SELECT request_id, question_key, statement, kind, answer, correction FROM confirm_items WHERE request_id = ANY($1::uuid[]) ORDER BY position", [reqs.map((r) => r.id)])).rows : [];
      const mine = deal.owner_id === req.ctx.userId;
      const people = mine ? (await db.query<{ name: string; title: string | null; email: string | null }>(
        `SELECT s.name, s.title, s.email FROM plan_stakeholders s JOIN account_plans p ON p.id = s.plan_id JOIN deals d ON d.account_id = p.account_id WHERE d.id = $1 ORDER BY s.name`, [deal.id])).rows : [];
      return {
        canSend: mine, people,
        // Without email, nobody can show the answers came from the buyer, so they stay "To confirm".
        canCheck: !!notify?.email,
        draft: mine ? await confirmDraft(db, deal.id) : [],
        ...(mine ? await agreedAndOpen(db, deal.id) : { agreed: [], open: [] }),
        requests: reqs.map((r) => ({
          id: r.id, buyerName: r.buyer_name, buyerTitle: r.buyer_title, createdAt: r.created_at, openedAt: r.opened_at, completedAt: r.completed_at,
          email: r.buyer_email, emailedAt: r.emailed_at, checked: !!r.checked_at, passedFrom: r.passed_from,
          expired: r.expired, note: r.buyer_note,
          // Only the sender gets the link back; anyone else who can see the deal sees the answers.
          link: r.created_by === req.ctx.userId && !r.passed_from ? `/c/${r.token}` : null,
          items: items.filter((i) => i.request_id === r.id).map((i) => ({ questionKey: i.question_key, statement: i.statement, kind: i.kind, answer: i.answer, correction: i.correction })),
        })),
      };
    }),
  );

  app.post<{ Params: { id: string } }>("/deals/:id/confirm", (req, reply) =>
    inContext(req, async (db) => {
      const b = sendBody.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Add the buyer's name and at least one thing to confirm", details: b.success ? undefined : b.error.issues });
      const deal = (await db.query<{ id: string; owner_id: string }>("SELECT id, owner_id FROM deals WHERE id = $1", [req.params.id])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      if (deal.owner_id !== req.ctx.userId) return reply.code(403).send({ error: "Only the deal owner sends Buyer Confirm links" });
      const x = b.data;
      if (x.buyerEmail) {
        const rules = await emailRules(db, deal.id);
        const problem = buyerEmailProblem(x.buyerEmail, rules.ours, rules.account);
        if (problem) return reply.code(400).send({ error: problem });
      } else if (notify?.email) return reply.code(400).send({ error: "Add the buyer's work email, so their answers count as their own" });
      const r = (await db.query<{ id: string; token: string; mail_key: string }>(
        `INSERT INTO confirm_requests (tenant_id, deal_id, buyer_name, buyer_title, buyer_email, intro, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, token, mail_key`,
        [req.ctx.tenantId, deal.id, x.buyerName, x.buyerTitle || null, x.buyerEmail || null, x.intro || null, req.ctx.userId, now()])).rows[0]!;
      // What was already agreed goes out in the buyer's own words, whatever the form sent, and says who said it when that's someone else.
      const said = (await agreedAndOpen(db, deal.id)).agreed;
      for (const [i, it] of x.items.entries()) {
        const was = it.kind === "agreed" ? said.find((a) => a.questionKey === it.questionKey) : undefined;
        if (it.kind === "agreed" && !was) continue;
        await db.query("INSERT INTO confirm_items (tenant_id, request_id, position, question_key, statement, ask_id, kind, agreed_by) VALUES ($1,$2,$3,$4,$5,(SELECT k.id FROM account_asks k JOIN deals d ON d.account_id = k.account_id WHERE k.id = $6 AND d.id = $7),$8,$9)",
          [req.ctx.tenantId, r.id, i, it.questionKey, was?.statement ?? it.statement, it.askId ?? null, deal.id, it.kind, was?.by && was.by.toLowerCase() !== x.buyerName.toLowerCase() ? was.by.slice(0, 120) : null]);
      }
      await audit(db, req.ctx, { actorType: "user", action: "confirm.send", entityType: "deal", entityId: deal.id, details: { items: x.items.length, emailed: x.emailIt } });
      let emailed = false, emailProblem: string | null = null;
      if (x.emailIt && x.buyerEmail && notify) {
        const me = (await db.query<{ name: string; email: string }>("SELECT name, email FROM users WHERE id = app_user_id()")).rows[0]!;
        // A reply can only count when Selverity can see it in the rep's own mailbox.
        const reads = !!(await db.query("SELECT 1 FROM capture_connections WHERE user_id = app_user_id() AND provider IN ('google', 'microsoft') AND status = 'connected'")).rowCount;
        const page = `${notify.publicUrl.replace(/\/$/, "")}/c/${r.token}`;
        const saved = (await db.query<{ id: string; statement: string; kind: string }>("SELECT id, statement, kind FROM confirm_items WHERE request_id = $1 ORDER BY position", [r.id])).rows;
        const claims = saved.filter((i) => i.kind === "claim"), questions = saved.filter((i) => i.kind === "question");
        emailProblem = await emailBuyer(notify, {
          to: x.buyerEmail, fromName: me.name, replyTo: me.email, subject: RECAP_SUBJECT,
          lines: [`Hi ${x.buyerName.split(" ")[0]},`, x.intro || "Here's what I took away from our conversation. A quick yes, or a correction in your own words, keeps us working from the same facts.",
            // One or two things can be answered from the email itself; more than that reads better on the page.
            ...claims.map((i) => ({ text: `- ${i.statement}`, links: claims.length <= 2 ? [{ label: "That's right", url: `${page}?i=${i.id}&a=yes#k=${r.mail_key}` }, { label: "Not quite", url: `${page}?i=${i.id}&a=no#k=${r.mail_key}` }] : [] })),
            ...(questions.length ? [claims.length ? "I'd also like to ask:" : "I'd like to ask:", ...questions.map((i) => `- ${i.statement}`)] : []), ...(reads && !questions.length ? ["You can also reply \"yes\", or tell me what I got wrong."] : []), me.name],
          // After the #, so the key never reaches a server log.
          button: { label: questions.length && !claims.length ? "Answer" : "Confirm or correct this", url: `${page}#k=${r.mail_key}` },
        });
        emailed = !emailProblem;
        if (emailed) await db.query("UPDATE confirm_requests SET emailed_at = $2 WHERE id = $1", [r.id, now()]);
      }
      return reply.code(201).send({ id: r.id, link: `/c/${r.token}`, emailed, emailProblem });
    }),
  );

  app.post<{ Params: { id: string } }>("/confirm/:id/withdraw", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Not found" });
      const n = (await db.query("UPDATE confirm_requests SET expires_at = now() WHERE id = $1 AND created_by = app_user_id()", [req.params.id])).rowCount;
      if (!n) return reply.code(404).send({ error: "Not found" });
      await audit(db, req.ctx, { actorType: "user", action: "confirm.withdraw", entityType: "confirm_request", entityId: req.params.id });
      return { ok: true };
    }),
  );
};

/**
 * The buyer's side. No sign-in: the private token reaches only its own request. Anyone the link was passed to can
 * read it, so answers count as the buyer's own words only with the key from their mailbox: it's in the link
 * Selverity emails them, and the code sent there returns it.
 */
export const publicConfirmRoutes: FastifyPluginAsync<{ pool: pg.Pool; notify?: NotifyDeps }> = async (app, { pool, notify }) => {
  app.get<{ Params: { token: string } }>("/c/:token", async (req, reply) => {
    if (!token.safeParse(req.params.token).success) return reply.code(404).send({ error: "This link isn't valid" });
    const r = (await pool.query("SELECT confirm_for_token($1) AS c", [req.params.token])).rows[0]?.c;
    if (!r) return reply.code(404).send({ error: "This link isn't valid" });
    await pool.query("SELECT confirm_opened($1)", [req.params.token]);
    const promises = (await pool.query("SELECT confirm_promises($1) AS p", [req.params.token])).rows[0]!.p;
    return { ...r, promises, needsCode: !!notify?.email && !!r.sentTo };
  });
  app.post<{ Params: { token: string } }>("/c/:token/code", async (req, reply) => {
    if (!token.safeParse(req.params.token).success) return reply.code(404).send({ error: "This link isn't valid" });
    if (!notify?.email) return reply.code(503).send({ error: "Codes can't be sent from this server" });
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const r = (await pool.query("SELECT confirm_code_new($1, $2) AS r", [req.params.token, code])).rows[0]?.r as { problem?: string; email?: string; company?: string } | null;
    if (!r || r.problem === "no_email") return reply.code(404).send({ error: "This link has expired or isn't valid" });
    if (r.problem) return reply.code(429).send({ error: r.problem === "wait" ? "A code was just sent. Wait a minute before asking for another." : "Too many codes were sent for this link. Ask for a new link." });
    const failed = await emailBuyer(notify, { to: r.email!, fromName: r.company!, subject: `${code} is your code`, lines: [`Your code is ${code}. It works for 15 minutes.`, `Enter it on the page from ${r.company} to send your answers. If you didn't ask for it, ignore this email.`] });
    if (failed) { req.log.warn({ failed }, "confirm code not sent"); return reply.code(502).send({ error: "The code couldn't be sent. Try again in a minute." }); }
    return { ok: true };
  });
  app.post<{ Params: { token: string } }>("/c/:token/check", async (req, reply) => {
    const b = codeBody.safeParse(req.body);
    if (!b.success || !token.safeParse(req.params.token).success) return reply.code(400).send({ error: "Enter the 6-digit code" });
    const key = (await pool.query("SELECT confirm_code_check($1, $2) AS k", [req.params.token, b.data.code])).rows[0]?.k;
    return key ? { key } : reply.code(400).send({ error: "That code isn't right or has expired" });
  });
  /** A visit from the buyer's own mailbox. Whoever else holds the link isn't counted. */
  app.post<{ Params: { token: string } }>("/c/:token/seen", async (req, reply) => {
    const b = z.object({ key: token }).safeParse(req.body);
    if (!b.success || !token.safeParse(req.params.token).success) return reply.code(400).send({ error: "Invalid" });
    await pool.query("SELECT confirm_seen($1, $2)", [req.params.token, b.data.key]);
    return { ok: true };
  });
  /** The buyer marks their own promise done, or moves its date. */
  app.post<{ Params: { token: string } }>("/c/:token/promise", async (req, reply) => {
    const b = z.object({ key: token, id: uuid, due: z.string().date().optional().nullable() }).safeParse(req.body);
    if (!b.success || !token.safeParse(req.params.token).success) return reply.code(400).send({ error: "Invalid" });
    if (b.data.due && Date.parse(b.data.due) < Date.now() - 2 * 86_400_000) return reply.code(400).send({ error: "Pick a date that hasn't passed" });
    const ok = (await pool.query("SELECT confirm_promise($1, $2, $3, $4) AS ok", [req.params.token, b.data.key, b.data.id, b.data.due ?? null])).rows[0]!.ok;
    return ok ? { ok: true } : reply.code(404).send({ error: "That couldn't be changed from this link" });
  });
  /** The buyer passes the page to a colleague, who answers for themselves from their own mailbox. */
  app.post<{ Params: { token: string } }>("/c/:token/pass", async (req, reply) => {
    const b = passBody.safeParse(req.body);
    if (!b.success || !token.safeParse(req.params.token).success) return reply.code(400).send({ error: "Add your colleague's name and work email" });
    if (!notify?.email) return reply.code(503).send({ error: "This server can't send email" });
    const x = b.data;
    const r = (await pool.query("SELECT confirm_pass($1, $2, $3, $4, $5) AS r", [req.params.token, x.key, x.name, x.title ?? "", x.email.toLowerCase()])).rows[0]?.r as
      { problem?: string; token: string; key: string; from: string; company: string; rep: string; repEmail: string } | null;
    if (!r) return reply.code(404).send({ error: "This link has expired or isn't valid" });
    if (r.problem) return reply.code(400).send({ error: PASS_PROBLEMS[r.problem] ?? "That couldn't be sent" });
    const failed = await emailBuyer(notify, {
      to: x.email, fromName: r.company, replyTo: r.repEmail, subject: `${r.from} would like you to check this`,
      lines: [`Hi ${x.name.split(" ")[0]},`, `${r.from} asked us to send you what they agreed with ${r.rep} at ${r.company}. Is it right from where you sit? It takes about a minute, and you can put anything right in your own words.`],
      button: { label: "See what was agreed", url: `${notify.publicUrl.replace(/\/$/, "")}/c/${r.token}#k=${r.key}` },
    });
    await pool.query("SELECT confirm_passed($1, $2, $3)", [r.token, r.key, !failed]);
    if (failed) { req.log.warn({ failed }, "colleague email not sent"); return reply.code(502).send({ error: "The email couldn't be sent. Try again in a minute." }); }
    return { ok: true, name: x.name };
  });
  app.post<{ Params: { token: string } }>("/c/:token", async (req, reply) => {
    const b = answerBody.safeParse(req.body);
    if (!b.success || !token.safeParse(req.params.token).success) return reply.code(400).send({ error: "Invalid" });
    const r = (await pool.query("SELECT confirm_answer($1, $2::jsonb, $3, $4) AS r", [req.params.token, JSON.stringify(b.data.answers), b.data.note ?? null, b.data.key ?? null])).rows[0]?.r;
    return r ?? reply.code(404).send({ error: "This link has expired or isn't valid" });
  });
};
