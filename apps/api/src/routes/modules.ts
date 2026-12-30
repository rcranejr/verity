import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { MODULES, isEnabled, moduleByKey, type ModuleSetting } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";

export async function loadModuleSettings(db: Db): Promise<Map<string, ModuleSetting>> {
  const rows = (await db.query<{ module_key: string; enabled: boolean; license_ref: string | null }>("SELECT module_key, enabled, license_ref FROM tenant_modules")).rows;
  return new Map(rows.map((r) => [r.module_key, { enabled: r.enabled, licenseRef: r.license_ref }]));
}

const change = z.object({ enabled: z.boolean(), licenseRef: z.string().max(200).nullable().optional() });

/** The module catalog for this customer, and the admin switch. Licensed modules need a license reference to turn on. */
export const moduleRoutes: FastifyPluginAsync<{ inContext: InContext }> = async (app, { inContext }) => {
  app.get("/modules", (req) =>
    inContext(req, async (db) => {
      const settings = await loadModuleSettings(db);
      return MODULES.map((m) => ({
        key: m.key, name: m.name, kind: m.kind, tier: m.tier, core: !!m.core, rightsHolder: m.rightsHolder ?? null, description: m.description,
        enabled: isEnabled(m, settings.get(m.key)), hasLicense: !!settings.get(m.key)?.licenseRef,
      }));
    }),
  );

  app.put<{ Params: { key: string } }>("/admin/modules/:key", (req, reply) =>
    inContext(req, async (db) => {
      const m = moduleByKey.get(req.params.key);
      if (!m) return reply.code(404).send({ error: "Unknown module" });
      const b = change.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid change" });
      if (m.core && !b.data.enabled) return reply.code(400).send({ error: `${m.name} is part of Selverity's core and can't be turned off` });
      const current = (await loadModuleSettings(db)).get(m.key);
      const licenseRef = b.data.licenseRef === undefined ? current?.licenseRef ?? null : b.data.licenseRef?.trim() || null;
      if (m.tier === "licensed" && b.data.enabled && !licenseRef) {
        return reply.code(422).send({ error: `${m.name} is licensed by ${m.rightsHolder}. Enter your license or agreement reference to turn it on.` });
      }
      const res = await db.query(
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled, license_ref, updated_by) VALUES ($1, $2, $3, $4, app_user_id())
         ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = EXCLUDED.enabled, license_ref = EXCLUDED.license_ref, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [req.ctx.tenantId, m.key, b.data.enabled, licenseRef],
      ).catch((err) => { if ((err as { code?: string }).code === "42501") return null; throw err; });
      if (!res) return reply.code(403).send({ error: "Only admins can change modules" });
      await audit(db, req.ctx, { actorType: "user", action: "module.update", entityType: "module", entityId: m.key, details: { enabled: b.data.enabled, licensed: !!licenseRef } });
      return { ok: true };
    }),
  );
};
