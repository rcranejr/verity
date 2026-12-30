import type pg from "pg";
import { audit, withContext, type Db, type RequestContext } from "@verity/db";
import { HubSpotAdapter } from "./adapters/hubspot.js";
import { SalesforceAdapter } from "./adapters/salesforce.js";
import { decryptTokens, encryptTokens, hubspotOAuth, salesforceOAuth, type Provider, type ProviderConfig, type TokenSet } from "./oauth.js";
import { pushOutbox } from "./outbox.js";
import { pushApprovedUpdates, syncActivities, syncDeals } from "./syncEngine.js";
import type { CrmAdapter, CrmStage, TokenGetter } from "./types.js";

export interface ConnectionDeps {
  tokenKey: string;                                  // CRM_TOKEN_KEY
  providers: Partial<Record<Provider, ProviderConfig>>;
  fetch?: typeof fetch;
  /** Tests swap in a fake CRM here. */
  adapterFor?: (provider: Provider, getToken: TokenGetter, tokens: TokenSet) => CrmAdapter;
}

const REFRESH_EARLY_MS = 2 * 60_000;

/**
 * Returns a token getter for one connection. Tokens are decrypted only in memory, refreshed shortly before they
 * expire (or when the CRM rejects one), and the refreshed set is encrypted and saved straight away.
 */
export async function tokenGetter(
  db: Db, provider: Provider, deps: ConnectionDeps,
  persist: (encrypted: string, expiresAt: string | null) => Promise<void> = async (enc, exp) => {
    await db.query("UPDATE crm_connections SET encrypted_tokens = $2, token_expires_at = $3 WHERE provider = $1", [provider, enc, exp]);
  },
): Promise<{ getToken: TokenGetter; tokens: TokenSet }> {
  const row = (await db.query<{ encrypted_tokens: string | null }>("SELECT encrypted_tokens FROM crm_connections WHERE provider = $1", [provider])).rows[0];
  if (!row?.encrypted_tokens) throw new Error(`${provider} isn't connected`);
  let tokens = decryptTokens(row.encrypted_tokens, deps.tokenKey);
  const cfg = deps.providers[provider];
  const getToken: TokenGetter = async (force = false) => {
    const expiring = tokens.expiresAt !== null && Date.parse(tokens.expiresAt) - Date.now() < REFRESH_EARLY_MS;
    if (force || expiring) {
      if (!cfg) throw new Error(`${provider} app credentials aren't configured on this server`);
      tokens = provider === "hubspot" ? await hubspotOAuth.refresh(cfg, tokens, deps.fetch) : await salesforceOAuth.refresh(cfg, tokens, deps.fetch);
      await persist(encryptTokens(tokens, deps.tokenKey), tokens.expiresAt);
    }
    return tokens.accessToken;
  };
  return { getToken, tokens };
}

export async function adapterFor(db: Db, provider: Provider, deps: ConnectionDeps, persist?: Parameters<typeof tokenGetter>[3]): Promise<CrmAdapter> {
  const { getToken, tokens } = await tokenGetter(db, provider, deps, persist);
  if (deps.adapterFor) return deps.adapterFor(provider, getToken, tokens);
  return provider === "hubspot" ? new HubSpotAdapter(getToken, deps.fetch) : new SalesforceAdapter(tokens.instanceUrl!, getToken, deps.fetch);
}

/** Keeps the list of CRM owners current, so admins can choose who becomes a Selverity user. */
export async function syncOwners(db: Db, ctx: RequestContext, adapter: CrmAdapter): Promise<number> {
  const owners = await adapter.listOwners();
  for (const o of owners) {
    await db.query(
      `INSERT INTO crm_owners (tenant_id, provider, crm_owner_id, email, name, active, synced_at) VALUES ($1,$2,$3,$4,$5,$6,now())
       ON CONFLICT (tenant_id, provider, crm_owner_id) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name, active = EXCLUDED.active, synced_at = now()`,
      [ctx.tenantId, adapter.provider, o.crmOwnerId, o.email?.toLowerCase() ?? null, o.name, o.active]);
    // A user created with only an email gets the name from their email ("rcranejr"). Use the CRM's real name instead,
    // so call transcripts ("Rick Crane") are matched to the right side.
    if (o.email && o.name?.trim()) {
      await db.query(
        "UPDATE users SET name = $2 WHERE lower(email) = lower($1) AND NOT is_system AND name = split_part(email, '@', 1)",
        [o.email, o.name.trim()]);
    }
  }
  return owners.length;
}

/**
 * First guess at how CRM stages map to Selverity's, from each stage's probability. Closed-won maps to closed_won;
 * closed-lost keeps its own key (closed deals are handled by their won/lost flags). Admins adjust it on the stages screen.
 */
export function suggestStageMapping(crmStages: CrmStage[], verityStages: { key: string; probability: number }[]): Record<string, string> {
  const open = verityStages.filter((s) => s.key !== "closed_won").sort((a, b) => a.probability - b.probability);
  const out: Record<string, string> = {};
  crmStages.forEach((st, i) => {
    if (st.isWon) { out[st.id] = "closed_won"; return; }
    if (st.isClosed) { out[st.id] = "closed_lost"; return; }
    const p = st.probability ?? (i + 1) / (crmStages.length + 1);
    const nearest = open.reduce((best, v) => (Math.abs(v.probability - p) < Math.abs(best.probability - p) ? v : best), open[0]!);
    out[st.id] = nearest.key;
  });
  return out;
}

export type SyncTrigger = "schedule" | "manual" | "connect";

/**
 * One full sync for one customer and CRM: owners, deals, activities, then approved write-backs.
 * Runs as the customer's system user. A per-connection lock means two servers never sync the same CRM at once.
 * A failure is recorded on the run and the connection, and the next run tries again.
 */
export async function runSync(
  pool: pg.Pool, target: { tenantId: string; provider: Provider; systemUserId: string }, deps: ConnectionDeps, trigger: SyncTrigger,
): Promise<{ status: "ok" | "error" | "skipped"; summary?: Record<string, unknown>; error?: string }> {
  const ctx: RequestContext = { tenantId: target.tenantId, userId: target.systemUserId };
  try {
    return await withContext(pool, ctx, async (db) => {
      const locked = (await db.query<{ ok: boolean }>("SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok", [`crm-sync:${target.tenantId}:${target.provider}`])).rows[0]!.ok;
      if (!locked) return { status: "skipped" as const };
      const runId = (await db.query<{ id: string }>("INSERT INTO crm_sync_runs (tenant_id, provider, trigger) VALUES ($1,$2,$3) RETURNING id",
        [target.tenantId, target.provider, trigger])).rows[0]!.id;
      // Refreshed tokens are saved in their own transaction, so a failed sync can't roll back a rotated refresh token.
      // If this sync's transaction already holds the connection row, waiting would deadlock, so fall back to saving here.
      const save = "UPDATE crm_connections SET encrypted_tokens = $2, token_expires_at = $3 WHERE provider = $1";
      const adapter = await adapterFor(db, target.provider, deps, async (enc, exp) => {
        try {
          await withContext(pool, ctx, async (own) => {
            await own.query("SET LOCAL lock_timeout = '2s'");
            await own.query(save, [target.provider, enc, exp]);
          });
        } catch {
          await db.query(save, [target.provider, enc, exp]);
        }
      });
      const warnings: string[] = [];
      // New deals, customers and people first: a deal needs its CRM id before its changes can follow, and before it's read back.
      const outbox = await pushOutbox(pool, ctx, adapter, trigger !== "schedule");
      // Approved changes go out next, so reading deals back afterwards brings in the new values, never the old ones.
      const pushed = await pushApprovedUpdates(db, ctx, adapter, async () => {});
      const owners = await syncOwners(db, ctx, adapter);
      const deals = await syncDeals(db, ctx, adapter, async () => {});
      let activities: { upserted: number; skippedUnknownOwner: number } | null = null;
      try {
        activities = await syncActivities(db, ctx, adapter, async () => {});
      } catch (err) {
        // Activity access depends on CRM permissions; deals still sync without it.
        warnings.push(`Activities not synced: ${(err as Error).message}`);
      }
      const summary = { owners, deals: deals.upserted, dealsSkippedUnknownOwner: deals.skippedUnknownOwner,
        activities: activities?.upserted ?? null, writeBack: pushed, newRecords: outbox, warnings };
      await db.query("UPDATE crm_sync_runs SET finished_at = now(), status = 'ok', summary = $2 WHERE id = $1", [runId, JSON.stringify(summary)]);
      await db.query("UPDATE crm_connections SET status = 'connected', last_error = NULL WHERE provider = $1", [target.provider]);
      return { status: "ok" as const, summary };
    });
  } catch (err) {
    const message = (err as Error).message.slice(0, 1000);
    await withContext(pool, ctx, async (db) => {
      await db.query("INSERT INTO crm_sync_runs (tenant_id, provider, trigger, finished_at, status, error) VALUES ($1,$2,$3,now(),'error',$4)",
        [target.tenantId, target.provider, trigger, message]);
      await db.query("UPDATE crm_connections SET status = 'error', last_error = $2 WHERE provider = $1", [target.provider, message]);
      await audit(db, ctx, { actorType: "sync", action: "crm.sync_failed", entityType: "crm_connection", entityId: target.tenantId, details: { provider: target.provider, error: message } });
    }).catch(() => {});
    return { status: "error", error: message };
  }
}

/** Every connected CRM across customers, for the background scheduler. */
export async function dueConnections(pool: pg.Pool): Promise<{ tenantId: string; provider: Provider; systemUserId: string }[]> {
  const rows = (await pool.query<{ tenant_id: string; provider: Provider; system_user_id: string }>("SELECT * FROM due_crm_connections()")).rows;
  return rows.map((r) => ({ tenantId: r.tenant_id, provider: r.provider, systemUserId: r.system_user_id }));
}

/** Runs every connected CRM's sync, one after another, every `minutes`. Returns a stop function. */
export function startScheduler(pool: pg.Pool, deps: ConnectionDeps, minutes: number, log: (msg: string) => void = console.log): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (const t of await dueConnections(pool)) {
        const r = await runSync(pool, t, deps, "schedule");
        log(`CRM sync ${t.provider} for ${t.tenantId}: ${r.status}${r.error ? ` (${r.error})` : ""}`);
      }
    } catch (err) {
      log(`CRM scheduler error: ${(err as Error).message}`);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, minutes * 60_000);
  setTimeout(tick, 30_000);
  return () => clearInterval(timer);
}
