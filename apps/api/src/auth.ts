import { SignJWT, createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import type pg from "pg";
import type { RequestContext } from "@verity/db";

export interface AuthConfig {
  issuer?: string;
  audience: string;
  jwksUrl?: string;      // production: the SSO provider's public keys
  devSecret?: string;    // local development and tests only
}

export class AuthError extends Error {}

/**
 * Verifies the bearer token from the SSO provider (WorkOS, Auth0, Okta...) and maps it to a Selverity user.
 * The token must carry `sub` (the user at the provider) and `org_id` (the customer's organization).
 */
export function createAuthenticator(cfg: AuthConfig, pool: pg.Pool) {
  if (!cfg.jwksUrl && !cfg.devSecret) throw new Error("Configure AUTH_JWKS_URL (production) or AUTH_DEV_SECRET (development)");
  if (cfg.devSecret && process.env.NODE_ENV === "production") throw new Error("AUTH_DEV_SECRET must not be used in production");
  const key = cfg.jwksUrl ? createRemoteJWKSet(new URL(cfg.jwksUrl)) : new TextEncoder().encode(cfg.devSecret);

  return async function authenticate(authorization: string | undefined): Promise<RequestContext> {
    const token = authorization?.match(/^Bearer (.+)$/)?.[1];
    if (!token) throw new AuthError("Missing sign-in token");
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, key as Parameters<typeof jwtVerify>[1], { issuer: cfg.issuer, audience: cfg.audience }));
    } catch {
      throw new AuthError("Invalid or expired sign-in token");
    }
    const org = typeof payload.org_id === "string" ? payload.org_id : undefined;
    if (!payload.sub || !org) throw new AuthError("Token is missing user or organization");
    const { rows } = await pool.query<{ tenant_id: string; user_id: string }>("SELECT * FROM resolve_identity($1, $2)", [org, payload.sub]);
    if (!rows[0]) throw new AuthError("No active Selverity user for this sign-in");
    return { tenantId: rows[0].tenant_id, userId: rows[0].user_id };
  };
}

/**
 * Development only: issues a short-lived token so you can sign in to a demo company by email.
 * Never available in production or without AUTH_DEV_SECRET. In production, sign-in goes through the SSO provider.
 */
export function createDevSignIn(cfg: AuthConfig) {
  if (!cfg.devSecret || process.env.NODE_ENV === "production") return undefined;
  const key = new TextEncoder().encode(cfg.devSecret);
  return (email: string, org: string) =>
    new SignJWT({ org_id: org }).setProtectedHeader({ alg: "HS256" }).setSubject(email.toLowerCase())
      .setAudience(cfg.audience).setIssuedAt().setExpirationTime("8h")
      .setIssuer(cfg.issuer ?? "verity-dev").sign(key);
}
