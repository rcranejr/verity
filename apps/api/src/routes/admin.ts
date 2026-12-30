import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { ROLE_KEYS } from "@verity/core";
import { audit } from "@verity/db";
import type { InContext } from "../app.js";

const roles = ROLE_KEYS;
const newUser = z.object({
  email: z.string().email(), name: z.string().min(1).max(200), role: z.enum(roles),
  managerId: z.string().uuid().nullable().optional(), ssoSubject: z.string().max(200).optional(),
});
const change = z.object({
  role: z.enum(roles).optional(), managerId: z.string().uuid().nullable().optional(),
  active: z.boolean().optional(), vibeAccess: z.boolean().optional(), ssoSubject: z.string().max(200).optional(), name: z.string().min(1).max(200).optional(),
}).refine((v) => Object.keys(v).length > 0, "Nothing to change");

/**
 * User management for customer admins, and the target for SSO directory sync (SCIM) events:
 * a new hire becomes a POST, a role or manager change a PATCH, a leaver a PATCH with active=false.
 * The database only lets admins write users, so these checks hold even if the app had a bug.
 */
export const adminRoutes: FastifyPluginAsync<{ inContext: InContext }> = async (app, { inContext }) => {
  app.get("/admin/users", (req) =>
    inContext(req, async (db) =>
      (await db.query("SELECT id, email, name, role, manager_id, active, vibe_access, sso_subject FROM users WHERE NOT is_system ORDER BY name")).rows,
    ),
  );

  app.post("/admin/users", (req, reply) =>
    inContext(req, async (db) => {
      const b = newUser.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid user", details: b.error.issues });
      try {
        const row = (await db.query<{ id: string }>(
          "INSERT INTO users (tenant_id, email, name, role, manager_id, sso_subject) VALUES ($1, lower($2), $3, $4, $5, $6) RETURNING id",
          [req.ctx.tenantId, b.data.email, b.data.name, b.data.role, b.data.managerId ?? null, b.data.ssoSubject ?? null],
        )).rows[0]!;
        await audit(db, req.ctx, { actorType: "user", action: "user.create", entityType: "user", entityId: row.id, details: { email: b.data.email.toLowerCase(), role: b.data.role } });
        return reply.code(201).send({ id: row.id });
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === "42501") return reply.code(403).send({ error: "Only admins can add users" });
        if (code === "23505") return reply.code(409).send({ error: "A user with this email already exists" });
        throw err;
      }
    }),
  );

  app.patch<{ Params: { id: string } }>("/admin/users/:id", (req, reply) =>
    inContext(req, async (db) => {
      const b = change.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid change", details: b.error.issues });
      if (b.data.managerId === req.params.id) return reply.code(400).send({ error: "A user can't be their own manager" });
      const sets: string[] = [];
      const vals: unknown[] = [];
      const add = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
      if (b.data.role !== undefined) add("role", b.data.role);
      if (b.data.managerId !== undefined) add("manager_id", b.data.managerId);
      if (b.data.active !== undefined) add("active", b.data.active);
      if (b.data.vibeAccess !== undefined) add("vibe_access", b.data.vibeAccess);
      if (b.data.ssoSubject !== undefined) add("sso_subject", b.data.ssoSubject);
      if (b.data.name !== undefined) add("name", b.data.name);
      vals.push(req.params.id);
      const res = await db.query(`UPDATE users SET ${sets.join(", ")} WHERE id = $${vals.length} AND NOT is_system`, vals);
      if (res.rowCount === 0) return reply.code(403).send({ error: "Only admins can change users, or the user doesn't exist" });
      await audit(db, req.ctx, { actorType: "user", action: "user.update", entityType: "user", entityId: req.params.id, details: b.data });
      return { ok: true };
    }),
  );
};
