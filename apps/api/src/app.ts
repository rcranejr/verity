import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type pg from "pg";
import { withContext, type Db, type RequestContext } from "@verity/db";
import { AuthError } from "./auth.js";
import { dealRoutes } from "./routes/deals.js";
import { forecastRoutes } from "./routes/forecast.js";
import { teamForecastRoutes } from "./routes/teamForecast.js";
import { todayRoutes } from "./routes/today.js";
import { auditRoutes } from "./routes/audit.js";
import { callRoutes } from "./routes/calls.js";
import { adminRoutes } from "./routes/admin.js";
import { accountRoutes, type Researcher } from "./routes/accounts.js";
import { moduleRoutes } from "./routes/modules.js";
import type { AiGateway } from "@verity/ai";

declare module "fastify" {
  interface FastifyRequest {
    ctx: RequestContext;
  }
}

export interface AppDeps {
  pool: pg.Pool;
  authenticate: (authorization: string | undefined) => Promise<RequestContext>;
  now?: () => Date;
  gateway?: AiGateway; // when absent, transcripts are stored without AI extraction
  devSignIn?: (email: string, org: string) => Promise<string>; // development only
  research?: Researcher; // web research for account plans; absent = turned off
}

/** Runs a handler inside the signed-in user's tenant and permission context. */
export type InContext = <T>(req: FastifyRequest, fn: (db: Db) => Promise<T>) => Promise<T>;

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test" });
  const inContext: InContext = (req, fn) => withContext(deps.pool, req.ctx, fn);
  const now = deps.now ?? (() => new Date());

  app.get("/health", async () => ({ ok: true }));

  if (deps.devSignIn) {
    const devSignIn = deps.devSignIn;
    app.post<{ Body: { email?: string; org?: string } }>("/dev/sign-in", async (req, reply) => {
      const email = req.body?.email?.trim();
      if (!email) return reply.code(400).send({ error: "Email is required" });
      const token = await devSignIn(email, req.body?.org ?? "demo");
      try {
        await deps.authenticate(`Bearer ${token}`);
      } catch {
        return reply.code(401).send({ error: "No active user with that email in this company" });
      }
      return { token };
    });
  }

  app.register(async (secured) => {
    secured.addHook("onRequest", async (req, reply) => {
      try {
        req.ctx = await deps.authenticate(req.headers.authorization);
      } catch (err) {
        if (err instanceof AuthError) return reply.code(401).send({ error: err.message });
        throw err;
      }
    });

    secured.get("/me", (req) =>
      inContext(req, async (db) => (await db.query("SELECT id, name, email, role, manager_id FROM users WHERE id = app_user_id()")).rows[0]),
    );
    secured.register(dealRoutes, { inContext });
    secured.register(forecastRoutes, { inContext, now });
    secured.register(teamForecastRoutes, { inContext, now });
    secured.register(todayRoutes, { inContext, now });
    secured.register(auditRoutes, { inContext });
    secured.register(callRoutes, { inContext, gateway: deps.gateway });
    secured.register(adminRoutes, { inContext });
    secured.register(moduleRoutes, { inContext });
    secured.register(accountRoutes, { inContext, gateway: deps.gateway, research: deps.research });
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    app.log.error(err);
    return reply.code(500).send({ error: "Something went wrong" });
  });
  return app;
}
