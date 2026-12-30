import { ROLE_KEYS } from "@verity/core";
import { randomBytes } from "node:crypto";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { audit, withContext, type Db } from "@verity/db";
import {
  adapterFor, buildTestPlan, encryptTokens, HUBSPOT_WRITE_SCOPES, crmChoices, hubspotOAuth, pkcePair, runSync, salesforceOAuth, suggestStageMapping,
  type ConnectionDeps, type Provider, type TestPlan,
} from "@verity/crm";
import type { InContext } from "../app.js";

export interface CrmConfig {
  deps: ConnectionDeps;
  publicUrl: string;        // where people open Selverity, e.g. https://verity-staging.onrender.com
  testData?: boolean;       // staging only: allow "Fill my test CRM" for the sandbox company
}

async function isSandbox(db: Db): Promise<boolean> {
  return (await db.query<{ sso_org_id: string | null }>("SELECT sso_org_id FROM tenants WHERE id = app_tenant_id()")).rows[0]?.sso_org_id === "sandbox";
}

/** Whether the admin's choices mean new companies, contacts or notes go to the CRM. */
async function sendsRecords(db: Db): Promise<boolean> {
  const c = await crmChoices(db);
  return c.dealStart === "both" || (c.wonCustomer && c.wonToCrm) || c.peopleToCrm;
}

const PROVIDERS: Provider[] = ["hubspot", "salesforce"];
const NAMES: Record<Provider, string> = { hubspot: "HubSpot", salesforce: "Salesforce" };
const providerParam = z.enum(["hubspot", "salesforce"]);
const redirectUri = (cfg: CrmConfig, p: Provider) => `${cfg.publicUrl}/api/integrations/${p}/callback`;

async function role(db: Db): Promise<string> {
  return (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]?.role ?? "";
}
async function systemUser(db: Db): Promise<string> {
  return (await db.query<{ id: string }>("SELECT id FROM users WHERE is_system AND active LIMIT 1")).rows[0]!.id;
}

/**
 * The redirect back from HubSpot or Salesforce. It arrives without a Selverity sign-in, so it's tied to the admin
 * who started it by a single-use state that expires after 10 minutes.
 */
export const integrationCallbackRoutes: FastifyPluginAsync<{ pool: pg.Pool; crm?: CrmConfig }> = async (app, { pool, crm }) => {
  app.get<{ Params: { provider: string }; Querystring: { code?: string; state?: string; error?: string; error_description?: string } }>(
    "/integrations/:provider/callback", async (req, reply) => {
      const back = (q: Record<string, string>) => reply.redirect(`${crm?.publicUrl ?? ""}/admin/integrations?${new URLSearchParams(q)}`);
      const p = providerParam.safeParse(req.params.provider);
      if (!crm || !p.success) return reply.code(404).send({ error: "Not found" });
      const provider = p.data;
      const cfg = crm.deps.providers[provider];
      if (req.query.error) return back({ error: `${NAMES[provider]} didn't connect: ${req.query.error_description ?? req.query.error}` });
      if (!req.query.code || !req.query.state || !cfg) return back({ error: "The connection link was incomplete. Start again." });
      const st = (await pool.query<{ tenant_id: string; user_id: string; provider: string; code_verifier: string | null }>(
        "SELECT * FROM consume_oauth_state($1)", [req.query.state])).rows[0];
      if (!st || st.provider !== provider) return back({ error: "This connection link expired or was already used. Start again." });
      try {
        const { tokens, account } = provider === "hubspot"
          ? await hubspotOAuth.exchange(cfg, redirectUri(crm, provider), req.query.code, crm.deps.fetch)
          : await salesforceOAuth.exchange(cfg, redirectUri(crm, provider), req.query.code, st.code_verifier ?? "", crm.deps.fetch);
        const ctx = { tenantId: st.tenant_id, userId: st.user_id };
        const systemUserId = await withContext(pool, ctx, async (db) => {
          await db.query(
            `INSERT INTO crm_connections (tenant_id, provider, encrypted_tokens, token_expires_at, instance_url, external_account_id, external_account_name,
               scopes, connected_by, connected_at, status, last_error, last_synced_at, activities_synced_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,app_user_id(),now(),'connected',NULL,NULL,NULL)
             ON CONFLICT (tenant_id, provider) DO UPDATE SET encrypted_tokens = EXCLUDED.encrypted_tokens, token_expires_at = EXCLUDED.token_expires_at,
               instance_url = EXCLUDED.instance_url, external_account_id = EXCLUDED.external_account_id, external_account_name = EXCLUDED.external_account_name,
               scopes = EXCLUDED.scopes, connected_by = EXCLUDED.connected_by, connected_at = now(), status = 'connected', last_error = NULL,
               last_synced_at = CASE WHEN crm_connections.external_account_id IS DISTINCT FROM EXCLUDED.external_account_id THEN NULL ELSE crm_connections.last_synced_at END,
               activities_synced_at = CASE WHEN crm_connections.external_account_id IS DISTINCT FROM EXCLUDED.external_account_id THEN NULL ELSE crm_connections.activities_synced_at END`,
            [ctx.tenantId, provider, encryptTokens(tokens, crm.deps.tokenKey), tokens.expiresAt, tokens.instanceUrl ?? null, account.id, account.name, account.scopes],
          );
          await audit(db, ctx, { actorType: "user", action: "crm.connect", entityType: "crm_connection", entityId: ctx.tenantId,
            details: { provider, account: account.id, scopes: account.scopes } });
          // First connection: suggest how the CRM's stages map to Selverity's. The admin can change it.
          const settings = (await db.query<{ crm_field_mapping: { stages?: Record<string, string> }; stages: { key: string; probability: number }[] }>(
            "SELECT crm_field_mapping, stages FROM tenant_settings")).rows[0]!;
          if (!settings.crm_field_mapping.stages || Object.keys(settings.crm_field_mapping.stages).length === 0) {
            const adapter = await adapterFor(db, provider, crm.deps);
            const mapping = suggestStageMapping(await adapter.listStages(), settings.stages);
            await db.query("UPDATE tenant_settings SET crm_field_mapping = crm_field_mapping || jsonb_build_object('stages', $1::jsonb)", [JSON.stringify(mapping)]);
          }
          return systemUser(db);
        });
        // First sync runs in the background; the admin lands on the status page and sees it finish.
        void runSync(pool, { tenantId: st.tenant_id, provider, systemUserId }, crm.deps, "connect");
        return back({ connected: provider });
      } catch (err) {
        req.log.error(err);
        return back({ error: `${NAMES[provider]} connection failed: ${(err as Error).message}` });
      }
    },
  );
};

const importBody = z.object({
  people: z.array(z.object({ crmOwnerId: z.string().min(1), role: z.enum(ROLE_KEYS), managerId: z.string().uuid().nullable().optional() })).min(1).max(500),
});
const stagesBody = z.object({ mapping: z.record(z.string(), z.string()) });

export const integrationRoutes: FastifyPluginAsync<{ inContext: InContext; pool: pg.Pool; crm?: CrmConfig }> = async (app, { inContext, pool, crm }) => {
  const adminOnly = async (db: Db, reply: FastifyReply, allowRevops = false) => {
    const r = await role(db);
    if (r === "admin" || (allowRevops && r === "revops")) return true;
    reply.code(403).send({ error: "Only admins can manage CRM connections" });
    return false;
  };
  const providerOr404 = (raw: string, reply: FastifyReply) => {
    const p = providerParam.safeParse(raw);
    if (!p.success) { reply.code(404).send({ error: "Unknown CRM" }); return null; }
    return p.data;
  };

  /** Connection status for each CRM: connected account, last sync, recent runs and errors. */
  app.get("/integrations", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await adminOnly(db, reply, true))) return;
      const conns = new Map((await db.query(
        `SELECT c.provider, c.status, c.external_account_id, c.external_account_name, c.scopes, c.connected_at, u.name AS connected_by,
           c.last_synced_at, c.last_error FROM crm_connections c LEFT JOIN users u ON u.id = c.connected_by`)).rows.map((r) => [r.provider, r]));
      const runs = (await db.query("SELECT id, provider, trigger, started_at, finished_at, status, summary, error FROM crm_sync_runs ORDER BY started_at DESC LIMIT 20")).rows;
      // Approved changes not yet in the CRM, and why the last attempt failed if it did.
      const waiting = (await db.query<{ n: number; errors: string[] | null }>(
        "SELECT count(*)::int AS n, array_remove(array_agg(DISTINCT push_error), NULL) AS errors FROM crm_update_proposals WHERE status = 'approved' AND pushed_at IS NULL")).rows[0]!;
      const queue = (await db.query<{ n: number; notes: string[] | null }>("SELECT count(*)::int AS n, array_remove(array_agg(DISTINCT note), NULL) AS notes FROM crm_outbox WHERE sent_at IS NULL")).rows[0]!;
      const sends = await sendsRecords(db), sandbox = await isSandbox(db);
      const hs = conns.get("hubspot");
      const lastFill = (await db.query("SELECT created_at, details FROM audit_log WHERE action = 'crm.test_data' ORDER BY created_at DESC LIMIT 1")).rows[0] ?? null;
      return {
        testData: crm?.testData && sandbox ? {
          granted: !!hs?.scopes && HUBSPOT_WRITE_SCOPES.every((sc) => (hs.scopes as string[]).includes(sc)),
          lastFill,
        } : null,
        tokenKeyConfigured: !!crm?.deps.tokenKey,
        providers: PROVIDERS.map((p) => ({
          provider: p, name: NAMES[p], configured: !!crm?.deps.providers[p], redirectUri: crm ? redirectUri(crm, p) : null,
          connection: conns.get(p) && conns.get(p).status !== "disconnected" ? conns.get(p) : null,
          runs: runs.filter((r) => r.provider === p).slice(0, 5),
          writeBack: conns.get(p) ? { waiting: waiting.n, errors: waiting.errors ?? [] } : null,
          newRecords: conns.get(p) ? { waiting: queue.n, errors: queue.notes ?? [],
            // HubSpot has to allow new companies and contacts first, which only happens when it's connected again.
            reconnect: p === "hubspot" && sends && !HUBSPOT_WRITE_SCOPES.every((sc) => ((conns.get(p).scopes ?? []) as string[]).includes(sc)) } : null,
        })),
      };
    }),
  );

  app.post<{ Params: { provider: string } }>("/integrations/:provider/connect", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await adminOnly(db, reply))) return;
      const provider = providerOr404(req.params.provider, reply);
      if (!provider) return;
      const cfg = crm?.deps.providers[provider];
      if (!crm || !cfg) return reply.code(409).send({ error: `${NAMES[provider]} isn't set up on this server yet. Add its app credentials first.` });
      const state = randomBytes(24).toString("base64url");
      const pkce = provider === "salesforce" ? pkcePair() : null;
      await db.query("DELETE FROM oauth_states WHERE created_at < now() - interval '10 minutes'");
      await db.query("INSERT INTO oauth_states (state, tenant_id, user_id, provider, code_verifier) VALUES ($1,$2,app_user_id(),$3,$4)",
        [state, req.ctx.tenantId, provider, pkce?.verifier ?? null]);
      const extra = provider === "hubspot" && ((await sendsRecords(db)) || (crm.testData && (await isSandbox(db)))) ? HUBSPOT_WRITE_SCOPES : [];
      const authorizeUrl = provider === "hubspot"
        ? hubspotOAuth.authorizeUrl(cfg, redirectUri(crm, provider), state, extra)
        : salesforceOAuth.authorizeUrl(cfg, redirectUri(crm, provider), state, pkce!.challenge);
      return { authorizeUrl };
    }),
  );

  app.post<{ Params: { provider: string } }>("/integrations/:provider/sync", async (req, reply) => {
    const provider = providerOr404(req.params.provider, reply);
    if (!provider) return;
    if (!crm) return reply.code(409).send({ error: "CRM connections aren't set up on this server" });
    const systemUserId = await inContext(req, async (db) => ((await adminOnly(db, reply)) ? systemUser(db) : null));
    if (!systemUserId) return;
    return runSync(pool, { tenantId: req.ctx.tenantId, provider, systemUserId }, crm.deps, "manual");
  });

  app.post<{ Params: { provider: string } }>("/integrations/:provider/disconnect", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await adminOnly(db, reply))) return;
      const provider = providerOr404(req.params.provider, reply);
      if (!provider) return;
      await db.query("UPDATE crm_connections SET status = 'disconnected', encrypted_tokens = NULL, token_expires_at = NULL WHERE provider = $1", [provider]);
      await audit(db, req.ctx, { actorType: "user", action: "crm.disconnect", entityType: "crm_connection", entityId: req.ctx.tenantId, details: { provider } });
      return { ok: true };
    }),
  );

  /** CRM owners and whether each is already a Selverity user (matched by email). */
  app.get<{ Params: { provider: string } }>("/integrations/:provider/owners", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await adminOnly(db, reply, true))) return;
      const provider = providerOr404(req.params.provider, reply);
      if (!provider) return;
      return (await db.query(
        `SELECT o.crm_owner_id, o.email, o.name, o.active, u.id AS user_id, u.name AS user_name, u.role AS user_role,
           (SELECT count(*)::int FROM deals d WHERE d.owner_id = u.id) AS deals
         FROM crm_owners o LEFT JOIN users u ON lower(u.email) = o.email AND NOT u.is_system
         WHERE o.provider = $1 ORDER BY o.active DESC, o.name`, [provider])).rows;
    }),
  );

  /** Turn chosen CRM owners into Selverity users. Their deals arrive on the next sync. */
  app.post<{ Params: { provider: string } }>("/integrations/:provider/owners/import", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await adminOnly(db, reply))) return;
      const provider = providerOr404(req.params.provider, reply);
      if (!provider) return;
      const b = importBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Choose at least one person" });
      const owners = new Map((await db.query<{ crm_owner_id: string; email: string | null; name: string | null }>(
        "SELECT crm_owner_id, email, name FROM crm_owners WHERE provider = $1 AND crm_owner_id = ANY($2::text[])", [provider, b.data.people.map((x) => x.crmOwnerId)])).rows
        .map((o) => [o.crm_owner_id, o]));
      let created = 0;
      for (const person of b.data.people) {
        const o = owners.get(person.crmOwnerId);
        if (!o?.email) continue;
        const res = await db.query(
          `INSERT INTO users (tenant_id, email, name, role, manager_id, sso_subject) VALUES ($1,$2,$3,$4,$5,$2) ON CONFLICT (tenant_id, email) DO NOTHING`,
          [req.ctx.tenantId, o.email, o.name ?? o.email, person.role, person.managerId ?? null]);
        created += res.rowCount ?? 0;
      }
      // Deals owned by people who weren't users were skipped before; pull them in on the next sync.
      await db.query("UPDATE crm_connections SET last_synced_at = NULL, activities_synced_at = NULL WHERE provider = $1", [provider]);
      await audit(db, req.ctx, { actorType: "user", action: "users.import_from_crm", entityType: "tenant", entityId: req.ctx.tenantId, details: { provider, created } });
      return { created };
    }),
  );

  /** The CRM's stages next to Selverity's, with the current mapping. */
  app.get<{ Params: { provider: string } }>("/integrations/:provider/stages", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await adminOnly(db, reply, true))) return;
      const provider = providerOr404(req.params.provider, reply);
      if (!provider || !crm) return reply.code(409).send({ error: "CRM connections aren't set up on this server" });
      const settings = (await db.query<{ crm_field_mapping: { stages?: Record<string, string> }; stages: { key: string; label: string; probability: number }[] }>(
        "SELECT crm_field_mapping, stages FROM tenant_settings")).rows[0]!;
      const adapter = await adapterFor(db, provider, crm.deps);
      const crmStages = await adapter.listStages();
      const mapping = { ...suggestStageMapping(crmStages, settings.stages), ...(settings.crm_field_mapping.stages ?? {}) };
      return { crmStages, mapping, verityStages: [...settings.stages, { key: "closed_lost", label: "Closed lost", probability: 0 }] };
    }),
  );

  app.put<{ Params: { provider: string } }>("/integrations/:provider/stages", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await adminOnly(db, reply))) return;
      const provider = providerOr404(req.params.provider, reply);
      if (!provider) return;
      const b = stagesBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid mapping" });
      const keys = new Set([...(await db.query<{ stages: { key: string }[] }>("SELECT stages FROM tenant_settings")).rows[0]!.stages.map((x) => x.key), "closed_lost"]);
      const bad = Object.values(b.data.mapping).filter((v) => !keys.has(v));
      if (bad.length) return reply.code(400).send({ error: `Not a Selverity stage: ${bad.join(", ")}` });
      await db.query("UPDATE tenant_settings SET crm_field_mapping = crm_field_mapping || jsonb_build_object('stages', $1::jsonb)", [JSON.stringify(b.data.mapping)]);
      // Re-read every deal on the next sync so existing deals pick up the new mapping.
      await db.query("UPDATE crm_connections SET last_synced_at = NULL WHERE provider = $1", [provider]);
      await audit(db, req.ctx, { actorType: "user", action: "crm.stage_mapping", entityType: "tenant", entityId: req.ctx.tenantId, details: { provider, mapping: b.data.mapping } });
      return { ok: true };
    }),
  );

  /**
   * Staging only: fills the connected HubSpot test account with made-up companies, contacts and deals, then syncs.
   * Refused outside staging, outside the sandbox company, and for anyone but an admin.
   */
  app.post("/integrations/hubspot/test-data", async (req, reply) => {
    if (!crm?.testData) return reply.code(404).send({ error: "Not available on this server" });
    const prep = await inContext(req, async (db) => {
      if (!(await adminOnly(db, reply))) return null;
      if (!(await isSandbox(db))) { reply.code(403).send({ error: "Test data can only be added from the sandbox company" }); return null; }
      const conn = (await db.query<{ status: string; scopes: string[] | null }>("SELECT status, scopes FROM crm_connections WHERE provider = 'hubspot'")).rows[0];
      if (!conn || conn.status === "disconnected") { reply.code(409).send({ error: "Connect HubSpot first" }); return null; }
      if (!HUBSPOT_WRITE_SCOPES.every((sc) => (conn.scopes ?? []).includes(sc))) {
        reply.code(409).send({ error: "HubSpot hasn't given Selverity permission to create companies and contacts yet. Upload the updated app, then click Disconnect and Connect HubSpot again." });
        return null;
      }
      const me = (await db.query<{ email: string }>("SELECT lower(email) AS email FROM users WHERE id = app_user_id()")).rows[0]!;
      const owner = (await db.query<{ crm_owner_id: string }>(
        "SELECT crm_owner_id FROM crm_owners WHERE provider = 'hubspot' AND active ORDER BY (email = $1) DESC, crm_owner_id LIMIT 1", [me.email])).rows[0];
      if (!owner) { reply.code(409).send({ error: "Run a sync first so Selverity knows who owns deals in HubSpot" }); return null; }
      const adapter = await adapterFor(db, "hubspot", crm.deps);
      const plan = buildTestPlan(await adapter.listStages(), new Date());
      return { adapter, plan, ownerId: owner.crm_owner_id, systemUserId: await systemUser(db) };
    });
    if (!prep) return;
    const writer = prep.adapter as unknown as { writeTestPlan?: (plan: TestPlan, ownerId: string) => Promise<{ companies: number; contacts: number; deals: number }> };
    if (!writer.writeTestPlan) return reply.code(409).send({ error: "This CRM can't create test data" });
    let created;
    try {
      created = await writer.writeTestPlan(prep.plan, prep.ownerId);
    } catch (err) {
      return reply.code(502).send({ error: `HubSpot refused part of the test data: ${(err as Error).message}` });
    }
    await inContext(req, (db) => audit(db, req.ctx, { actorType: "user", action: "crm.test_data", entityType: "tenant", entityId: req.ctx.tenantId, details: created }));
    const sync = await runSync(pool, { tenantId: req.ctx.tenantId, provider: "hubspot", systemUserId: prep.systemUserId }, crm.deps, "manual");
    return { created, sync };
  });
};
