import type pg from "pg";
import { decryptTokens, encryptTokens } from "@verity/crm";
import { domainOfEmail, domainOfWebsite, emailLines, FREE_MAIL, matchConversation, pickDeal, type MatchAccount } from "@verity/core";
import { audit, withContext, type Db, type RequestContext } from "@verity/db";
import { extractAndStoreEvidence, type AiGateway } from "@verity/ai";
import { confirmFromReply } from "../routes/confirm.js";
import { importCall } from "../routes/calls.js";
import { CaptureClient, type CaptureDeps, type CaptureProvider } from "./providers.js";

const DAY = 86_400_000;

export interface CaptureStats { meetings: number; emails: number; recordings: number; evidence: number }

/** The accounts this person can see, with the domain from their website, and the deals on them. */
export async function matchContext(db: Db) {
  const accounts = (await db.query<{ id: string; website: string | null }>("SELECT id, website FROM accounts")).rows
    .map((a): MatchAccount => ({ id: a.id, domain: domainOfWebsite(a.website) }));
  const deals = (await db.query<{ id: string; account_id: string; owner_id: string; is_closed: boolean; close_date: string | null }>(
    "SELECT id, account_id, owner_id, is_closed, close_date::text AS close_date FROM deals WHERE account_id IS NOT NULL")).rows
    .map((d) => ({ id: d.id, accountId: d.account_id, ownerId: d.owner_id, isClosed: d.is_closed, closeDate: d.close_date }));
  // Our own domains: where the company's people have their email (never a personal mail domain).
  const ours = [...new Set((await db.query<{ email: string }>("SELECT email FROM users WHERE NOT is_system")).rows
    .map((u) => domainOfEmail(u.email)).filter((d): d is string => !!d && !FREE_MAIL.has(d)))];
  return { accounts, deals, ours };
}
type MatchCtx = Awaited<ReturnType<typeof matchContext>>;

export function dealFor(m: MatchCtx, emails: string[], userId: string) {
  const c = matchConversation(emails, m.ours, m.accounts);
  if (!c.accountId) return { ...c, dealId: null };
  return { ...c, dealId: pickDeal(m.deals.filter((d) => d.accountId === c.accountId), userId)?.id ?? null };
}

/**
 * One sync for one person's connection: calendar meetings from a week back to two weeks ahead, buyer emails from the
 * last week (each read once for evidence), and Zoom transcripts from the last week. Everything is matched to an account
 * by the buyer's email domain; nothing that can't be matched is kept.
 */
export async function syncCapture(db: Db, ctx: RequestContext, client: CaptureClient, gateway: AiGateway | undefined, now: Date): Promise<CaptureStats> {
  const m = await matchContext(db);
  const stats: CaptureStats = { meetings: 0, emails: 0, recordings: 0, evidence: 0 };
  const p = client.provider;

  if (p === "google" || p === "microsoft") {
    for (const e of await client.events(new Date(now.getTime() - 7 * DAY), new Date(now.getTime() + 14 * DAY))) {
      const hit = dealFor(m, e.attendees, ctx.userId);
      if (!hit.accountId) continue;
      const key = `cal:${p}:${ctx.userId}:${e.id}`;   // the same event sits in every attendee's calendar
      if (e.cancelled) { await db.query("DELETE FROM activities WHERE crm_id = $1 AND owner_id = app_user_id()", [key]); continue; }
      const r = await db.query(
        `INSERT INTO activities (tenant_id, owner_id, deal_id, kind, subject, occurred_at, crm_id) VALUES ($1, app_user_id(), $2, 'meeting', $3, $4, $5)
         ON CONFLICT (tenant_id, crm_id) DO UPDATE SET subject = EXCLUDED.subject, occurred_at = EXCLUDED.occurred_at, deal_id = coalesce(activities.deal_id, EXCLUDED.deal_id)
         RETURNING (xmax = 0) AS inserted`,
        [ctx.tenantId, hit.dealId, e.title.slice(0, 300), e.start, key]);
      if (r.rows[0]?.inserted) stats.meetings++;
    }

    for (const msg of await client.messages(new Date(now.getTime() - 7 * DAY))) {
      const hit = dealFor(m, [msg.from, ...msg.to], ctx.userId);
      if (!hit.accountId) continue;
      const fromBuyer = hit.buyers.includes(msg.from.toLowerCase());
      const key = `mail:${p}:${ctx.userId}:${msg.id}`;
      const ins = (await db.query<{ id: string; evidence_read: boolean }>(
        `INSERT INTO activities (tenant_id, owner_id, deal_id, kind, subject, occurred_at, crm_id, from_buyer, buyer) VALUES ($1, app_user_id(), $2, 'email', $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, crm_id) DO NOTHING RETURNING id, evidence_read`,
        [ctx.tenantId, hit.dealId, msg.subject.slice(0, 300) || "(no subject)", msg.at, key, fromBuyer, fromBuyer ? msg.from.toLowerCase() : hit.buyers[0] ?? null])).rows[0];
      if (!ins) continue;
      stats.emails++;
      const agreed = await confirmFromReply(db, msg);
      if (agreed) { stats.evidence += agreed; continue; }
      // Only email the buyer wrote can carry buyer evidence.
      if (gateway && hit.dealId && fromBuyer) {
        const lines = emailLines(msg.text);
        if (lines.length) {
          const deal = (await db.query<{ name: string }>("SELECT name FROM deals WHERE id = $1", [hit.dealId])).rows[0]!;
          stats.evidence += await extractAndStoreEvidence(gateway, db, ctx, hit.dealId, {
            dealName: deal.name, sourceRef: `email:${p}:${msg.id}`, repEntries: {},
            lines: lines.map((t, i) => ({ at: `p${i + 1}`, speaker: msg.from, side: "buyer" as const, text: t })),
          }, "email", new Date(msg.at));
        }
        await db.query("UPDATE activities SET evidence_read = true WHERE id = $1", [ins.id]);
      }
    }
  }

  if (p === "zoom") {
    for (const rec of await client.recordings(new Date(now.getTime() - 7 * DAY), now)) {
      if (!rec.transcriptUrl) continue;
      const ref = `zoom:${ctx.userId}:${rec.id}`;
      if ((await db.query("SELECT 1 FROM calls WHERE external_ref = $1", [ref])).rowCount) continue;
      // The deal: the calendar meeting this person had at the same time.
      const start = new Date(rec.start);
      const meeting = (await db.query<{ deal_id: string }>(
        `SELECT deal_id FROM activities WHERE owner_id = app_user_id() AND kind = 'meeting' AND deal_id IS NOT NULL
           AND occurred_at BETWEEN $1 AND $2 ORDER BY abs(extract(epoch FROM occurred_at - $3::timestamptz)) LIMIT 1`,
        [new Date(start.getTime() - 30 * 60_000), new Date(start.getTime() + 30 * 60_000), start])).rows[0];
      if (!meeting) continue;
      const vtt = await client.text(rec.transcriptUrl);
      const r = await importCall(db, ctx, gateway, meeting.deal_id, { source: "zoom", title: rec.title.slice(0, 300), occurredAt: start.toISOString(), vtt, externalRef: ref });
      if (r) { stats.recordings++; stats.evidence += r.evidenceStored ?? 0; }
    }
  }
  return stats;
}

/** Load a connection, sync it, and record the outcome. Errors are kept on the connection for the settings page. */
export async function runCaptureSync(pool: pg.Pool, deps: CaptureDeps, gateway: AiGateway | undefined, who: { tenantId: string; userId: string; provider: CaptureProvider }, now = new Date()) {
  return withContext(pool, { tenantId: who.tenantId, userId: who.userId }, async (db) => {
    const c = (await db.query<{ encrypted_tokens: string | null }>("SELECT encrypted_tokens FROM capture_connections WHERE provider = $1", [who.provider])).rows[0];
    if (!c?.encrypted_tokens || !deps.providers[who.provider]) return null;
    const client = new CaptureClient(deps, who.provider, decryptTokens(c.encrypted_tokens, deps.tokenKey), async (t) => {
      await db.query("UPDATE capture_connections SET encrypted_tokens = $2, token_expires_at = $3 WHERE provider = $1", [who.provider, encryptTokens(t, deps.tokenKey), t.expiresAt]);
    });
    try {
      const stats = await syncCapture(db, { tenantId: who.tenantId, userId: who.userId }, client, gateway, now);
      await db.query("UPDATE capture_connections SET status = 'connected', last_error = NULL, last_synced_at = $2, stats = $3 WHERE provider = $1",
        [who.provider, now, JSON.stringify(stats)]);
      await audit(db, { tenantId: who.tenantId, userId: who.userId }, { actorType: "sync", action: "capture.sync", entityType: "capture_connection", entityId: who.provider, details: { ...stats } });
      return stats;
    } catch (err) {
      await db.query("UPDATE capture_connections SET status = 'error', last_error = $2, last_synced_at = $3 WHERE provider = $1", [who.provider, (err as Error).message.slice(0, 500), now]);
      return null;
    }
  });
}

/** Every 15 minutes: sync each connection that hasn't synced in that time. */
export function startCaptureScheduler(pool: pg.Pool, deps: CaptureDeps, gateway: AiGateway | undefined, minutes = 15) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const due = (await pool.query<{ tenant_id: string; user_id: string; provider: CaptureProvider }>("SELECT * FROM due_capture_connections($1)",
        [new Date(Date.now() - minutes * 60_000)])).rows;
      for (const d of due) await runCaptureSync(pool, deps, gateway, { tenantId: d.tenant_id, userId: d.user_id, provider: d.provider }).catch(() => null);
    } finally { running = false; }
  };
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
