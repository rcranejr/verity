import Anthropic from "@anthropic-ai/sdk";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPool, installVerticalLibrary, migrate, provisionTenant, seedDemo } from "@verity/db";
import { startCaptureScheduler } from "./capture/sync.js";
import type { CaptureDeps } from "./capture/providers.js";
import { startScheduler, type ConnectionDeps } from "@verity/crm";
import { AiGateway, researchCompany, type ResearchClient } from "@verity/ai";
import { buildApp } from "./app.js";
import { installSellTemplate } from "./routes/sellProfiles.js";
import type { Researcher } from "./routes/accounts.js";
import { ensureConsoleOwner, type ConsoleConfig } from "./console.js";
import { materializeSeededVersions } from "./routes/proposals.js";
import { createAuthenticator, createDevSignIn } from "./auth.js";
import { startNotifier, type NotifyDeps } from "./notify.js";
import { buildDigest } from "./routes/moments.js";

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
  // A second, empty company for connecting a real (test) CRM, separate from the demo company.
  if (process.env.SANDBOX_ADMIN_EMAIL) await ensureSandbox(adminUrl, process.env.SANDBOX_ADMIN_EMAIL, process.env.SANDBOX_COMPANY_NAME ?? "Sandbox");
  await installStagingProfiles(adminUrl).catch((e) => console.error("Could not add what the staging companies sell", e));
  await installLibraryEverywhere(adminUrl).catch((e) => console.error("Could not install the vertical library", e));
}

/** The demo and sandbox companies sell Graphwise unless someone has set up something else. Real customers choose their own. */
async function installStagingProfiles(url: string) {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    for (const t of (await c.query<{ id: string }>("SELECT id FROM tenants t WHERE sso_org_id IN ('demo', 'sandbox') AND NOT EXISTS (SELECT 1 FROM sell_profiles p WHERE p.tenant_id = t.id)")).rows)
      await installSellTemplate(c, t.id, "graphwise");
  } finally { await c.end(); }
}

/** Customers created before the vertical library existed get it now. Only adds what's missing. */
async function installLibraryEverywhere(url: string) {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    for (const t of (await c.query<{ id: string }>("SELECT id FROM tenants")).rows) await installVerticalLibrary(c, t.id);
  } finally { await c.end(); }
}

async function ensureSandbox(url: string, email: string, name: string) {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const exists = (await c.query("SELECT 1 FROM tenants WHERE sso_org_id = 'sandbox'")).rowCount;
    if (!exists) {
      await provisionTenant(url, { name, ssoOrgId: "sandbox", admin: { email: email.toLowerCase(), name: email.split("@")[0]!, ssoSubject: email.toLowerCase() } });
      console.log(`Created the sandbox company "${name}" with admin ${email}`);
    }
  } finally {
    await c.end();
  }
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
const anthropic = process.env.ANTHROPIC_API_KEY ? new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
  // Keys linked to a person or service account and not scoped to one workspace must name the workspace on every request.
  ...(process.env.ANTHROPIC_WORKSPACE_ID ? { defaultHeaders: { "anthropic-workspace-id": process.env.ANTHROPIC_WORKSPACE_ID } } : {}),
}) : undefined;
const gateway = anthropic ? new AiGateway(anthropic, aiConfig, pool) : undefined;
const research = anthropic
  ? ((db, ctx, company, focus, selling) => researchCompany(anthropic as unknown as ResearchClient, aiConfig, db, ctx, company, focus, selling)) satisfies Researcher
  : undefined;
// CRM connections: OAuth app credentials per CRM, and the key that encrypts stored tokens.
const publicUrl = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "http://localhost:5173").replace(/\/$/, "");
const tokenKey = process.env.CRM_TOKEN_KEY;
const crmDeps: ConnectionDeps | undefined = tokenKey ? {
  tokenKey,
  providers: {
    ...(process.env.HUBSPOT_CLIENT_ID && process.env.HUBSPOT_CLIENT_SECRET
      ? { hubspot: { clientId: process.env.HUBSPOT_CLIENT_ID, clientSecret: process.env.HUBSPOT_CLIENT_SECRET } } : {}),
    ...(process.env.SALESFORCE_CLIENT_ID && process.env.SALESFORCE_CLIENT_SECRET
      ? { salesforce: { clientId: process.env.SALESFORCE_CLIENT_ID, clientSecret: process.env.SALESFORCE_CLIENT_SECRET, loginUrl: process.env.SALESFORCE_LOGIN_URL } } : {}),
  },
} : undefined;
if (crmDeps) startScheduler(pool, crmDeps, Number(process.env.SYNC_INTERVAL_MINUTES ?? 15));

// Capture: each person connects their own calendar, email and Zoom. Needs the token key and each provider's OAuth app.
const oauthApp = (id?: string, secret?: string) => (id && secret ? { clientId: id, clientSecret: secret } : undefined);
const captureDeps: CaptureDeps | undefined = tokenKey ? {
  tokenKey, publicUrl,
  providers: Object.fromEntries(Object.entries({
    google: oauthApp(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET),
    microsoft: oauthApp(process.env.MICROSOFT_CLIENT_ID, process.env.MICROSOFT_CLIENT_SECRET),
    zoom: oauthApp(process.env.ZOOM_CLIENT_ID, process.env.ZOOM_CLIENT_SECRET),
  }).filter(([, v]) => v)),
} : undefined;
if (captureDeps && Object.keys(captureDeps.providers).length) startCaptureScheduler(pool, captureDeps, gateway, Number(process.env.CAPTURE_INTERVAL_MINUTES ?? 15));

// Buyer moments and the morning digest, sent to each person's Slack, Teams or email. Email needs Resend.
const notify: NotifyDeps = {
  publicUrl,
  email: process.env.RESEND_API_KEY && process.env.EMAIL_FROM ? { apiKey: process.env.RESEND_API_KEY, from: process.env.EMAIL_FROM } : undefined,
  log: (m) => console.log(m),
};
startNotifier(pool, notify, buildDigest);

// Selverity Console (staff only): on when its secret, its sign-in code and the admin database connection are all set.
let consoleConfig: ConsoleConfig | undefined;
if (process.env.CONSOLE_SECRET && process.env.CONSOLE_ACCESS_CODE && adminUrl) {
  const { default: pg } = await import("pg");
  consoleConfig = { pool: new pg.Pool({ connectionString: adminUrl, max: 3 }), secret: process.env.CONSOLE_SECRET, accessCode: process.env.CONSOLE_ACCESS_CODE };
  if (process.env.CONSOLE_OWNER_EMAIL) await ensureConsoleOwner(consoleConfig.pool, process.env.CONSOLE_OWNER_EMAIL);
}
const consoleDist = process.env.CONSOLE_DIST ?? fileURLToPath(new URL("../../console/dist", import.meta.url));

const webDist = process.env.WEB_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url));
// Deployed (staging or production), one server hosts both the web app and the API under /api.
// In local development Vite serves the web app, so the API stays at the root.
const deployed = ["production", "staging"].includes(process.env.NODE_ENV ?? "");
const serveWeb = existsSync(`${webDist}/index.html`) && (process.env.SERVE_WEB === "true" || (deployed && process.env.SERVE_WEB !== "false"));
const app = buildApp({
  pool, authenticate, gateway, research, notify, devSignIn: createDevSignIn(authConfig),
  accessCode: process.env.STAGING_ACCESS_CODE || undefined,
  resetDemo: staging && adminUrl ? async () => { await seedDemo(adminUrl, new Date(), { reset: true }); await installStagingProfiles(adminUrl); await fillSeededProposals(); } : undefined,
  prefix: serveWeb ? "/api" : "", webDist: serveWeb ? webDist : undefined,
  crm: crmDeps ? { deps: crmDeps, publicUrl, testData: staging } : undefined,
  capture: captureDeps,
  console: consoleConfig, consoleDist: serveWeb ? consoleDist : undefined,
  orgs: process.env.SANDBOX_ADMIN_EMAIL
    ? [{ id: "demo", name: "Demo Co" }, { id: "sandbox", name: process.env.SANDBOX_COMPANY_NAME ?? "Sandbox" }] : undefined,
});
/** Demo proposal versions are written as the rep would have sent them, using the same code as a real send. */
async function fillSeededProposals() {
  if (!adminUrl) return;
  const { default: pg } = await import("pg");
  const admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
  try { await materializeSeededVersions(pool, admin); } finally { await admin.end(); }
}
await fillSeededProposals().catch((e) => console.error("Could not fill demo proposals", e));
await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
