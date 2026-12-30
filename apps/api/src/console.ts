import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { SignJWT, jwtVerify } from "jose";
import type pg from "pg";
import { z } from "zod";
import {
  FEATURE_KEYS, PLAN_KEYS, TENANT_STATUSES, builtInOntology, diffOntology, effectiveFeatures, nextVersion, ontologyJsonLd, ontologyTurtle, withRoles, BUILT_IN_TEMPLATES,
  truthWeightImpact, validateOntology, type OntologyDoc,
} from "@verity/core";
import { createAccessGate } from "./app.js";

/**
 * Selverity Console API: for Selverity's own staff only, never for customers.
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
    if (!staff) return reply.code(401).send({ error: "No active Selverity staff account with that email" });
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
        return reply.code(401).send({ error: "Sign in to the Selverity Console" });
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
      const t = (await cfg.pool.query(`SELECT id, name, sso_org_id AS "orgId", plan, status, ontology_version AS "ontologyVersion", data_region AS region, created_at AS "createdAt" FROM tenants WHERE id = $1`, [req.params.id])).rows[0];
      if (!t) return reply.code(404).send({ error: "No such customer" });
      const overrides = Object.fromEntries((await cfg.pool.query<{ feature: string; enabled: boolean }>("SELECT feature, enabled FROM tenant_feature_overrides WHERE tenant_id = $1", [t.id])).rows.map((r) => [r.feature, r.enabled]));
      const roles = (await cfg.pool.query<{ role: string; n: number }>("SELECT role::text, count(*)::int AS n FROM users WHERE tenant_id = $1 AND active GROUP BY role ORDER BY role", [t.id])).rows;
      const activity = (await cfg.pool.query(`
        SELECT s.created_at AS at, s.action, s.details, st.name AS staff FROM staff_audit s LEFT JOIN staff st ON st.id = s.staff_id
        WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 20`, [t.id])).rows;
      return { ...t, overrides, features: effectiveFeatures(t.plan, overrides), roles, activity };
    });

    const patch = z.object({ plan: z.enum(PLAN_KEYS).optional(), status: z.enum(TENANT_STATUSES).optional(), ontologyVersion: z.string().max(20).nullable().optional() });
    secured.patch<{ Params: { id: string } }>("/console/tenants/:id", async (req, reply) => {
      if (!mayChange(req)) return reply.code(403).send({ error: "Your Console role can view but not change customers" });
      const body = patch.safeParse(req.body);
      if (!body.success || (!body.data.plan && !body.data.status && body.data.ontologyVersion === undefined)) return reply.code(400).send({ error: "Send a plan, a status or an ontology version" });
      const before = (await cfg.pool.query(`SELECT plan, status, ontology_version AS "ontologyVersion" FROM tenants WHERE id = $1`, [req.params.id])).rows[0];
      if (!before) return reply.code(404).send({ error: "No such customer" });
      const pin = body.data.ontologyVersion;
      if (pin && !(await cfg.pool.query("SELECT 1 FROM ontology_versions WHERE version = $1 AND status = 'published'", [pin])).rowCount) return reply.code(400).send({ error: `No published ontology version ${pin}` });
      await cfg.pool.query("UPDATE tenants SET plan = coalesce($2, plan), status = coalesce($3, status), ontology_version = CASE WHEN $4 THEN $5 ELSE ontology_version END WHERE id = $1",
        [req.params.id, body.data.plan ?? null, body.data.status ?? null, pin !== undefined, pin ?? null]);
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

    // ---------------------------------------------------------------------------------------------- ontology

    const live = async (): Promise<OntologyDoc> => {
      const doc = (await cfg.pool.query<{ doc: OntologyDoc }>("SELECT doc FROM ontology_versions WHERE status = 'published' ORDER BY published_at DESC LIMIT 1")).rows[0]?.doc ?? builtInOntology();
      return { ...doc, gates: withRoles(doc.gates), templates: doc.templates ?? BUILT_IN_TEMPLATES };
    };
    const isOwner = (req: FastifyRequest) => req.staff.role === "owner";
    /** Problems, changes against the live version, and which customers a draft would affect. */
    const review = async (doc: OntologyDoc) => {
      const base = await live();
      const changes = diffOntology(base, doc);
      const removed = changes.some((c) => c.startsWith("Removed"));
      const version = nextVersion(base.version, removed);
      const problems = validateOntology({ ...doc, version });
      const impact = (await cfg.pool.query<{ name: string; w: Record<string, unknown> }>(
        "SELECT t.name, s.score_weights AS w FROM tenants t JOIN tenant_settings s ON s.tenant_id = t.id WHERE t.ontology_version IS NULL ORDER BY t.name")).rows
        .map((r) => ({ customer: r.name, effects: truthWeightImpact(doc, r.w) })).filter((r) => r.effects.length);
      const pinned = (await cfg.pool.query<{ name: string; v: string }>("SELECT name, ontology_version AS v FROM tenants WHERE ontology_version IS NOT NULL ORDER BY name")).rows;
      return { version, problems, changes, impact, pinned };
    };
    const gateSchema = z.object({ key: z.string(), label: z.string(), meaning: z.string(), requires: z.any(), core: z.boolean(), role: z.enum(["start", "close_plan", "won"]).optional() });
    const docSchema = z.object({
      version: z.string(), concepts: z.array(z.object({ key: z.string(), label: z.string(), meaning: z.string(), extensible: z.boolean() })).max(200),
      relations: z.array(z.object({ from: z.string(), to: z.string(), label: z.string() })).max(500),
      gates: z.array(gateSchema).max(30),
      templates: z.array(z.object({ key: z.string(), label: z.string(), description: z.string(), gates: z.array(gateSchema).max(30) })).max(12).optional(),
      truthWeights: z.object({ defaults: z.record(z.string(), z.number()), bounds: z.record(z.string(), z.tuple([z.number(), z.number()])) }),
      pulseParts: z.array(z.object({ key: z.string(), label: z.string(), weight: z.number(), bounds: z.tuple([z.number(), z.number()]) })).max(20),
    });

    secured.get("/console/ontology", async () => {
      const versions = (await cfg.pool.query(`
        SELECT o.version, o.notes, o.changes, o.published_at AS "publishedAt", s.name AS "publishedBy",
          (SELECT count(*)::int FROM tenants t WHERE t.ontology_version = o.version) AS pinned
        FROM ontology_versions o LEFT JOIN staff s ON s.id = o.published_by WHERE o.status = 'published' ORDER BY o.published_at DESC`)).rows;
      const draftRow = (await cfg.pool.query<{ doc: OntologyDoc; notes: string; updated: Date; by: string | null }>(
        `SELECT o.doc, o.notes, o.created_at AS updated, s.name AS by FROM ontology_versions o LEFT JOIN staff s ON s.id = o.created_by WHERE o.status = 'draft'`)).rows[0];
      const current = await live();
      return { live: current, builtIn: versions.length === 0, versions,
        draft: draftRow ? { doc: draftRow.doc, notes: draftRow.notes, startedBy: draftRow.by, ...(await review(draftRow.doc)) } : null };
    });

    secured.post("/console/ontology/draft", async (req, reply) => {
      if (!mayChange(req)) return reply.code(403).send({ error: "Your Console role can't edit the ontology" });
      if ((await cfg.pool.query("SELECT 1 FROM ontology_versions WHERE status = 'draft'")).rowCount) return reply.code(409).send({ error: "A draft is already open" });
      await cfg.pool.query("INSERT INTO ontology_versions (status, doc, created_by) VALUES ('draft', $1, $2)", [JSON.stringify(await live()), req.staff.id]);
      await log(req.staff.id, "ontology_draft_started", null);
      return { ok: true };
    });

    secured.put("/console/ontology/draft", async (req, reply) => {
      if (!mayChange(req)) return reply.code(403).send({ error: "Your Console role can't edit the ontology" });
      const body = z.object({ doc: docSchema, notes: z.string().max(2000).optional() }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: "That isn't a valid ontology document" });
      const doc = body.data.doc as unknown as OntologyDoc;
      const r = await cfg.pool.query("UPDATE ontology_versions SET doc = $1, notes = coalesce($2, notes) WHERE status = 'draft'", [JSON.stringify(doc), body.data.notes ?? null]);
      if (!r.rowCount) return reply.code(404).send({ error: "Start a draft first" });
      return review(doc);
    });

    secured.delete("/console/ontology/draft", async (req, reply) => {
      if (!mayChange(req)) return reply.code(403).send({ error: "Your Console role can't edit the ontology" });
      await cfg.pool.query("DELETE FROM ontology_versions WHERE status = 'draft'");
      await log(req.staff.id, "ontology_draft_discarded", null);
      return { ok: true };
    });

    secured.post("/console/ontology/publish", async (req, reply) => {
      if (!isOwner(req)) return reply.code(403).send({ error: "Only a Console owner can publish the ontology" });
      const draft = (await cfg.pool.query<{ doc: OntologyDoc; notes: string }>("SELECT doc, notes FROM ontology_versions WHERE status = 'draft'")).rows[0];
      if (!draft) return reply.code(404).send({ error: "There's no draft to publish" });
      const r = await review(draft.doc);
      if (r.problems.length) return reply.code(400).send({ error: "Fix the problems first", problems: r.problems });
      if (!r.changes.length) return reply.code(400).send({ error: "The draft doesn't change anything" });
      await cfg.pool.query("UPDATE ontology_versions SET status = 'published', version = $1, doc = $2, changes = $3, published_by = $4, published_at = now() WHERE status = 'draft'",
        [r.version, JSON.stringify({ ...draft.doc, version: r.version }), r.changes, req.staff.id]);
      await log(req.staff.id, "ontology_published", null, { version: r.version, changes: r.changes });
      return { version: r.version };
    });

    secured.post<{ Body: { version?: string } }>("/console/ontology/rollback", async (req, reply) => {
      if (!isOwner(req)) return reply.code(403).send({ error: "Only a Console owner can roll the ontology back" });
      const old = (await cfg.pool.query<{ doc: OntologyDoc }>("SELECT doc FROM ontology_versions WHERE status = 'published' AND version = $1", [req.body?.version ?? ""])).rows[0];
      const target = old?.doc ?? (req.body?.version === builtInOntology().version ? builtInOntology() : undefined);
      if (!target) return reply.code(404).send({ error: "No such version" });
      if ((await cfg.pool.query("SELECT 1 FROM ontology_versions WHERE status = 'draft'")).rowCount) return reply.code(409).send({ error: "Publish or discard the open draft first" });
      const r = await review(target);
      if (!r.changes.length) return reply.code(400).send({ error: `${req.body!.version} is already what's live` });
      await cfg.pool.query("INSERT INTO ontology_versions (status, version, doc, notes, changes, created_by, published_by, published_at) VALUES ('published', $1, $2, $3, $4, $5, $5, now())",
        [r.version, JSON.stringify({ ...target, version: r.version }), `Rollback to ${req.body!.version}`, r.changes, req.staff.id]);
      await log(req.staff.id, "ontology_rolled_back", null, { to: req.body!.version, version: r.version });
      return { version: r.version };
    });

    const published = async (version: string) => version === "live" ? await live()
      : (await cfg.pool.query<{ doc: OntologyDoc }>("SELECT doc FROM ontology_versions WHERE status = 'published' AND version = $1", [version])).rows[0]?.doc
        ?? (version === builtInOntology().version ? builtInOntology() : undefined);
    secured.get<{ Params: { version: string } }>("/console/ontology/:version/jsonld", async (req, reply) => {
      const doc = await published(req.params.version);
      if (!doc) return reply.code(404).send({ error: "No such version" });
      return reply.type("application/ld+json").send(ontologyJsonLd(doc));
    });
    /** OWL + SHACL in Turtle: the version as any RDF store or SHACL engine reads it. */
    secured.get<{ Params: { version: string } }>("/console/ontology/:version/turtle", async (req, reply) => {
      const doc = await published(req.params.version);
      if (!doc) return reply.code(404).send({ error: "No such version" });
      return reply.type("text/turtle; charset=utf-8").send(ontologyTurtle(doc));
    });

    secured.get("/console/activity", async () => (await cfg.pool.query(`
      SELECT s.created_at AS at, s.action, s.details, st.name AS staff, t.name AS customer
      FROM staff_audit s LEFT JOIN staff st ON st.id = s.staff_id LEFT JOIN tenants t ON t.id = s.tenant_id
      ORDER BY s.created_at DESC LIMIT 100`)).rows);
  });
};
