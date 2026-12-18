import Anthropic from "@anthropic-ai/sdk";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPool, migrate, seedDemo } from "@verity/db";
import { AiGateway, researchCompany, type ResearchClient } from "@verity/ai";
import { buildApp } from "./app.js";
import { createAuthenticator, createDevSignIn } from "./auth.js";

const required = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};

// Deploy-time setup: apply migrations (and, on staging, load the demo company) before taking traffic.
const adminUrl = process.env.DATABASE_ADMIN_URL;
const appPassword = process.env.VERITY_APP_PASSWORD;
if (adminUrl && process.env.AUTO_MIGRATE === "true") {
  const applied = await migrate(adminUrl, appPassword);
  console.log(applied.length ? `Applied migrations: ${applied.join(", ")}` : "Database is up to date");
  if (process.env.SEED_DEMO === "true") await seedDemo(adminUrl);
}
/** The app connects as the low-privilege verity_app role. On a host that gives one admin URL, derive it from that. */
function appDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  if (!adminUrl || !appPassword) throw new Error("Set DATABASE_URL, or DATABASE_ADMIN_URL and VERITY_APP_PASSWORD");
  const u = new URL(adminUrl);
  u.username = "verity_app";
  u.password = appPassword;
  return u.toString();
}
const staging = process.env.NODE_ENV === "staging";
if (staging && process.env.AUTH_DEV_SECRET && !process.env.STAGING_ACCESS_CODE) {
  throw new Error("Staging with demo sign-in needs STAGING_ACCESS_CODE");
}
const pool = createPool(appDatabaseUrl());
const authConfig = {
  issuer: process.env.AUTH_ISSUER || (process.env.AUTH_DEV_SECRET ? "verity-dev" : undefined),
  audience: process.env.AUTH_AUDIENCE ?? "verity-api",
  jwksUrl: process.env.AUTH_JWKS_URL || undefined,
  devSecret: process.env.AUTH_DEV_SECRET || undefined,
};
const authenticate = createAuthenticator(authConfig, pool);
const aiConfig = {
  model: process.env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5",
  inputUsdPerMTok: Number(process.env.ANTHROPIC_INPUT_USD_PER_MTOK ?? 0),
  outputUsdPerMTok: Number(process.env.ANTHROPIC_OUTPUT_USD_PER_MTOK ?? 0),
  // Anthropic web search pricing at time of writing: $10 per 1,000 searches. Override if it changes.
  webSearchUsdPerSearch: Number(process.env.ANTHROPIC_WEB_SEARCH_USD ?? 0.01),
};
const anthropic = process.env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }) : undefined;
const gateway = anthropic ? new AiGateway(anthropic, aiConfig, pool) : undefined;
const research = anthropic
  ? (db: Parameters<typeof researchCompany>[2], ctx: Parameters<typeof researchCompany>[3], company: { name: string; website: string | null }) =>
      researchCompany(anthropic as unknown as ResearchClient, aiConfig, db, ctx, company)
  : undefined;
const webDist = process.env.WEB_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url));
// Deployed (staging or production), one server hosts both the web app and the API under /api.
// In local development Vite serves the web app, so the API stays at the root.
const deployed = ["production", "staging"].includes(process.env.NODE_ENV ?? "");
const serveWeb = existsSync(`${webDist}/index.html`) && (process.env.SERVE_WEB === "true" || (deployed && process.env.SERVE_WEB !== "false"));
const app = buildApp({
  pool, authenticate, gateway, research, devSignIn: createDevSignIn(authConfig),
  accessCode: process.env.STAGING_ACCESS_CODE || undefined,
  resetDemo: staging && adminUrl ? async () => { await seedDemo(adminUrl, new Date(), { reset: true }); } : undefined,
  prefix: serveWeb ? "/api" : "", webDist: serveWeb ? webDist : undefined,
});
await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
