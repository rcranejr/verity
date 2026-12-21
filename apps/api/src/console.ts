import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { SignJWT, jwtVerify } from "jose";
import type pg from "pg";
import { z } from "zod";
import { FEATURE_KEYS, PLAN_KEYS, TENANT_STATUSES, effectiveFeatures } from "@verity/core";
import { createAccessGate } from "./app.js";

/**
 * Verity Console API: for Verity's own staff only, never for customers.
 * It reads across every customer, so it uses the admin database connection, and every request must carry a
 * staff token (its own audience and secret, separate from customer sign-in). Every change is written to the
 * permanent staff_audit log.
 */
export interface ConsoleConfig {
  pool: pg.Pool;       // admin connection: reads across customers
  secret: string;      // signs staff tokens
  accessCode: string;  // the staff sign-in code (until staff SSO is wired)
}

export type StaffRole = "owner" | "support" | "viewer";
interface Staff { id: string; email: string; name: string; role: StaffRole }

declare module "fastify" {
  interface FastifyRequest { staff: Staff }
}

const AUDIENCE = "verity-console";
const CAN_CHANGE: StaffRole[] = ["owner", "support"];

/** Creates the first owner from CONSOLE_OWNER_EMAIL, or reactivates them. */
export async function ensureConsoleOwner(pool: pg.Pool, email: string) {
  const e = email.trim().toLowerCase();
  await pool.query(
    `INSERT INTO staff (email, name, role) VALUES ($1, $2, 'owner')
     ON CONFLICT (email) DO UPDATE SET role = 'owner', active = true`,
    [e, e.split("@")[0]],
  );
}

export const consoleRoutes: FastifyPluginAsync<ConsoleConfig> = async (app, cfg) => {
  const key = new TextEncoder().encode(cfg.secret);
  const gate = createAccessGate(cfg.accessCode);
  const log = (staffId: string, action: string, tenantId: string | null, details: object = {}) =>
    cfg.pool.query("INSERT INTO staff_audit (staff_id, tenant_id, action, details) VALUES ($1, $2, $3, $4)", [staffId, tenantId, action, JSON.stringify(details)]);

  app.post<{ Body: { email?: string; code?: string } }>("/console/sign-in", async (req, reply) => {
    const lockedOut = gate.blocked(req.ip);
    if (!gate.check(req.ip, req.body?.code)) return reply.code(lockedOut ? 429 : 403).send({ error: lockedOut ? "Too many wrong codes. Try again in 15 minutes." : "Wrong access code" });
    const email = req.body?.email?.trim().toLowerCase();
    const staff = email ? (await cfg.pool.query<Staff>("SELECT id, email, name, role FROM staff WHERE email = $1 AND active", [email])).rows[0] : undefined;
    if (!staff) return reply.code(401).send({ error: "No active Verity staff account with that email" });
    await log(staff.id, "signed_in", null);
    const token = await new SignJWT({ role: staff.role }).setProtectedHeader({ alg: "HS256" }).setSubject(staff.id)
      .setAudience(AUDIENCE).setIssuer("verity-console").setIssuedAt().setExpirationTime("8h").sign(key);
    return { token };
  });

  app.register(async (secured) => {
    secured.addHook("onRequest", async (req: FastifyRequest, reply) => {
      const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      try {
        if (!token) throw new Error();
        const { payload } = await jwtVerify(token, key, { audience: AUDIENCE, issuer: "verity-console" });
        const staff = (await cfg.pool.query<Staff>("SELECT id, email, name, role FROM staff WHERE id = $1 AND active", [payload.sub])).rows[0];
        if (!staff) throw new Error();
        req.staff = staff;
      } catch {
        return reply.code(401).send({ error: "Sign in to the Verity Console" });
      }
    });
    const mayChange = (req: FastifyRequest) => CAN_CHANGE.includes(req.staff.role);

    secured.get("/console/me", async (req) => req.staff);

    secured.get("/console/tenants", async () => {
      const { rows } = await cfg.pool.query(`
        SELECT t.id, t.name, t.sso_org_id AS "orgId", t.plan, t.status, t.data_region AS region, t.created_at AS "createdAt",
          (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id AND u.active) AS users,
          (SELECT count(*)::int FROM deals d WHERE d.tenant_id = t.id) AS deals,
          (SELECT max(a.created_at) FROM audit_log a WHERE a.tenant_id = t.id) AS "lastActivity"
        FROM tenants t ORDER BY t.created_at`);
      return rows;
    });

    secured.get<{ Params: { id: string } }>("/console/tenants/:id", async (req, reply) => {
      if (!z.string().uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: "No such customer" });
      const t = (await cfg.pool.query(`SELECT id, name, sso_org_id AS "orgId", plan, status, data_region AS region, created_at AS "createdAt" FROM tenants WHERE id = $1`, [req.params.id])).rows[0];
      if (!t) return reply.code(404).send({ error: "No such customer" });
      const overrides = Object.fromEntries((await cfg.pool.query<{ feature: string; enabled: boolean }>("SELECT feature, enabled FROM tenant_feature_overrides WHERE tenant_id = $1", [t.id])).rows.map((r) => [r.feature, r.enabled]));
      const roles = (await cfg.pool.query<{ role: string; n: number }>("SELECT role::text, count(*)::int AS n FROM users WHERE tenant_id = $1 AND active GROUP BY role ORDER BY role", [t.id])).rows;
      const activity = (await cfg.pool.query(`
        SELECT s.created_at AS at, s.action, s.details, st.name AS staff FROM staff_audit s LEFT JOIN staff st ON st.id = s.staff_id
        WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 20`, [t.id])).rows;
      return { ...t, overrides, features: effectiveFeatures(t.plan, overrides), roles, activity };
    });

    const patch = z.object({ plan: z.enum(PLAN_KEYS).optional(), status: z.enum(TENANT_STATUSES).optional() });
    secured.patch<{ Params: { id: string } }>("/console/tenants/:id", async (req, reply) => {
      if (!mayChange(req)) return reply.code(403).send({ error: "Your Console role can view but not change customers" });
      const body = patch.safeParse(req.body);
      if (!body.success || (!body.data.plan && !body.data.status)) return reply.code(400).send({ error: "Send a plan or a status" });
      const before = (await cfg.pool.query("SELECT plan, status FROM tenants WHERE id = $1", [req.params.id])).rows[0];
      if (!before) return reply.code(404).send({ error: "No such customer" });
      await cfg.pool.query("UPDATE tenants SET plan = coalesce($2, plan), status = coalesce($3, status) WHERE id = $1", [req.params.id, body.data.plan ?? null, body.data.status ?? null]);
      await log(req.staff.id, "customer_updated", req.params.id, { before, after: body.data });
      return { ok: true };
    });

    const feature = z.object({ enabled: z.boolean().nullable() });
    secured.put<{ Params: { id: string; feature: string } }>("/console/tenants/:id/features/:feature", async (req, reply) => {
      if (!mayChange(req)) return reply.code(403).send({ error: "Your Console role can view but not change customers" });
      if (!(FEATURE_KEYS as string[]).includes(req.params.feature)) return reply.code(400).send({ error: "Unknown feature" });
      const body = feature.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: "enabled must be true, false or null" });
      if (!(await cfg.pool.query("SELECT 1 FROM tenants WHERE id = $1", [req.params.id])).rowCount) return reply.code(404).send({ error: "No such customer" });
      if (body.data.enabled === null) await cfg.pool.query("DELETE FROM tenant_feature_overrides WHERE tenant_id = $1 AND feature = $2", [req.params.id, req.params.feature]);
      else await cfg.pool.query(
        `INSERT INTO tenant_feature_overrides (tenant_id, feature, enabled) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, feature) DO UPDATE SET enabled = excluded.enabled, updated_at = now()`, [req.params.id, req.params.feature, body.data.enabled]);
      await log(req.staff.id, "feature_switched", req.params.id, { feature: req.params.feature, enabled: body.data.enabled });
      return { ok: true };
    });

    secured.get("/console/activity", async () => (await cfg.pool.query(`
      SELECT s.created_at AS at, s.action, s.details, st.name AS staff, t.name AS customer
      FROM staff_audit s LEFT JOIN staff st ON st.id = s.staff_id LEFT JOIN tenants t ON t.id = s.tenant_id
      ORDER BY s.created_at DESC LIMIT 100`)).rows);
  });
};
