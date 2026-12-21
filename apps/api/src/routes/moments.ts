import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { maskWebhook, send, webhookProblem, type Message, type NotifyDeps } from "../notify.js";
import { todayFor } from "./today.js";
import { teamMomentumFor } from "./teamMomentum.js";

const k = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M` : `$${Math.round(n / 1000)}K`);

/**
 * The morning digest for one person: today's top moves (with the exact question to ask) and what buyers did since
 * yesterday. Nothing to say means no digest.
 */
export async function buildDigest(db: Db, userId: string, at: Date, timeZone: string): Promise<Message | null> {
  const t = await todayFor(db, userId, at, timeZone);
  const since = new Date(at.getTime() - 24 * 3_600_000);
  const moments = (await db.query<{ title: string }>(
    "SELECT title FROM moments WHERE user_id = app_user_id() AND created_at >= $1 AND created_at <= $2 ORDER BY created_at DESC LIMIT 5", [since, at])).rows;
  const team = await teamMomentumFor(db, userId, at, timeZone);
  const teamNews = team.feed.filter((f) => !f.mine && new Date(f.at) >= since).slice(0, 3).map((f) => f.text);
  if (!t.actions.length && !moments.length && !teamNews.length) return null;
  const worth = t.actions.reduce((a, x) => a + x.worth, 0);
  const lines: string[] = [];
  t.actions.forEach((a, i) => lines.push(`${i + 1}. ${a.title} (${a.context})${a.ask ? ` Ask: "${a.ask}"` : ""}`));
  if (moments.length) lines.push(`Since yesterday: ${moments.map((m) => m.title).join("; ")}.`);
  if (teamNews.length) lines.push(`Team since yesterday: ${teamNews.join("; ")}.`);
  if (t.momentum.streak?.days) lines.push(`Proof streak: ${t.momentum.streak.days} day${t.momentum.streak.days === 1 ? "" : "s"}.`);
  const first = t.name.split(" ")[0];
  const title = t.actions.length
    ? `Morning, ${first}. ${t.actions.length} move${t.actions.length === 1 ? "" : "s"}${worth ? ` put ${k(worth)} of evidence behind your number` : " for today"}.`
    : moments.length ? `Morning, ${first}. Here's what buyers did since yesterday.` : `Morning, ${first}. Here's what your team moved since yesterday.`;
  return { title, lines, link: "/today" };
}

const prefsBody = z.object({
  live: z.boolean(), digest: z.boolean(), digestHour: z.number().int().min(0).max(23), timeZone: z.string().max(64),
  email: z.boolean(),
  /** A new address, "" to remove it, or left out to keep the saved one (the app only ever sees it masked). */
  slackWebhook: z.string().max(400).optional(), teamsWebhook: z.string().max(600).optional(),
});

const validZone = (tz: string) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };

/** The bell (buyer moments) and each person's notification settings. */
export const momentRoutes: FastifyPluginAsync<{ inContext: InContext; notify?: NotifyDeps; now: () => Date }> = async (app, { inContext, notify, now }) => {
  app.get("/moments", (req) =>
    inContext(req, async (db) => {
      const items = (await db.query(
        `SELECT m.id, m.kind, m.title, m.detail, m.link, m.created_at AS "at", m.read_at IS NOT NULL AS "read", d.name AS "dealName"
         FROM moments m LEFT JOIN deals d ON d.id = m.deal_id WHERE m.created_at <= $1 ORDER BY m.created_at DESC LIMIT 30`, [now()])).rows;
      const unread = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM moments WHERE read_at IS NULL AND created_at <= $1", [now()])).rows[0]!.n;
      return { items, unread };
    }),
  );

  app.post("/moments/read", (req) =>
    inContext(req, async (db) => {
      const ids = z.object({ ids: z.array(z.string().uuid()).max(100).optional() }).safeParse(req.body ?? {});
      if (ids.success && ids.data.ids?.length) await db.query("UPDATE moments SET read_at = now() WHERE read_at IS NULL AND id = ANY($1::uuid[])", [ids.data.ids]);
      else await db.query("UPDATE moments SET read_at = now() WHERE read_at IS NULL");
      return { ok: true };
    }),
  );

  const loadPrefs = async (db: Db) => {
    const p = (await db.query<{ live: boolean; digest: boolean; digest_hour: number; time_zone: string; email: boolean; slack_webhook: string | null; teams_webhook: string | null }>(
      "SELECT * FROM notification_prefs WHERE user_id = app_user_id()")).rows[0];
    return {
      live: p?.live ?? true, digest: p?.digest ?? true, digestHour: p?.digest_hour ?? 7, timeZone: p?.time_zone ?? "America/New_York",
      email: p?.email ?? false, slackWebhook: maskWebhook(p?.slack_webhook ?? null), teamsWebhook: maskWebhook(p?.teams_webhook ?? null),
      emailAvailable: !!notify?.email,
    };
  };

  app.get("/me/notifications", (req) => inContext(req, loadPrefs));

  app.put("/me/notifications", (req, reply) =>
    inContext(req, async (db) => {
      const b = prefsBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Those settings aren't valid" });
      const x = b.data;
      if (!validZone(x.timeZone)) return reply.code(400).send({ error: "Unknown time zone" });
      for (const [kind, url] of [["slack", x.slackWebhook], ["teams", x.teamsWebhook]] as const) {
        const problem = url ? webhookProblem(kind, url) : null;
        if (problem) return reply.code(400).send({ error: problem });
      }
      const keep = (v: string | undefined) => (v === undefined ? null : v === "" ? "" : v);
      await db.query(
        `INSERT INTO notification_prefs (user_id, tenant_id, live, digest, digest_hour, time_zone, email, slack_webhook, teams_webhook)
         VALUES (app_user_id(), app_tenant_id(), $1, $2, $3, $4, $5, nullif($6, ''), nullif($7, ''))
         ON CONFLICT (user_id) DO UPDATE SET live = $1, digest = $2, digest_hour = $3, time_zone = $4, email = $5,
           slack_webhook = CASE WHEN $6::text IS NULL THEN notification_prefs.slack_webhook ELSE nullif($6, '') END,
           teams_webhook = CASE WHEN $7::text IS NULL THEN notification_prefs.teams_webhook ELSE nullif($7, '') END, updated_at = now()`,
        [x.live, x.digest, x.digestHour, x.timeZone, x.email, keep(x.slackWebhook), keep(x.teamsWebhook)]);
      await audit(db, req.ctx, { actorType: "user", action: "notifications.update", entityType: "user", entityId: req.ctx.userId,
        details: { live: x.live, digest: x.digest, email: x.email, slack: x.slackWebhook !== undefined, teams: x.teamsWebhook !== undefined } });
      return loadPrefs(db);
    }),
  );

  /** Sends a test, or today's digest, to the channels that are on, so a person can see it work. */
  app.post<{ Querystring: { what?: string } }>("/me/notifications/test", (req, reply) =>
    inContext(req, async (db) => {
      if (!notify) return reply.code(503).send({ error: "Sending isn't set up on this server" });
      const p = (await db.query<{ email: boolean; slack_webhook: string | null; teams_webhook: string | null; address: string; time_zone: string }>(
        "SELECT n.email, n.slack_webhook, n.teams_webhook, n.time_zone, u.email AS address FROM notification_prefs n JOIN users u ON u.id = n.user_id WHERE n.user_id = app_user_id()")).rows[0];
      if (!p || (!p.email && !p.slack_webhook && !p.teams_webhook)) return reply.code(400).send({ error: "Turn on email, or add a Slack or Teams address, first" });
      const msg = req.query.what === "digest"
        ? await buildDigest(db, req.ctx.userId, now(), p.time_zone) ?? { title: "Nothing for your digest today", lines: [], link: "/today" }
        : { title: "Selverity is connected", lines: ["Buyer moments and your morning digest will arrive here."], link: "/today" };
      const failed = await send(notify, { email: p.email ? p.address : null, slackWebhook: p.slack_webhook, teamsWebhook: p.teams_webhook }, msg);
      return failed.length ? reply.code(502).send({ error: `Couldn't send: ${failed.join(", ")}` }) : { ok: true };
    }),
  );
};
