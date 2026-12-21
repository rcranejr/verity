import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { SignJWT } from "jose";
import { createPool } from "@verity/db";
import { buildApp } from "../src/app.js";
import { createAuthenticator } from "../src/auth.js";
import { ADMIN_URL, APP_URL } from "../../../packages/db/test/env.js";
import { seed, type Seed } from "../../../packages/db/test/seed.js";

const SECRET = "test-secret-at-least-32-characters-long";
let s: Seed;
let pool: pg.Pool;
let app: ReturnType<typeof buildApp>;

/** A pool whose COMMIT is slow, so a reply sent before the commit would reach the client first. */
function slowCommitPool(): pg.Pool {
  const p = createPool(APP_URL);
  const connect = p.connect.bind(p);
  (p as unknown as { connect: (cb?: unknown) => unknown }).connect = (cb?: unknown) => {
    if (cb) return (connect as (cb: unknown) => void)(cb); // pool.query's own use
    return slow();
  };
  const slow = async () => {
    const c = await connect();
    const query = c.query.bind(c) as (...a: unknown[]) => Promise<unknown>;
    (c as unknown as { query: unknown }).query = async (...a: unknown[]) => {
      if (a[0] === "COMMIT") await new Promise((r) => setTimeout(r, 100));
      return query(...a);
    };
    return c;
  };
  return p;
}

beforeAll(async () => {
  s = await seed();
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query("UPDATE tenants SET sso_org_id = 'org_' || id::text WHERE id = $1", [s.tenantA]);
  await admin.query("UPDATE users SET sso_subject = 'sso-' || id::text WHERE tenant_id = $1", [s.tenantA]);
  await admin.end();
  pool = slowCommitPool();
  app = buildApp({ pool, authenticate: createAuthenticator({ audience: "verity-api", devSecret: SECRET }, pool) });
});
afterAll(async () => { await app.close(); await pool.end(); });

describe("replies wait for the commit", () => {
  it("a client acting on a reply at once sees what it wrote", async () => {
    const t = await new SignJWT({ org_id: `org_${s.tenantA}` }).setProtectedHeader({ alg: "HS256" }).setSubject(`sso-${s.users.rep1}`)
      .setAudience("verity-api").setExpirationTime("5m").sign(new TextEncoder().encode(SECRET));
    const h = { authorization: `Bearer ${t}` };
    const first = app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/proposal`, headers: h });
    const r1 = await first;
    expect(r1.statusCode).toBe(201);
    const r2 = await app.inject({ method: "POST", url: `/deals/${s.deals.rep1}/proposal`, headers: h });
    expect(r2.json().id).toBe(r1.json().id);
  });
});
