import { randomBytes } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { encryptTokens } from "@verity/crm";
import { audit, withContext, type Db } from "@verity/db";
import type { AiGateway } from "@verity/ai";
import type { InContext } from "../app.js";
import { authorizeUrl, CAPTURE_NAMES, CAPTURE_PROVIDERS, CaptureClient, exchangeCode, type CaptureDeps, type CaptureProvider } from "../capture/providers.js";
import { dealFor, matchContext, runCaptureSync } from "../capture/sync.js";
import { importCall } from "./calls.js";

const providerParam = z.enum(["google", "microsoft", "zoom"]);
const two = (n: number) => String(n).padStart(2, "0");
const stamp = (s: number) => `${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(Math.floor(s % 60))}.000`;

/** A transcript posted by a recorder: a VTT file, or lines with a speaker each. */
const hookBody = z.object({
  title: z.string().trim().min(1).max(300),
  occurredAt: z.string().datetime({ offset: true }),
  externalId: z.string().max(200).optional(),
  dealId: z.string().uuid().optional(),
  attendees: z.array(z.string().max(320)).max(100).optional(),
  vtt: z.string().min(10).max(5_000_000).optional(),
  lines: z.array(z.object({ speaker: z.string().max(120), text: z.string().max(5000), at: z.number().min(0).optional() })).max(20_000).optional(),
}).refine((b) => b.vtt || b.lines?.length, { message: "Send vtt or lines" });

/** Lines with a speaker each become a VTT, so every transcript goes through the same reader. */
export function linesToVtt(lines: { speaker: string; text: string; at?: number }[]): string {
  return ["WEBVTT", ...lines.map((l, i) => { const at = l.at ?? i * 5; return `${i + 1}\n${stamp(at)} --> ${stamp(at + 4)}\n${l.speaker.replace(/:/g, " ")}: ${l.text}`; })].join("\n\n");
}

/** The signed-out side: the OAuth redirect, and the recorder webhook. */
export const capturePublicRoutes: FastifyPluginAsync<{ pool: pg.Pool; capture?: CaptureDeps; gateway?: AiGateway }> = async (app, { pool, capture, gateway }) => {
  app.get<{ Params: { provider: string }; Querystring: { code?: string; state?: string; error?: string; error_description?: string } }>(
    "/capture/:provider/callback", async (req, reply) => {
      const p = providerParam.safeParse(req.params.provider);
      if (!capture || !p.success || !capture.providers[p.data]) return reply.code(404).send({ error: "Not found" });
      const back = (q: Record<string, string>) => reply.redirect(`${capture.publicUrl}/settings/capture?${new URLSearchParams(q)}`);
      if (req.query.error) return back({ error: `${CAPTURE_NAMES[p.data]} didn't connect: ${req.query.error_description ?? req.query.error}` });
      if (!req.query.code || !req.query.state) return back({ error: "The connection link was incomplete. Start again." });
      const st = (await pool.query<{ tenant_id: string; user_id: string; provider: string }>("SELECT * FROM consume_oauth_state($1)", [req.query.state])).rows[0];
      if (!st || st.provider !== p.data) return back({ error: "This connection link expired or was already used. Start again." });
      try {
        const t = await exchangeCode(capture, p.data, req.query.code);
        const tokens = { accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt };
        const email = await new CaptureClient(capture, p.data, tokens, async () => {}).accountEmail().catch(() => null);
        await withContext(pool, { tenantId: st.tenant_id, userId: st.user_id }, async (db) => {
          await db.query(
            `INSERT INTO capture_connections (tenant_id, user_id, provider, encrypted_tokens, token_expires_at, account_email, scopes, status, last_error, connected_at)
             VALUES ($1, app_user_id(), $2, $3, $4, $5, $6, 'connected', NULL, now())
             ON CONFLICT (user_id, provider) DO UPDATE SET encrypted_tokens = EXCLUDED.encrypted_tokens, token_expires_at = EXCLUDED.token_expires_at,
               account_email = EXCLUDED.account_email, scopes = EXCLUDED.scopes, status = 'connected', last_error = NULL, connected_at = now()`,
            [st.tenant_id, p.data, encryptTokens(tokens, capture.tokenKey), tokens.expiresAt, email, t.scopes]);
          await audit(db, { tenantId: st.tenant_id, userId: st.user_id }, { actorType: "user", action: "capture.connect", entityType: "capture_connection", entityId: p.data, details: { scopes: t.scopes } });
        });
        void runCaptureSync(pool, capture, gateway, { tenantId: st.tenant_id, userId: st.user_id, provider: p.data });
        return back({ connected: p.data });
      } catch (err) {
        req.log.error(err);
        return back({ error: `${CAPTURE_NAMES[p.data]} connection failed: ${(err as Error).message}` });
      }
    });

  /**
   * The recorder webhook: a transcript from Fireflies, Gong, Otter or a Zapier step. The token in the address names the
   * customer. The call goes on the deal given, or the deal the attendees' email domains point to.
   */
  app.post<{ Params: { token: string } }>("/hooks/recorder/:token", async (req, reply) => {
    if (!/^[0-9a-f]{64}$/.test(req.params.token)) return reply.code(404).send({ error: "Unknown hook" });
    const b = hookBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "Invalid transcript", details: b.error.issues });
    const hook = (await pool.query<{ tenant_id: string; system_user_id: string }>("SELECT * FROM recorder_hook_for_token($1)", [req.params.token])).rows[0];
    if (!hook) return reply.code(404).send({ error: "Unknown hook" });
    const x = b.data;
    const ctx = { tenantId: hook.tenant_id, userId: hook.system_user_id };
    return withContext(pool, ctx, async (db) => {
      const ref = x.externalId ? `hook:${x.externalId}` : undefined;
      if (ref && (await db.query("SELECT 1 FROM calls WHERE external_ref = $1", [ref])).rowCount) return { ok: true, duplicate: true };
      let dealId = x.dealId && (await db.query("SELECT 1 FROM deals WHERE id = $1", [x.dealId])).rowCount ? x.dealId : null;
      if (!dealId && x.attendees?.length) dealId = dealFor(await matchContext(db), x.attendees, ctx.userId).dealId;
      if (!dealId) return reply.code(422).send({ error: "No deal matches this call. Send dealId, or attendees with the buyer's work email." });
      const r = await importCall(db, ctx, gateway, dealId, { source: "recorder", title: x.title, occurredAt: new Date(x.occurredAt).toISOString(),
        vtt: x.vtt ?? linesToVtt(x.lines!), externalRef: ref });
      if (!r) return reply.code(422).send({ error: "No speech found in this transcript" });
      return reply.code(201).send({ ok: true, dealId, callId: r.callId, lines: r.lines, evidenceStored: r.evidenceStored });
    });
  });
};

/** The signed-in side: each person's connections, and the admin's recorder hooks. */
export const captureRoutes: FastifyPluginAsync<{ inContext: InContext; pool: pg.Pool; capture?: CaptureDeps; gateway?: AiGateway }> = async (app, { inContext, pool, capture, gateway }) => {
  const isAdmin = async (db: Db) =>
    ["admin", "revops"].includes((await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role);

  app.get("/capture", (req) =>
    inContext(req, async (db) => {
      const rows = (await db.query<{ provider: CaptureProvider; account_email: string | null; status: string; last_error: string | null; last_synced_at: Date | null; connected_at: Date; stats: Record<string, number> }>(
        "SELECT provider, account_email, status, last_error, last_synced_at, connected_at, stats FROM capture_connections WHERE status <> 'disconnected'")).rows;
      const admin = await isAdmin(db);
      const hooks = admin ? (await db.query<{ id: string; label: string; created_at: Date; last_used_at: Date | null }>(
        "SELECT id, label, created_at, last_used_at FROM recorder_hooks WHERE revoked_at IS NULL ORDER BY created_at")).rows : null;
      return {
        providers: CAPTURE_PROVIDERS.map((p) => {
          const c = rows.find((r) => r.provider === p);
          return { provider: p, name: CAPTURE_NAMES[p], available: !!capture?.providers[p],
            connection: c ? { email: c.account_email, status: c.status, error: c.last_error, lastSyncedAt: c.last_synced_at, connectedAt: c.connected_at, stats: c.stats } : null };
        }),
        admin, hooks,
      };
    }));

  app.post<{ Params: { provider: string } }>("/capture/:provider/connect", (req, reply) =>
    inContext(req, async (db) => {
      const p = providerParam.safeParse(req.params.provider);
      if (!p.success) return reply.code(404).send({ error: "Unknown provider" });
      if (!capture?.providers[p.data]) return reply.code(409).send({ error: `${CAPTURE_NAMES[p.data]} isn't set up for this Selverity yet. An admin needs to add its app credentials.` });
      const state = randomBytes(24).toString("base64url");
      await db.query("INSERT INTO oauth_states (state, tenant_id, user_id, provider) VALUES ($1, app_tenant_id(), app_user_id(), $2)", [state, p.data]);
      return { url: authorizeUrl(capture, p.data, state) };
    }));

  app.post<{ Params: { provider: string } }>("/capture/:provider/sync", async (req, reply) => {
    const p = providerParam.safeParse(req.params.provider);
    if (!p.success || !capture) return reply.code(404).send({ error: "Unknown provider" });
    const stats = await runCaptureSync(pool, capture, gateway, { tenantId: req.ctx.tenantId, userId: req.ctx.userId, provider: p.data });
    if (!stats) return reply.code(409).send({ error: "Couldn't sync. Check the connection on this page." });
    return stats;
  });

  app.post<{ Params: { provider: string } }>("/capture/:provider/disconnect", (req, reply) =>
    inContext(req, async (db) => {
      const p = providerParam.safeParse(req.params.provider);
      if (!p.success) return reply.code(404).send({ error: "Unknown provider" });
      await db.query("UPDATE capture_connections SET status = 'disconnected', encrypted_tokens = NULL WHERE provider = $1", [p.data]);
      await audit(db, req.ctx, { actorType: "user", action: "capture.disconnect", entityType: "capture_connection", entityId: p.data });
      return { ok: true };
    }));

  app.post("/capture/hooks", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await isAdmin(db))) return reply.code(403).send({ error: "Only admins and RevOps manage recorder hooks" });
      const label = z.object({ label: z.string().trim().min(1).max(80) }).safeParse(req.body);
      if (!label.success) return reply.code(400).send({ error: "Give the hook a name, e.g. Fireflies" });
      const h = (await db.query<{ id: string; token: string }>("INSERT INTO recorder_hooks (tenant_id, label, created_by) VALUES (app_tenant_id(), $1, app_user_id()) RETURNING id, token",
        [label.data.label])).rows[0]!;
      await audit(db, req.ctx, { actorType: "user", action: "capture.hook_create", entityType: "recorder_hook", entityId: h.id });
      // The address is shown once; after that only its name is listed.
      return reply.code(201).send({ id: h.id, path: `/api/hooks/recorder/${h.token}` });
    }));

  app.post<{ Params: { id: string } }>("/capture/hooks/:id/revoke", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await isAdmin(db))) return reply.code(403).send({ error: "Only admins and RevOps manage recorder hooks" });
      if (!z.string().uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: "Not found" });
      await db.query("UPDATE recorder_hooks SET revoked_at = now() WHERE id = $1", [req.params.id]);
      await audit(db, req.ctx, { actorType: "user", action: "capture.hook_revoke", entityType: "recorder_hook", entityId: req.params.id });
      return { ok: true };
    }));
};
