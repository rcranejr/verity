import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { CrmHttpError } from "./types.js";

export type Provider = "hubspot" | "salesforce";

/** What Selverity keeps for a connection. Encrypted before it touches the database. */
export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  expiresAt: string | null;   // ISO; Salesforce doesn't say, so null means "refresh when the CRM rejects it"
  instanceUrl?: string;       // Salesforce API host for this org
}

export interface ProviderConfig {
  clientId: string;
  clientSecret: string;
  loginUrl?: string;          // Salesforce: https://login.salesforce.com, or https://test.salesforce.com for sandboxes
}

export interface AccountInfo { id: string; name: string | null; scopes: string[] }

type Fetch = typeof fetch;

// ---- Token encryption (AES-256-GCM). The key lives outside the database: CRM_TOKEN_KEY now, a cloud key service later.

const keyFrom = (base64Key: string) => {
  const raw = Buffer.from(base64Key, "base64");
  // Accept any length of secret by hashing to 32 bytes, so a generated value of any size works.
  return raw.length === 32 ? raw : createHash("sha256").update(raw).digest();
};

export function encryptTokens(tokens: TokenSet, base64Key: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(base64Key), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(tokens), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(".");
}

export function decryptTokens(value: string, base64Key: string): TokenSet {
  const [version, iv, tag, body] = value.split(".");
  if (version !== "v1" || !iv || !tag || !body) throw new Error("Unrecognized token format");
  const decipher = createDecipheriv("aes-256-gcm", keyFrom(base64Key), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8")) as TokenSet;
}

// ---- PKCE (used for Salesforce)

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

// ---- HubSpot

/** Scopes HubSpot must grant. Calls and meetings are read through the contacts scope until HubSpot opens their own scopes. */
export const HUBSPOT_SCOPES = [
  "oauth", "crm.objects.deals.read", "crm.objects.deals.write", "crm.objects.companies.read",
  "crm.objects.contacts.read", "crm.objects.owners.read",
];
export const HUBSPOT_OPTIONAL_SCOPES = ["sales-email-read", "e-commerce"];
/** Asked for only when an admin chose to send new deals, customers or people to HubSpot (and by "Fill my test CRM" on staging). */
export const HUBSPOT_WRITE_SCOPES = ["crm.objects.companies.write", "crm.objects.contacts.write"];

const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();

async function postForm(f: Fetch, url: string, fields: Record<string, string>) {
  const res = await f(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form(fields) });
  const body = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) {
    const msg = (body.error_description ?? body.message ?? body.error ?? `HTTP ${res.status}`) as string;
    throw new CrmHttpError(res.status, msg);
  }
  return body;
}

export const hubspotOAuth = {
  authorizeUrl(cfg: ProviderConfig, redirectUri: string, state: string, extraScopes: string[] = []): string {
    const q = new URLSearchParams({
      client_id: cfg.clientId, redirect_uri: redirectUri, scope: [...HUBSPOT_SCOPES, ...extraScopes].join(" "),
      optional_scope: HUBSPOT_OPTIONAL_SCOPES.join(" "), state,
    });
    return `https://app.hubspot.com/oauth/authorize?${q}`;
  },
  async exchange(cfg: ProviderConfig, redirectUri: string, code: string, f: Fetch = fetch): Promise<{ tokens: TokenSet; account: AccountInfo }> {
    const b = await postForm(f, "https://api.hubapi.com/oauth/v3/token", {
      grant_type: "authorization_code", client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: redirectUri, code,
    });
    const tokens = hubspotTokens(b);
    const meta = await postForm(f, "https://api.hubapi.com/oauth/v3/token/introspect", {
      client_id: cfg.clientId, client_secret: cfg.clientSecret, token_type_hint: "access_token", token: tokens.accessToken,
    }).catch(() => ({} as Record<string, unknown>));
    const hubId = String(b.hub_id ?? meta.hub_id ?? meta.hubId ?? "");
    return {
      tokens,
      account: {
        id: hubId, name: (meta.hub_domain ?? meta.hubDomain ?? null) as string | null,
        scopes: (b.scopes ?? meta.scopes ?? []) as string[],
      },
    };
  },
  async refresh(cfg: ProviderConfig, tokens: TokenSet, f: Fetch = fetch): Promise<TokenSet> {
    const b = await postForm(f, "https://api.hubapi.com/oauth/v3/token", {
      grant_type: "refresh_token", client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: tokens.refreshToken,
    });
    return hubspotTokens(b, tokens.refreshToken);
  },
};

function hubspotTokens(b: Record<string, unknown>, previousRefresh?: string): TokenSet {
  const expiresIn = Number(b.expires_in ?? 1800);
  return {
    accessToken: String(b.access_token),
    refreshToken: String(b.refresh_token ?? previousRefresh ?? ""),
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
  };
}

// ---- Salesforce (External Client App, web server flow with PKCE)

export const SALESFORCE_SCOPES = ["api", "refresh_token"];

export const salesforceOAuth = {
  authorizeUrl(cfg: ProviderConfig, redirectUri: string, state: string, codeChallenge: string): string {
    const q = new URLSearchParams({
      response_type: "code", client_id: cfg.clientId, redirect_uri: redirectUri, scope: SALESFORCE_SCOPES.join(" "),
      state, code_challenge: codeChallenge, code_challenge_method: "S256", prompt: "login consent",
    });
    return `${cfg.loginUrl ?? "https://login.salesforce.com"}/services/oauth2/authorize?${q}`;
  },
  async exchange(cfg: ProviderConfig, redirectUri: string, code: string, verifier: string, f: Fetch = fetch): Promise<{ tokens: TokenSet; account: AccountInfo }> {
    const b = await postForm(f, `${cfg.loginUrl ?? "https://login.salesforce.com"}/services/oauth2/token`, {
      grant_type: "authorization_code", client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: redirectUri, code, code_verifier: verifier,
    });
    // The identity URL ends in /<orgId>/<userId>.
    const orgId = String(b.id ?? "").split("/").slice(-2, -1)[0] ?? "";
    return {
      tokens: { accessToken: String(b.access_token), refreshToken: String(b.refresh_token ?? ""), expiresAt: null, instanceUrl: String(b.instance_url) },
      account: { id: orgId, name: String(b.instance_url ?? "").replace(/^https:\/\//, "") || null, scopes: String(b.scope ?? "").split(" ").filter(Boolean) },
    };
  },
  async refresh(cfg: ProviderConfig, tokens: TokenSet, f: Fetch = fetch): Promise<TokenSet> {
    const b = await postForm(f, `${cfg.loginUrl ?? "https://login.salesforce.com"}/services/oauth2/token`, {
      grant_type: "refresh_token", client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: tokens.refreshToken,
    });
    // Salesforce may rotate the refresh token; keep the new one if it sends one.
    return { ...tokens, accessToken: String(b.access_token), refreshToken: String(b.refresh_token ?? tokens.refreshToken), instanceUrl: String(b.instance_url ?? tokens.instanceUrl) };
  },
};
