import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { pickContact, playDraft, triggerFor, whyNow, type PlayInput, type PlayPerson } from "@verity/core";
import { audit, type Db } from "@verity/db";
import { draftPlayV1, type AiGateway } from "@verity/ai";
import type { InContext } from "../app.js";
import { loadLibrary, personalityFor } from "./personality.js";

const uuid = z.string().uuid();
const startBody = z.object({ accountId: uuid, signalId: uuid.nullable().optional() });
const editBody = z.object({
  subject: z.string().trim().min(1).max(200).optional(), body: z.string().trim().min(1).max(4000).optional(),
  contactName: z.string().trim().max(120).nullable().optional(), contactTitle: z.string().trim().max(120).nullable().optional(),
  contactEmail: z.string().trim().email().max(200).nullable().optional().or(z.literal("")),
});
const statusBody = z.object({ status: z.enum(["sent", "replied", "booked", "skipped"]) });
const rewriteBody = z.object({ instruction: z.string().trim().max(300).nullable().optional() });

type Row = {
  id: string; account_id: string; account_name: string; signal_id: string | null; play_key: string; play_label: string; contact_name: string | null; contact_title: string | null;
  contact_email: string | null; contact_why: string | null; why_now: string[]; subject: string; body: string; follow_ups: { afterDays: number; body: string }[]; status: string;
  sent_at: Date | null; created_at: Date;
};

/** Everything a play is built from: the signal, the account's vertical (trigger, play, who buys, what they measure, proof), its people and room. */
async function playInput(db: Db, accountId: string, signalId: string | null, at: Date) {
  const acc = (await db.query<{ id: string; name: string }>("SELECT id, name FROM accounts WHERE id = $1 AND owner_id = app_user_id()", [accountId])).rows[0];
  if (!acc) return null;
  const sig = signalId ? (await db.query<{ headline: string; detail: string | null; source: string; kind: string; occurred_at: Date; person_name: string | null; person_title: string | null; suggested_opener: string | null }>(
    "SELECT headline, detail, source, kind, occurred_at, person_name, person_title, suggested_opener FROM account_signals WHERE id = $1 AND account_id = $2", [signalId, acc.id])).rows[0] : undefined;
  if (signalId && !sig) return null;
  const rep = (await db.query<{ name: string }>("SELECT name FROM users WHERE id = app_user_id()")).rows[0]!.name;
  const p = await personalityFor(db, acc.id, at, await loadLibrary(db)).catch(() => null);
  const traits = (p?.traits ?? []).filter((t) => t.state !== "different");
  const trig = sig ? triggerFor(traits as { id: string; kind: string; term: string; rule: { match?: string } }[], sig.headline) : null;
  const trigger = trig ? traits.find((t) => t.id === trig.id)! : null;
  const play = trigger && p?.chain.length ? (await db.query<{ product: string; opener: string }>(
    "SELECT product, opener FROM vertical_plays WHERE trigger_trait_key = $1 AND node_id = ANY($2::uuid[]) ORDER BY created_at DESC LIMIT 1", [trigger.key, p.chain.map((c) => c.id)])).rows[0] ?? null : null;
  const pick = (kind: string) => { const t = traits.find((x) => x.kind === kind); return t ? { term: t.term, text: t.text } : null; };
  const stakeholders: PlayPerson[] = (await db.query<{ name: string; title: string | null; email: string | null; role: string | null }>(
    `SELECT s.name, s.title, s.email, coalesce(s.confirmed_role, s.suggested_role) AS role FROM plan_stakeholders s JOIN account_plans ap ON ap.id = s.plan_id WHERE ap.account_id = $1`, [acc.id])).rows;
  const room = (await db.query<{ business_unit: string; product: string; amount: string }>(
    "SELECT business_unit, product, amount FROM white_space WHERE account_id = $1 AND status = 'open' ORDER BY amount DESC LIMIT 1", [acc.id])).rows[0];
  const input: PlayInput = {
    account: acc.name, repName: rep,
    signal: sig ? { headline: sig.headline, detail: sig.detail, source: sig.source, at: new Date(sig.occurred_at).toISOString().slice(0, 10),
      person: sig.person_name ? { name: sig.person_name, title: sig.person_title, email: null } : null, opener: sig.suggested_opener } : null,
    trigger: trigger ? { term: trigger.term, text: trigger.text } : null, play, usualBuyer: pick("role"), measure: pick("measure"), proof: pick("proof"),
    stakeholders, room: room ? { unit: room.business_unit, product: room.product, amount: Number(room.amount) } : null,
  };
  const key = trigger ? `trigger:${trigger.key}` : `signal:${sig?.kind ?? "white_space"}`;
  const label = trigger ? trigger.term : sig ? `${sig.kind.replace("_", " ")} signal` : "White space";
  return { input, key, label, account: acc };
}

async function results(db: Db, key: string) {
  const r = (await db.query<{ sent: number; replied: number; booked: number }>("SELECT * FROM play_results($1)", [key])).rows[0]!;
  return r;
}

const view = async (db: Db, r: Row, canRewrite: boolean) => ({
  id: r.id, accountId: r.account_id, account: r.account_name, signalId: r.signal_id, play: r.play_label, status: r.status, sentAt: r.sent_at,
  contact: r.contact_name ? { name: r.contact_name, title: r.contact_title, email: r.contact_email, why: r.contact_why } : null,
  whyNow: r.why_now, subject: r.subject, body: r.body, followUps: r.follow_ups, results: await results(db, r.play_key), canRewrite,
});

const load = async (db: Db, id: string) => (await db.query<Row>(
  "SELECT p.*, a.name AS account_name FROM signal_plays p JOIN accounts a ON a.id = p.account_id WHERE p.id = $1", [id])).rows[0];

/** Plays from signals: start (or reopen) the play for a signal, edit it, have Claude rewrite it, and mark how it went. */
export const playRoutes: FastifyPluginAsync<{ inContext: InContext; gateway?: AiGateway; now: () => Date }> = async (app, { inContext, gateway, now }) => {
  app.post("/plays", (req, reply) =>
    inContext(req, async (db) => {
      const b = startBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid play" });
      if (b.data.signalId) {
        const existing = (await db.query<{ id: string }>("SELECT id FROM signal_plays WHERE user_id = app_user_id() AND signal_id = $1", [b.data.signalId])).rows[0];
        if (existing) return view(db, (await load(db, existing.id))!, !!gateway);
      }
      const built = await playInput(db, b.data.accountId, b.data.signalId ?? null, now());
      if (!built) return reply.code(404).send({ error: "Account or signal not found, or the account isn't yours" });
      const contact = pickContact(built.input);
      const d = playDraft(built.input, contact);
      const id = (await db.query<{ id: string }>(
        `INSERT INTO signal_plays (tenant_id, user_id, account_id, signal_id, play_key, play_label, contact_name, contact_title, contact_email, contact_why, why_now, subject, body, follow_ups, created_at)
         VALUES ($1, app_user_id(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
        [req.ctx.tenantId, built.account.id, b.data.signalId ?? null, built.key, built.label, contact?.name ?? null, contact?.title ?? null, contact?.email ?? null, contact?.why ?? null,
          JSON.stringify(whyNow(built.input)), d.subject, d.body, JSON.stringify(d.followUps), now()])).rows[0]!.id;
      await audit(db, req.ctx, { actorType: "user", action: "play.start", entityType: "account", entityId: built.account.id, details: { play: built.key } });
      return reply.code(201).send(await view(db, (await load(db, id))!, !!gateway));
    }));

  app.get<{ Params: { id: string } }>("/plays/:id", (req, reply) =>
    inContext(req, async (db) => {
      const r = uuid.safeParse(req.params.id).success ? await load(db, req.params.id) : undefined;
      return r ? view(db, r, !!gateway) : reply.code(404).send({ error: "Play not found" });
    }));

  app.patch<{ Params: { id: string } }>("/plays/:id", (req, reply) =>
    inContext(req, async (db) => {
      const b = editBody.safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid edit" });
      const x = b.data;
      const n = (await db.query(
        `UPDATE signal_plays SET subject = coalesce($2, subject), body = coalesce($3, body),
           contact_name = CASE WHEN $4::boolean THEN $5 ELSE contact_name END, contact_title = CASE WHEN $4::boolean THEN $6 ELSE contact_title END,
           contact_email = CASE WHEN $7::boolean THEN nullif($8, '') ELSE contact_email END
         WHERE id = $1 AND user_id = app_user_id()`,
        [req.params.id, x.subject ?? null, x.body ?? null, x.contactName !== undefined, x.contactName ?? null, x.contactTitle ?? null, x.contactEmail !== undefined, x.contactEmail ?? null])).rowCount;
      if (!n) return reply.code(404).send({ error: "Play not found" });
      return view(db, (await load(db, req.params.id))!, !!gateway);
    }));

  /** Claude rewrites the first touch from the play's facts only. */
  app.post<{ Params: { id: string } }>("/plays/:id/rewrite", (req, reply) =>
    inContext(req, async (db) => {
      if (!gateway) return reply.code(409).send({ error: "Claude isn't connected for this Selverity" });
      const b = rewriteBody.safeParse(req.body ?? {});
      const r = uuid.safeParse(req.params.id).success ? await load(db, req.params.id) : undefined;
      if (!b.success || !r) return reply.code(404).send({ error: "Play not found" });
      const built = await playInput(db, r.account_id, r.signal_id, now());
      if (!built) return reply.code(404).send({ error: "Play not found" });
      const facts = [...r.why_now, ...(built.input.play ? [`What we offer for this: ${built.input.play.product}. Suggested opening: ${built.input.play.opener}`] : []),
        ...(built.input.proof ? [`Proof that lands: ${built.input.proof.text}`] : [])];
      const rep = (await db.query<{ name: string }>("SELECT name FROM users WHERE id = app_user_id()")).rows[0]!.name;
      const { output, aiCallId } = await gateway.run(db, req.ctx, draftPlayV1, {
        account: r.account_name, repName: rep, contact: r.contact_name ? { name: r.contact_name, title: r.contact_title } : null, facts,
        current: { subject: r.subject, body: r.body }, instruction: b.data.instruction ?? null }, []);
      await db.query("UPDATE signal_plays SET subject = $2, body = $3, ai_call_id = $4 WHERE id = $1 AND user_id = app_user_id()", [r.id, output.subject, output.body, aiCallId]);
      return view(db, (await load(db, r.id))!, true);
    }));

  /** How it went. Sent and booked also count in the Signal Sprint, so the rep's tally and pace stay in one place. */
  app.post<{ Params: { id: string } }>("/plays/:id/status", (req, reply) =>
    inContext(req, async (db) => {
      const b = statusBody.safeParse(req.body);
      const r = b.success && uuid.safeParse(req.params.id).success ? await load(db, req.params.id) : undefined;
      if (!b.success || !r) return reply.code(404).send({ error: "Play not found" });
      const at = now();
      const n = (await db.query(
        `UPDATE signal_plays SET status = $2, sent_at = CASE WHEN $2 = 'sent' THEN coalesce(sent_at, $3) ELSE sent_at END,
           outcome_at = CASE WHEN $2 IN ('replied', 'booked') THEN $3 ELSE outcome_at END WHERE id = $1 AND user_id = app_user_id()`, [r.id, b.data.status, at])).rowCount;
      if (!n) return reply.code(404).send({ error: "Play not found" });
      const sprint = b.data.status === "sent" ? "sent" : b.data.status === "booked" ? "booked" : b.data.status === "skipped" ? "skip" : null;
      if (sprint) await db.query("INSERT INTO build_block_outcomes (tenant_id, user_id, account_id, signal_id, outcome, created_at) VALUES ($1, app_user_id(), $2, $3, $4, $5)",
        [req.ctx.tenantId, r.account_id, r.signal_id, sprint, at]);
      await audit(db, req.ctx, { actorType: "user", action: "play.status", entityType: "account", entityId: r.account_id, details: { status: b.data.status } });
      return view(db, (await load(db, r.id))!, !!gateway);
    }));

  /** Which plays work, across the company: sent, replied and booked per play. Counts only. */
  app.get("/plays", (req) =>
    inContext(req, async (db) => {
      const mine = (await db.query<{ id: string; account: string; play: string; status: string; subject: string; created_at: Date }>(
        `SELECT p.id, a.name AS account, p.play_label AS play, p.status, p.subject, p.created_at FROM signal_plays p JOIN accounts a ON a.id = p.account_id
         WHERE p.user_id = app_user_id() ORDER BY p.created_at DESC LIMIT 20`)).rows;
      const keys = (await db.query<{ play_key: string; play_label: string }>("SELECT DISTINCT play_key, play_label FROM signal_plays")).rows;
      const board = [];
      for (const k of keys) board.push({ play: k.play_label, ...(await results(db, k.play_key)) });
      return { mine, board: board.filter((x) => x.sent > 0).sort((a, b) => b.booked / Math.max(1, b.sent) - a.booked / Math.max(1, a.sent)) };
    }));
};
