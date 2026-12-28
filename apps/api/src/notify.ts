import type pg from "pg";
import { withContext } from "@verity/db";

/**
 * Sends buyer moments and the morning digest to the channels each person turned on: Slack, Microsoft Teams (both
 * by incoming webhook) and email (through Resend, when RESEND_API_KEY and EMAIL_FROM are set). The app's bell
 * shows every moment whether or not a channel is on.
 */

export interface Message { title: string; lines: string[]; link: string | null }
export interface Channels { email: string | null; slackWebhook: string | null; teamsWebhook: string | null }
export interface NotifyDeps {
  publicUrl: string;                       // where links point, e.g. https://verity.onrender.com
  fetch?: typeof fetch;
  email?: { apiKey: string; from: string };
  log?: (msg: string) => void;
}

const SLACK = /^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\/[A-Za-z0-9/_-]+$/;
// Teams incoming webhooks: the classic connector, or a Power Automate workflow.
const TEAMS_HOSTS = [/\.webhook\.office\.com$/, /\.logic\.azure\.com$/, /\.environment\.api\.powerplatform\.com$/];

/** Only Slack's and Microsoft's own webhook addresses are accepted, so the server never calls anywhere else. */
export function webhookProblem(kind: "slack" | "teams", url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return "That isn't a web address."; }
  if (u.protocol !== "https:") return "The address must start with https://.";
  if (kind === "slack") return SLACK.test(url) ? null : "Use a Slack incoming webhook address (https://hooks.slack.com/...).";
  return TEAMS_HOSTS.some((h) => h.test(u.hostname)) ? null : "Use a Teams incoming webhook or Power Automate workflow address.";
}

/** Shows enough of a webhook address to recognise it, never enough to use it. */
export const maskWebhook = (url: string | null) => (url ? `${new URL(url).hostname}/…${url.slice(-4)}` : null);

const abs = (deps: NotifyDeps, link: string | null) => (link ? `${deps.publicUrl.replace(/\/$/, "")}${link}` : null);
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

/** Sends one message to every channel given. Returns the channels that failed, with why. */
export async function send(deps: NotifyDeps, to: Channels, m: Message): Promise<string[]> {
  const f = deps.fetch ?? fetch;
  const url = abs(deps, m.link);
  const failed: string[] = [];
  const post = async (name: string, target: string, body: unknown, headers: Record<string, string> = {}) => {
    try {
      const r = await f(target, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
      if (!r.ok) failed.push(`${name}: ${r.status}`);
    } catch (e) { failed.push(`${name}: ${(e as Error).message}`); }
  };
  if (to.slackWebhook && !webhookProblem("slack", to.slackWebhook)) {
    const text = [`*${m.title}*`, ...m.lines, ...(url ? [`<${url}|Open in Selverity>`] : [])].join("\n");
    await post("slack", to.slackWebhook, { text });
  }
  if (to.teamsWebhook && !webhookProblem("teams", to.teamsWebhook)) {
    await post("teams", to.teamsWebhook, {
      type: "message",
      attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: {
        type: "AdaptiveCard", version: "1.4", $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
        body: [{ type: "TextBlock", text: m.title, weight: "Bolder", wrap: true }, ...m.lines.map((l) => ({ type: "TextBlock", text: l, wrap: true, spacing: "Small" }))],
        actions: url ? [{ type: "Action.OpenUrl", title: "Open in Selverity", url }] : [],
      } }],
    });
  }
  if (to.email && deps.email) {
    const html = `<p><strong>${esc(m.title)}</strong></p>${m.lines.map((l) => `<p>${esc(l)}</p>`).join("")}${url ? `<p><a href="${url}">Open in Selverity</a></p>` : ""}`;
    await post("email", "https://api.resend.com/emails", { from: deps.email.from, to: [to.email], subject: m.title, html, text: [m.title, ...m.lines, url ?? ""].join("\n\n") },
      { authorization: `Bearer ${deps.email.apiKey}` });
  }
  return failed;
}

/** Why Resend refused an email, as something the person who set email up can act on. Never repeats its own text, which can name the account's address. */
export async function refusal(r: Response, fromAddress: string): Promise<string> {
  const domain = fromAddress.split("@").pop() ?? fromAddress;
  const said = String(((await r.json().catch(() => null)) as { message?: unknown } | null)?.message ?? "");
  if (/only send testing emails/i.test(said))
    return /(^|\.)resend\.dev$/i.test(domain)
      ? "Selverity still sends from Resend's test address, which only reaches the Resend account's own inbox. An admin needs to verify your domain in Resend and set EMAIL_FROM to an address there"
      : `an admin needs to verify ${domain} in Resend before Selverity can email buyers`;
  if (/domain is not verified/i.test(said)) return `${domain}, which Selverity sends from, isn't verified in Resend. An admin needs to verify it, or set EMAIL_FROM to an address on a verified domain`;
  if (r.status === 401 || /api key/i.test(said)) return "Resend didn't accept the API key. An admin needs to check RESEND_API_KEY";
  if (r.status === 429) return "the email service is at its sending limit. Try again later";
  return `the email service answered ${r.status}`;
}

/** A line of an email, with its own links when it can be answered from there. */
export type BuyerLine = string | { text: string; links: { label: string; url: string }[] };
const lineOf = (l: BuyerLine) => (typeof l === "string" ? { text: l, links: [] } : l);

/** An email to a buyer, on a rep's behalf: replies go to the rep. Returns why it failed, or null. */
export async function emailBuyer(deps: NotifyDeps, m: { to: string; fromName: string; replyTo?: string | null; subject: string; lines: BuyerLine[]; button?: { label: string; url: string } }): Promise<string | null> {
  if (!deps.email) return "Email isn't set up on this server";
  const address = /<([^>]+)>/.exec(deps.email.from)?.[1] ?? deps.email.from;
  const name = m.fromName.replace(/["\\<>\r\n]/g, "").slice(0, 80);
  const html = m.lines.map(lineOf).map((l) => `<p>${esc(l.text)}${l.links.length ? `<br>${l.links.map((a) => `<a href="${esc(a.url)}">${esc(a.label)}</a>`).join(" &nbsp; ")}` : ""}</p>`).join("") + (m.button ? `<p><a href="${m.button.url}">${esc(m.button.label)}</a></p>` : "");
  try {
    const r = await (deps.fetch ?? fetch)("https://api.resend.com/emails", {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${deps.email.apiKey}` }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ from: `"${name}" <${address}>`, to: [m.to], ...(m.replyTo ? { reply_to: m.replyTo } : {}), subject: m.subject.replace(/[\r\n]+/g, " "), html,
        text: [...m.lines.map(lineOf).map((l) => [l.text, ...l.links.map((a) => `${a.label}: ${a.url}`)].join("\n")), ...(m.button ? [`${m.button.label}: ${m.button.url}`] : [])].join("\n\n") }),
    });
    return r.ok ? null : await refusal(r, address);
  } catch (e) { return (e as Error).message; }
}

// ------------------------------------------------------------------------------------------------ background sender

/** How long a moment stays worth sending. Older ones show in the bell only. */
const FRESH_MS = 2 * 60 * 60_000;

export interface DigestBuilder { (db: import("@verity/db").Db, userId: string, at: Date, timeZone: string): Promise<Message | null> }

/** Sends fresh moments, then any digests that are due. Safe to run often: each moment and digest goes once. */
export async function notifyTick(pool: pg.Pool, deps: NotifyDeps, digest: DigestBuilder, now = new Date()) {
  const since = new Date(now.getTime() - FRESH_MS);
  const due = (await pool.query<{ id: string; title: string; detail: string | null; link: string; email: string; email_on: boolean; slack_webhook: string | null; teams_webhook: string | null }>(
    "SELECT * FROM due_moments($1)", [since])).rows;
  for (const m of due) {
    const failed = await send(deps, { email: m.email_on ? m.email : null, slackWebhook: m.slack_webhook, teamsWebhook: m.teams_webhook },
      { title: m.title, lines: m.detail ? [m.detail] : [], link: m.link });
    if (failed.length) deps.log?.(`Moment ${m.id}: ${failed.join(", ")}`);
  }
  await pool.query("SELECT mark_moments_delivered($1::uuid[], $2)", [due.map((m) => m.id), since]);

  const digests = (await pool.query<{ tenant_id: string; user_id: string; local_day: string; time_zone: string }>("SELECT * FROM due_digests($1)", [now])).rows;
  let sent = 0;
  for (const d of digests) {
    await withContext(pool, { tenantId: d.tenant_id, userId: d.user_id }, async (db) => {
      const prefs = (await db.query<{ email: boolean; slack_webhook: string | null; teams_webhook: string | null; address: string }>(
        "SELECT n.email, n.slack_webhook, n.teams_webhook, u.email AS address FROM notification_prefs n JOIN users u ON u.id = n.user_id WHERE n.user_id = app_user_id()")).rows[0];
      // Marked first, so a failure never sends the same digest twice.
      await db.query("UPDATE notification_prefs SET last_digest_on = $1 WHERE user_id = app_user_id()", [d.local_day]);
      const msg = prefs ? await digest(db, d.user_id, now, d.time_zone) : null;
      if (!msg || !prefs) return;
      const failed = await send(deps, { email: prefs.email ? prefs.address : null, slackWebhook: prefs.slack_webhook, teamsWebhook: prefs.teams_webhook }, msg);
      if (failed.length) deps.log?.(`Digest for ${d.user_id}: ${failed.join(", ")}`);
      sent++;
    }).catch((e) => deps.log?.(`Digest for ${d.user_id} failed: ${(e as Error).message}`));
  }
  return { moments: due.length, digests: sent };
}

/** Runs the sender every `seconds`. Returns a stop function. */
export function startNotifier(pool: pg.Pool, deps: NotifyDeps, digest: DigestBuilder, seconds = 30): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await notifyTick(pool, deps, digest); } catch (e) { deps.log?.(`Notifier error: ${(e as Error).message}`); } finally { running = false; }
  };
  const timer = setInterval(tick, seconds * 1000);
  return () => clearInterval(timer);
}
