import type { FastifyPluginAsync } from "fastify";
import type pg from "pg";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { buyerEmailProblem, domainOfEmail, domainOfWebsite, FREE_MAIL, QUESTION_KEYS } from "@verity/core";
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
  items: z.array(z.object({ questionKey: qk.nullable(), askId: uuid.optional().nullable(), statement: z.string().trim().min(3).max(500) }).refine((i) => i.questionKey || i.askId)).min(1).max(10),
});
const answerBody = z.object({
  answers: z.array(z.object({ id: uuid, answer: z.enum(["confirmed", "corrected"]), correction: z.string().max(1000).optional().nullable() })).max(20),
  note: z.string().max(2000).optional().nullable(),
  /** From the emailed link, or from the code sent to the buyer. */
  key: token.optional().nullable(),
});
const codeBody = z.object({ code: z.string().trim().regex(/^\d{6}$/) });

/**
 * What the rep would ask the buyer to confirm: the latest claim on each question no buyer has
 * verified yet (a rep entry, or a line Claude read that the buyer didn't say outright). Rules, no AI.
 */
export async function confirmDraft(db: Db, dealId: string) {
  const rows = (await db.query<{ question_key: string; summary: string; ask_id: string | null }>(
    `SELECT DISTINCT ON (e.question_key) e.question_key, e.summary, k.id AS ask_id
     FROM evidence e LEFT JOIN account_asks k ON k.evidence_id = e.id AND k.status = 'answered'
     WHERE e.deal_id = $1 AND e.status = 'claimed' AND e.summary NOT LIKE '%Waiting for the buyer''s own words.'   -- a placeholder, nothing to confirm
       AND NOT EXISTS (SELECT 1 FROM evidence v WHERE v.deal_id = e.deal_id AND v.question_key = e.question_key AND v.status = 'verified')
     ORDER BY e.question_key, e.occurred_at DESC, e.created_at DESC`, [dealId])).rows;
  // Replies the rep typed that aren't about one of the deal's questions: a trait of the account, or something seen in public.
  const asks = (await db.query<{ id: string; answer_text: string }>(
    `SELECT k.id, k.answer_text FROM account_asks k JOIN deals d ON d.account_id = k.account_id
     WHERE d.id = $1 AND k.user_id = d.owner_id AND k.status = 'answered' AND length(k.answer_text) >= 3 AND (k.move_key LIKE 'init:%' OR k.move_key LIKE 'trait:%')
     ORDER BY k.answered_at DESC LIMIT 5`, [dealId])).rows;
  const order = QUESTION_KEYS as string[];
  const cut = (s: string) => (s.length <= 500 ? s : `${s.slice(0, 497)}...`);
  return [...rows.sort((a, b) => order.indexOf(a.question_key) - order.indexOf(b.question_key))
    .map((r) => ({ questionKey: r.question_key as string | null, askId: r.ask_id, statement: cut(r.summary) })),
    ...asks.map((k) => ({ questionKey: null, askId: k.id, statement: cut(k.answer_text) }))].slice(0, 10);
}

/** What an address has to match to stand for the buyer on this deal. */
async function emailRules(db: Db, dealId: string) {
  const ours = [...new Set((await db.query<{ email: string }>("SELECT email FROM users WHERE NOT is_system")).rows
    .map((u) => domainOfEmail(u.email)).filter((d): d is string => !!d && !FREE_MAIL.has(d)))];
  const site = (await db.query<{ website: string | null }>("SELECT a.website FROM deals d JOIN accounts a ON a.id = d.account_id WHERE d.id = $1", [dealId])).rows[0]?.website;
  return { ours, account: domainOfWebsite(site) };
}

/** The rep's side: draft, send, see answers, withdraw. */
export const confirmRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date; notify?: NotifyDeps }> = async (app, { inContext, now, notify }) => {
  app.get<{ Params: { id: string } }>("/deals/:id/confirm", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Deal not found" });
      const deal = (await db.query<{ id: string; owner_id: string }>("SELECT id, owner_id FROM deals WHERE id = $1", [req.params.id])).rows[0];
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      const reqs = (await db.query<{ id: string; token: string; buyer_name: string; buyer_title: string | null; created_at: Date; opened_at: Date | null;
        completed_at: Date | null; expired: boolean; buyer_note: string | null; created_by: string; buyer_email: string | null; emailed_at: Date | null; checked_at: Date | null }>(
        "SELECT *, expires_at <= now() AS expired FROM confirm_requests WHERE deal_id = $1 ORDER BY created_at DESC LIMIT 10", [deal.id])).rows;
      const items = reqs.length ? (await db.query<{ request_id: string; question_key: string | null; statement: string; answer: string | null; correction: string | null }>(
        "SELECT request_id, question_key, statement, answer, correction FROM confirm_items WHERE request_id = ANY($1::uuid[]) ORDER BY position", [reqs.map((r) => r.id)])).rows : [];
      const mine = deal.owner_id === req.ctx.userId;
      const people = mine ? (await db.query<{ name: string; title: string | null; email: string | null }>(
        `SELECT s.name, s.title, s.email FROM plan_stakeholders s JOIN account_plans p ON p.id = s.plan_id JOIN deals d ON d.account_id = p.account_id WHERE d.id = $1 ORDER BY s.name`, [deal.id])).rows : [];
      return {
        canSend: mine, people,
        // Without email, nobody can show the answers came from the buyer, so they stay "To confirm".
        canCheck: !!notify?.email,
        draft: mine ? await confirmDraft(db, deal.id) : [],
        requests: reqs.map((r) => ({
          id: r.id, buyerName: r.buyer_name, buyerTitle: r.buyer_title, createdAt: r.created_at, openedAt: r.opened_at, completedAt: r.completed_at,
          email: r.buyer_email, emailedAt: r.emailed_at, checked: !!r.checked_at,
          expired: r.expired, note: r.buyer_note,
          // Only the sender gets the link back; anyone else who can see the deal sees the answers.
          link: r.created_by === req.ctx.userId ? `/c/${r.token}` : null,
          items: items.filter((i) => i.request_id === r.id).map((i) => ({ questionKey: i.question_key, statement: i.statement, answer: i.answer, correction: i.correction })),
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
      for (const [i, it] of x.items.entries())
        await db.query("INSERT INTO confirm_items (tenant_id, request_id, position, question_key, statement, ask_id) VALUES ($1,$2,$3,$4,$5,(SELECT k.id FROM account_asks k JOIN deals d ON d.account_id = k.account_id WHERE k.id = $6 AND d.id = $7))",
          [req.ctx.tenantId, r.id, i, it.questionKey, it.statement, it.askId ?? null, deal.id]);
      await audit(db, req.ctx, { actorType: "user", action: "confirm.send", entityType: "deal", entityId: deal.id, details: { items: x.items.length, emailed: x.emailIt } });
      let emailed = false, emailProblem: string | null = null;
      if (x.emailIt && x.buyerEmail && notify) {
        const me = (await db.query<{ name: string; email: string }>("SELECT name, email FROM users WHERE id = app_user_id()")).rows[0]!;
        emailProblem = await emailBuyer(notify, {
          to: x.buyerEmail, fromName: me.name, replyTo: me.email, subject: "Did I get this right?",
          lines: [`Hi ${x.buyerName.split(" ")[0]},`, x.intro || "Here's what I took away from our conversation. A quick yes, or a correction in your own words, keeps us working from the same facts.",
            ...x.items.map((i) => `- ${i.statement}`), me.name],
          // After the #, so the key never reaches a server log.
          button: { label: "Confirm or correct this", url: `${notify.publicUrl.replace(/\/$/, "")}/c/${r.token}#k=${r.mail_key}` },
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
    return { ...r, needsCode: !!notify?.email && !!r.sentTo };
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
  app.post<{ Params: { token: string } }>("/c/:token", async (req, reply) => {
    const b = answerBody.safeParse(req.body);
    if (!b.success || !token.safeParse(req.params.token).success) return reply.code(400).send({ error: "Invalid" });
    const r = (await pool.query("SELECT confirm_answer($1, $2::jsonb, $3, $4) AS r", [req.params.token, JSON.stringify(b.data.answers), b.data.note ?? null, b.data.key ?? null])).rows[0]?.r;
    return r ?? reply.code(404).send({ error: "This link has expired or isn't valid" });
  });
};
