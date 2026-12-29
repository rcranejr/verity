import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import Anthropic from "@anthropic-ai/sdk";
import type pg from "pg";
import { withContext, type Db, type RequestContext } from "@verity/db";
import { AuthError } from "./auth.js";
import { consoleRoutes, type ConsoleConfig } from "./console.js";
import { effectiveFeatures } from "@verity/core";
import { dealRoutes } from "./routes/deals.js";
import { forecastRoutes } from "./routes/forecast.js";
import { teamForecastRoutes } from "./routes/teamForecast.js";
import { todayRoutes } from "./routes/today.js";
import { momentumRoutes } from "./routes/momentum.js";
import { cockpitRoutes } from "./routes/cockpit.js";
import { teamRoutes } from "./routes/team.js";
import { auditRoutes } from "./routes/audit.js";
import { afterCallRoutes } from "./routes/afterCall.js";
import { callRoutes } from "./routes/calls.js";
import { adminRoutes } from "./routes/admin.js";
import { journeyRoutes } from "./routes/journey.js";
import { askRoutes } from "./routes/ask.js";
import { builderRoutes } from "./routes/builder.js";
import { vibeRoutes } from "./routes/vibe.js";
import { screenRoutes } from "./routes/screens.js";
import { fieldRoutes } from "./routes/fields.js";
import { momentRoutes } from "./routes/moments.js";
import { teamMomentumRoutes } from "./routes/teamMomentum.js";
import { captureRoutes, capturePublicRoutes } from "./routes/capture.js";
import type { CaptureDeps } from "./capture/providers.js";
import { reviewRoutes } from "./routes/review.js";
import { playRoutes } from "./routes/plays.js";
import { confirmRoutes, publicConfirmRoutes } from "./routes/confirm.js";
import type { NotifyDeps } from "./notify.js";
import { accountRoutes, type Researcher } from "./routes/accounts.js";
import { accountBuildRoutes } from "./routes/accountBuild.js";
import { guideRoutes } from "./routes/guide.js";
import { accountMapRoutes } from "./routes/accountMap.js";
import { sellProfileRoutes } from "./routes/sellProfiles.js";
import { moduleRoutes } from "./routes/modules.js";
import { proposalRoutes, publicProposalRoutes } from "./routes/proposals.js";
import { promiseRoutes } from "./routes/promises.js";
import { checkRoutes } from "./routes/check.js";
import { companyRoutes } from "./routes/company.js";
import { crmChoiceRoutes } from "./routes/crmChoices.js";
import { homeRoutes } from "./routes/homes.js";
import { personalityRoutes } from "./routes/personality.js";
import { csmRoutes } from "./routes/csm.js";
import { forecastOpenRoutes } from "./routes/forecastOpen.js";
import { orgTodayRoutes } from "./routes/orgToday.js";
import { integrationCallbackRoutes, integrationRoutes, type CrmConfig } from "./routes/integrations.js";
import type { AiGateway } from "@verity/ai";

declare module "fastify" {
  interface FastifyRequest {
    ctx: RequestContext;
    replyRef?: FastifyReply;
  }
}

export interface AppDeps {
  pool: pg.Pool;
  authenticate: (authorization: string | undefined) => Promise<RequestContext>;
  now?: () => Date;
  gateway?: AiGateway; // when absent, transcripts are stored without AI extraction
  devSignIn?: (email: string, org: string) => Promise<string>; // development only
  research?: Researcher; // web research for account plans; absent = turned off
  accessCode?: string;   // staging: required to use the demo sign-in
  resetDemo?: () => Promise<void>; // staging: rebuild the demo company
  prefix?: string;       // "/api" when the web app is served from the same server
  webDist?: string;      // folder with the built web app
  crm?: CrmConfig;
  capture?: CaptureDeps;  // calendar, email and Zoom capture (per-person OAuth)       // CRM connections (OAuth app credentials and the token encryption key)
  orgs?: { id: string; name: string }[]; // companies the demo sign-in can open (staging)
  console?: ConsoleConfig; // Selverity Console for Selverity staff; absent = turned off
  consoleDist?: string;    // folder with the built Console app, served at /console
  notify?: NotifyDeps;     // sending buyer moments and digests to Slack, Teams and email; absent = bell only
}

/** Runs a handler inside the signed-in user's tenant and permission context. */
export type InContext = <T>(req: FastifyRequest, fn: (db: Db) => Promise<T>) => Promise<T>;

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test", trustProxy: true });
  const inContext: InContext = (req, fn) => sendAfterCommit(req.replyRef, () => withContext(deps.pool, req.ctx, fn));
  const now = deps.now ?? (() => new Date());
  const prefix = deps.prefix ?? "";

  app.setErrorHandler((err: Error & { statusCode?: number; status?: number }, _req, reply) => {
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    // Claude API errors (no credit, bad key, missing workspace, overloaded): show the reason. They never contain the key.
    if (err instanceof Anthropic.APIError) {
      app.log.error(err);
      return reply.code(502).send({ error: `Claude couldn't complete this (${err.status ?? "no response"}): ${claudeReason(err)}` });
    }
    app.log.error(err);
    return reply.code(500).send({ error: "Something went wrong" });
  });

  app.register(async (api) => {
    // The build the server is serving, so an open browser tab can tell when a newer version is out.
    const build = deps.webDist && existsSync(join(deps.webDist, "index.html")) ? createHash("sha256").update(readFileSync(join(deps.webDist, "index.html"))).digest("hex").slice(0, 12) : "dev";
    api.get("/health", async () => ({ ok: true, build }));
    api.register(integrationCallbackRoutes, { pool: deps.pool, crm: deps.crm });
    api.register(publicProposalRoutes, { pool: deps.pool });
    api.register(capturePublicRoutes, { pool: deps.pool, capture: deps.capture, gateway: deps.gateway });
    api.register(publicConfirmRoutes, { pool: deps.pool, notify: deps.notify });
    if (deps.console) api.register(consoleRoutes, deps.console);

    if (deps.devSignIn) {
      const devSignIn = deps.devSignIn;
      const gate = deps.accessCode ? createAccessGate(deps.accessCode) : null;
      /** Tells the sign-in page whether this server needs the staging access code. */
      api.get("/dev/config", async () => ({ accessCodeRequired: !!gate, canResetDemo: !!deps.resetDemo, orgs: deps.orgs ?? [{ id: "demo", name: "Demo Co" }] }));
      api.post<{ Body: { email?: string; org?: string; accessCode?: string } }>("/dev/sign-in", async (req, reply) => {
        if (gate) {
          const lockedOut = gate.blocked(req.ip);
          if (!gate.check(req.ip, req.body?.accessCode)) {
            return reply.code(lockedOut ? 429 : 403).send({ error: lockedOut ? "Too many wrong codes. Try again in 15 minutes." : "Wrong access code" });
          }
        }
        const email = req.body?.email?.trim();
        if (!email) return reply.code(400).send({ error: "Email is required" });
        const org = req.body?.org ?? "demo";
        if (deps.orgs && !deps.orgs.some((o) => o.id === org)) return reply.code(400).send({ error: "Unknown company" });
        const token = await devSignIn(email, org);
        try {
          await deps.authenticate(`Bearer ${token}`);
        } catch {
          return reply.code(401).send({ error: "No active user with that email in this company" });
        }
        return { token };
      });
      if (deps.resetDemo) {
        const resetDemo = deps.resetDemo;
        /** Staging only: rebuilds the demo company so dates, meetings and checkpoints line up with today. */
        api.post<{ Body: { accessCode?: string } }>("/dev/reset-demo", async (req, reply) => {
          if (gate) {
            const lockedOut = gate.blocked(req.ip);
            if (!gate.check(req.ip, req.body?.accessCode)) return reply.code(lockedOut ? 429 : 403).send({ error: lockedOut ? "Too many wrong codes. Try again in 15 minutes." : "Wrong access code" });
          }
          await resetDemo();
          return { ok: true };
        });
      }
    }

    api.register(async (secured) => {
      secured.addHook("onRequest", async (req, reply) => {
        req.replyRef = reply;
        try {
          req.ctx = await deps.authenticate(req.headers.authorization);
        } catch (err) {
          if (err instanceof AuthError) return reply.code(401).send({ error: err.message });
          throw err;
        }
      });

      /** What Selverity opens on for this person: Ask, or the menu and Today. */
      secured.put<{ Body: { startWith?: string } }>("/me/start", async (req, reply) => {
        const v = req.body?.startWith;
        if (v !== "ask" && v !== "menu") return reply.code(400).send({ error: "Choose Ask or the menu" });
        await inContext(req, (db) => db.query("SELECT set_start_with($1)", [v]));
        return { ok: true };
      });
      /** The side this person sees deals from: ours, or the buyer's. */
      secured.put<{ Body: { side?: string } }>("/me/side", async (req, reply) => {
        const v = req.body?.side;
        if (v !== "ours" && v !== "buyer") return reply.code(400).send({ error: "Choose our side or the buyer's" });
        await inContext(req, (db) => db.query("SELECT set_side($1)", [v]));
        return { ok: true };
      });
      secured.get("/me", (req) =>
        inContext(req, async (db) => {
          const me = (await db.query("SELECT id, name, email, role, manager_id, vibe_access, start_with, side FROM users WHERE id = app_user_id()")).rows[0];
          const isDemo = (await db.query("SELECT 1 FROM tenants WHERE id = app_tenant_id() AND sso_org_id = 'demo'")).rowCount! > 0;
          // A demo built before the latest features is missing their data; the app offers to rebuild it.
          const outdated = isDemo && (await db.query<{ v: boolean }>("SELECT demo_outdated() AS v")).rows[0]!.v;
          // What this customer's plan (and any switch Selverity staff set in the Console) turns on.
          const plan = (await db.query<{ plan: string }>("SELECT plan FROM tenants WHERE id = app_tenant_id()")).rows[0]?.plan ?? "starter";
          const overrides = Object.fromEntries((await db.query<{ feature: string; enabled: boolean }>("SELECT feature, enabled FROM tenant_feature_overrides")).rows.map((r) => [r.feature, r.enabled]));
          return { ...me, features: effectiveFeatures(plan, overrides), demo: isDemo && deps.resetDemo ? { canRebuild: true, outdated } : null };
        }),
      );
      if (deps.resetDemo) {
        const resetDemo = deps.resetDemo;
        /** Staging only: anyone signed in to the demo company can rebuild it for today. Other companies are never touched. */
        secured.post("/demo/rebuild", (req, reply) =>
          inContext(req, async (db) => (await db.query("SELECT 1 FROM tenants WHERE id = app_tenant_id() AND sso_org_id = 'demo'")).rowCount! > 0)
            .then(async (isDemo) => {
              if (!isDemo) return reply.code(403).send({ error: "Only the demo company can be rebuilt" });
              await resetDemo();
              return { ok: true };
            }),
        );
      }
      secured.register(dealRoutes, { inContext, now });
      secured.register(forecastRoutes, { inContext, now });
      secured.register(teamForecastRoutes, { inContext, now });
      secured.register(todayRoutes, { inContext, now, pool: deps.pool, crm: deps.crm });
      secured.register(momentumRoutes, { inContext, now });
      secured.register(cockpitRoutes, { inContext, now });
      secured.register(homeRoutes, { inContext, now });
      secured.register(companyRoutes, { inContext, now });
      secured.register(crmChoiceRoutes, { inContext, now, pool: deps.pool, crm: deps.crm });
      secured.register(promiseRoutes, { inContext, now });
      secured.register(checkRoutes, { inContext, now });
      secured.register(csmRoutes, { inContext, now });
      secured.register(orgTodayRoutes, { inContext, now });
      secured.register(forecastOpenRoutes, { inContext, now });
      secured.register(personalityRoutes, { inContext, now, gateway: deps.gateway, crm: deps.crm });
      secured.register(proposalRoutes, { inContext, now, gateway: deps.gateway });
      secured.register(teamRoutes, { inContext, now });
      secured.register(auditRoutes, { inContext });
      secured.register(afterCallRoutes, { inContext, now, gateway: deps.gateway, pool: deps.pool, crm: deps.crm });
      secured.register(callRoutes, { inContext, gateway: deps.gateway });
      secured.register(adminRoutes, { inContext });
      secured.register(journeyRoutes, { inContext });
      secured.register(builderRoutes, { inContext, gateway: deps.gateway });
      secured.register(vibeRoutes, { inContext, claude: !!deps.gateway });
      secured.register(screenRoutes, { inContext, gateway: deps.gateway, now });
      secured.register(askRoutes, { inContext, gateway: deps.gateway, now });
      secured.register(fieldRoutes, { inContext });
      secured.register(momentRoutes, { inContext, notify: deps.notify, now });
      secured.register(teamMomentumRoutes, { inContext, now });
      secured.register(captureRoutes, { inContext, pool: deps.pool, capture: deps.capture, gateway: deps.gateway });
      secured.register(reviewRoutes, { inContext, now });
      secured.register(playRoutes, { inContext, gateway: deps.gateway, now });
      secured.register(confirmRoutes, { inContext, now, notify: deps.notify });
      secured.register(moduleRoutes, { inContext });
      secured.register(accountRoutes, { inContext, gateway: deps.gateway });
      secured.register(sellProfileRoutes, { inContext });
      secured.register(accountBuildRoutes, { inContext, gateway: deps.gateway, research: deps.research });
      secured.register(accountMapRoutes, { inContext, now });
      secured.register(guideRoutes, { inContext, gateway: deps.gateway, now });
      secured.register(integrationRoutes, { inContext, pool: deps.pool, crm: deps.crm });
    });
  }, { prefix });

  // One deployable unit: the built web app is served from the same server, so there's one domain and no CORS.
  // The Selverity Console is a separate app for Selverity staff, served from its own folder at /console.
  const consoleDist = deps.console && deps.consoleDist && existsSync(join(deps.consoleDist, "index.html")) ? deps.consoleDist : undefined;
  if (consoleDist) {
    app.register(fastifyStatic, { root: consoleDist, prefix: "/console/", decorateReply: false, wildcard: false,
      setHeaders: (res, path) => { res.header("Cache-Control", path.endsWith(".html") ? "no-cache" : "public, max-age=31536000, immutable"); } });
  }
  if (deps.webDist) {
    const root = deps.webDist;
    // index.html is always checked again, so a reload picks up a new deploy; the hashed assets never change.
    app.register(fastifyStatic, { root, wildcard: false, setHeaders: (res, path) => { res.header("Cache-Control", path.endsWith(".html") ? "no-cache" : "public, max-age=31536000, immutable"); } });
    app.setNotFoundHandler((req, reply) => {
      if (req.method !== "GET" || (prefix && req.url.startsWith(prefix))) return reply.code(404).send({ error: "Not found" });
      if (consoleDist && /^\/console(\/|$|\?)/.test(req.url)) return reply.header("Cache-Control", "no-cache").type("text/html").send(readFileSync(join(consoleDist, "index.html")));
      return reply.header("Cache-Control", "no-cache").type("text/html").sendFile("index.html");
    });
  }
  return app;
}

/**
 * Many handlers send their reply from inside the transaction (`return reply.code(201).send(...)`). Sent as is, the
 * response leaves before COMMIT, so a client that acts on it at once (asks again, opens what it just made) can miss
 * the write. While the transaction runs, a send is held, and it goes out once the transaction has committed.
 * Fastify's reply is awaitable (it settles when the response finishes), so it's made plain while held.
 */
async function sendAfterCommit<T>(reply: FastifyReply | undefined, run: () => Promise<T>): Promise<T> {
  if (!reply || reply.sent) return run();
  let held: { payload: unknown } | null = null;
  const own = reply as unknown as Record<string, unknown>;
  own.send = (payload?: unknown) => { held = { payload }; return reply; };
  own.then = undefined;
  let result: T;
  try {
    result = await run();
  } finally {
    delete own.send;
    delete own.then;
  }
  if (held) {
    reply.send((held as { payload: unknown }).payload);
    return reply as unknown as T;
  }
  return result;
}

/** Staging access code: constant-time comparison and a cap of 10 wrong tries per address per 15 minutes. */
export function createAccessGate(code: string, windowMs = 15 * 60_000, maxFailures = 10) {
  const failures = new Map<string, { n: number; since: number }>();
  const expected = createHash("sha256").update(code).digest();
  const blocked = (ip: string) => {
    const f = failures.get(ip);
    if (!f) return false;
    if (Date.now() - f.since > windowMs) { failures.delete(ip); return false; }
    return f.n >= maxFailures;
  };
  return {
    blocked,
    check(ip: string, given: string | undefined) {
      if (blocked(ip)) return false;
      const ok = !!given && timingSafeEqual(createHash("sha256").update(given).digest(), expected);
      if (!ok) {
        const f = failures.get(ip) ?? { n: 0, since: Date.now() };
        failures.set(ip, { n: f.n + 1, since: f.since });
      }
      return ok;
    },
  };
}

/** The human-readable part of a Claude API error, e.g. "Your credit balance is too low to access the Anthropic API." */
function claudeReason(err: InstanceType<typeof Anthropic.APIError>): string {
  const body = err.error as { error?: { message?: string } } | undefined;
  return body?.error?.message ?? err.message;
}
