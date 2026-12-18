import Anthropic from "@anthropic-ai/sdk";
import { createPool } from "@verity/db";
import { AiGateway } from "@verity/ai";
import { buildApp } from "./app.js";
import { createAuthenticator, createDevSignIn } from "./auth.js";

const required = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};

const pool = createPool(required("DATABASE_URL"));
const authConfig = {
  issuer: process.env.AUTH_ISSUER || (process.env.AUTH_DEV_SECRET ? "verity-dev" : undefined),
  audience: process.env.AUTH_AUDIENCE ?? "verity-api",
  jwksUrl: process.env.AUTH_JWKS_URL || undefined,
  devSecret: process.env.AUTH_DEV_SECRET || undefined,
};
const authenticate = createAuthenticator(authConfig, pool);
const gateway = process.env.ANTHROPIC_API_KEY
  ? new AiGateway(
      new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }),
      {
        model: process.env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5",
        inputUsdPerMTok: Number(process.env.ANTHROPIC_INPUT_USD_PER_MTOK ?? 0),
        outputUsdPerMTok: Number(process.env.ANTHROPIC_OUTPUT_USD_PER_MTOK ?? 0),
      },
      pool,
    )
  : undefined;
const app = buildApp({ pool, authenticate, gateway, devSignIn: createDevSignIn(authConfig) });
await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
