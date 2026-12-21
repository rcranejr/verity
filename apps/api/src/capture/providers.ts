import type { TokenSet } from "@verity/crm";

/**
 * Capture providers: Google (Calendar + Gmail), Microsoft 365 (Outlook calendar + mail) and Zoom (cloud recording
 * transcripts). Each person connects their own account with OAuth. Read-only scopes; Selverity never sends or changes anything.
 */
export type CaptureProvider = "google" | "microsoft" | "zoom";
export const CAPTURE_PROVIDERS: CaptureProvider[] = ["google", "microsoft", "zoom"];
export const CAPTURE_NAMES: Record<CaptureProvider, string> = { google: "Google Calendar and Gmail", microsoft: "Outlook calendar and mail", zoom: "Zoom recordings" };

export interface ClientConfig { clientId: string; clientSecret: string }
export interface CaptureDeps {
  tokenKey: string;
  publicUrl: string;
  providers: Partial<Record<CaptureProvider, ClientConfig>>;
  fetch?: typeof fetch;
}

export interface CalEvent { id: string; title: string; start: string; end: string | null; attendees: string[]; cancelled: boolean }
export interface MailMessage { id: string; subject: string; from: string; to: string[]; at: string; text: string }
export interface Recording { id: string; title: string; start: string; transcriptUrl: string | null }

export class CaptureHttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const SCOPES: Record<CaptureProvider, string[]> = {
  google: ["openid", "email", "https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/gmail.readonly"],
  microsoft: ["offline_access", "openid", "email", "User.Read", "Calendars.Read", "Mail.Read"],
  zoom: ["cloud_recording:read:list_user_recordings", "cloud_recording:read:recording", "user:read:user"],
};
const AUTH: Record<CaptureProvider, string> = {
  google: "https://accounts.google.com/o/oauth2/v2/auth",
  microsoft: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
  zoom: "https://zoom.us/oauth/authorize",
};
const TOKEN: Record<CaptureProvider, string> = {
  google: "https://oauth2.googleapis.com/token",
  microsoft: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
  zoom: "https://zoom.us/oauth/token",
};

export const captureRedirect = (deps: CaptureDeps, p: CaptureProvider) => `${deps.publicUrl}/api/capture/${p}/callback`;

export function authorizeUrl(deps: CaptureDeps, p: CaptureProvider, state: string): string {
  const cfg = deps.providers[p]!;
  const q = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: captureRedirect(deps, p), response_type: "code", state });
  if (p !== "zoom") q.set("scope", SCOPES[p].join(" "));
  if (p === "google") { q.set("access_type", "offline"); q.set("prompt", "consent"); q.set("include_granted_scopes", "true"); }
  if (p === "microsoft") q.set("response_mode", "query");
  return `${AUTH[p]}?${q}`;
}

async function json(res: Response) {
  const body = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) {
    const e = body.error as { message?: string } | string | undefined;
    throw new CaptureHttpError(res.status, (body.error_description as string) ?? (typeof e === "string" ? e : e?.message) ?? (body.message as string) ?? `HTTP ${res.status}`);
  }
  return body;
}

async function tokenRequest(deps: CaptureDeps, p: CaptureProvider, fields: Record<string, string>): Promise<TokenSet & { scopes: string[] }> {
  const cfg = deps.providers[p]!;
  const f = deps.fetch ?? fetch;
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  const body = new URLSearchParams(fields);
  if (p === "zoom") headers.Authorization = `Basic ${Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64")}`;
  else { body.set("client_id", cfg.clientId); body.set("client_secret", cfg.clientSecret); }
  const t = await json(await f(TOKEN[p], { method: "POST", headers, body: body.toString() }));
  return {
    accessToken: t.access_token as string,
    refreshToken: (t.refresh_token as string | undefined) ?? fields.refresh_token ?? "",
    expiresAt: t.expires_in ? new Date(Date.now() + Number(t.expires_in) * 1000).toISOString() : null,
    scopes: String(t.scope ?? "").split(/[ ,]+/).filter(Boolean),
  };
}

export const exchangeCode = (deps: CaptureDeps, p: CaptureProvider, code: string) =>
  tokenRequest(deps, p, { grant_type: "authorization_code", code, redirect_uri: captureRedirect(deps, p) });
export const refreshTokens = (deps: CaptureDeps, p: CaptureProvider, refreshToken: string) =>
  tokenRequest(deps, p, { grant_type: "refresh_token", refresh_token: refreshToken });

/** A small client for one connection: it refreshes the access token when it's about to expire. */
export class CaptureClient {
  constructor(private deps: CaptureDeps, public provider: CaptureProvider, public tokens: TokenSet, private onRefresh: (t: TokenSet) => Promise<void>) {}

  private async token() {
    if (this.tokens.expiresAt && new Date(this.tokens.expiresAt).getTime() - Date.now() < 120_000 && this.tokens.refreshToken) {
      const t = await refreshTokens(this.deps, this.provider, this.tokens.refreshToken);
      this.tokens = { accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt };
      await this.onRefresh(this.tokens);
    }
    return this.tokens.accessToken;
  }

  async get(url: string, headers: Record<string, string> = {}) {
    const f = this.deps.fetch ?? fetch;
    return json(await f(url, { headers: { Authorization: `Bearer ${await this.token()}`, ...headers } }));
  }

  async text(url: string) {
    const f = this.deps.fetch ?? fetch;
    const res = await f(url, { headers: { Authorization: `Bearer ${await this.token()}` } });
    if (!res.ok) throw new CaptureHttpError(res.status, `HTTP ${res.status}`);
    return res.text();
  }

  /** The connected account's email address. */
  async accountEmail(): Promise<string | null> {
    if (this.provider === "google") return ((await this.get("https://openidconnect.googleapis.com/v1/userinfo")).email as string) ?? null;
    if (this.provider === "microsoft") { const me = await this.get("https://graph.microsoft.com/v1.0/me"); return ((me.mail ?? me.userPrincipalName) as string) ?? null; }
    return ((await this.get("https://api.zoom.us/v2/users/me")).email as string) ?? null;
  }

  async events(from: Date, to: Date): Promise<CalEvent[]> {
    if (this.provider === "google") {
      const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "250" });
      const r = await this.get(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`);
      return ((r.items ?? []) as { id: string; summary?: string; status?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string }; attendees?: { email?: string }[]; organizer?: { email?: string } }[])
        .filter((e) => e.start?.dateTime)   // all-day items aren't meetings
        .map((e) => ({ id: e.id, title: e.summary ?? "Meeting", start: e.start!.dateTime!, end: e.end?.dateTime ?? null, cancelled: e.status === "cancelled",
          attendees: [...(e.attendees ?? []).map((a) => a.email ?? ""), e.organizer?.email ?? ""].filter(Boolean) }));
    }
    if (this.provider === "microsoft") {
      const q = new URLSearchParams({ startDateTime: from.toISOString(), endDateTime: to.toISOString(), $top: "250", $select: "id,subject,start,end,attendees,organizer,isCancelled,isAllDay" });
      const r = await this.get(`https://graph.microsoft.com/v1.0/me/calendarView?${q}`, { Prefer: 'outlook.timezone="UTC"' });
      return ((r.value ?? []) as { id: string; subject?: string; isCancelled?: boolean; isAllDay?: boolean; start: { dateTime: string }; end?: { dateTime: string };
        attendees?: { emailAddress?: { address?: string } }[]; organizer?: { emailAddress?: { address?: string } } }[])
        .filter((e) => !e.isAllDay)
        .map((e) => ({ id: e.id, title: e.subject ?? "Meeting", start: utc(e.start.dateTime), end: e.end ? utc(e.end.dateTime) : null, cancelled: !!e.isCancelled,
          attendees: [...(e.attendees ?? []).map((a) => a.emailAddress?.address ?? ""), e.organizer?.emailAddress?.address ?? ""].filter(Boolean) }));
    }
    return [];
  }

  async messages(since: Date, limit = 60): Promise<MailMessage[]> {
    if (this.provider === "google") {
      const days = Math.max(1, Math.ceil((Date.now() - since.getTime()) / 86_400_000));
      const list = await this.get(`https://gmail.googleapis.com/gmail/v1/users/me/messages?${new URLSearchParams({ q: `newer_than:${days}d -in:chats -category:promotions -category:social`, maxResults: String(limit) })}`);
      const out: MailMessage[] = [];
      for (const { id } of (list.messages ?? []) as { id: string }[]) {
        const m = await this.get(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`);
        const payload = m.payload as GmailPart;
        const h = (n: string) => payload.headers?.find((x) => x.name.toLowerCase() === n)?.value ?? "";
        out.push({ id, subject: h("subject"), from: addresses(h("from"))[0] ?? "", to: [...addresses(h("to")), ...addresses(h("cc"))],
          at: new Date(Number(m.internalDate)).toISOString(), text: gmailText(payload) });
      }
      return out;
    }
    if (this.provider === "microsoft") {
      const q = new URLSearchParams({ $filter: `receivedDateTime ge ${since.toISOString()}`, $top: String(limit), $orderby: "receivedDateTime desc",
        $select: "id,subject,from,toRecipients,ccRecipients,receivedDateTime,body" });
      const r = await this.get(`https://graph.microsoft.com/v1.0/me/messages?${q}`, { Prefer: 'outlook.body-content-type="text"' });
      type Addr = { emailAddress?: { address?: string } };
      return ((r.value ?? []) as { id: string; subject?: string; from?: Addr; toRecipients?: Addr[]; ccRecipients?: Addr[]; receivedDateTime: string; body?: { content?: string } }[])
        .map((m) => ({ id: m.id, subject: m.subject ?? "", from: m.from?.emailAddress?.address ?? "", at: m.receivedDateTime, text: m.body?.content ?? "",
          to: [...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])].map((a) => a.emailAddress?.address ?? "").filter(Boolean) }));
    }
    return [];
  }

  async recordings(from: Date, to: Date): Promise<Recording[]> {
    if (this.provider !== "zoom") return [];
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const r = await this.get(`https://api.zoom.us/v2/users/me/recordings?${new URLSearchParams({ from: day(from), to: day(to), page_size: "100" })}`);
    return ((r.meetings ?? []) as { uuid: string; topic?: string; start_time: string; recording_files?: { file_type?: string; download_url?: string }[] }[])
      .map((m) => ({ id: m.uuid, title: m.topic ?? "Zoom call", start: m.start_time,
        transcriptUrl: m.recording_files?.find((x) => x.file_type === "TRANSCRIPT")?.download_url ?? null }));
  }
}

const utc = (s: string) => (/[zZ]|[+-]\d\d:\d\d$/.test(s) ? new Date(s) : new Date(`${s}Z`)).toISOString();

/** "Dana Ortiz <dana@x.com>, ops@x.com" -> ["dana@x.com", "ops@x.com"] */
export function addresses(header: string): string[] {
  return [...header.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)].map((m) => m[0].toLowerCase());
}

type GmailPart = { mimeType?: string; headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: GmailPart[] };
/** The plain-text body of a Gmail message; HTML-only mail is stripped to text. */
export function gmailText(p: GmailPart): string {
  const find = (x: GmailPart, type: string): string | null => {
    if (x.mimeType === type && x.body?.data) return Buffer.from(x.body.data, "base64url").toString("utf8");
    for (const c of x.parts ?? []) { const t = find(c, type); if (t) return t; }
    return null;
  };
  const plain = find(p, "text/plain");
  if (plain) return plain;
  const html = find(p, "text/html");
  return html ? html.replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&") : "";
}
