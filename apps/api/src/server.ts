import { createPool } from "@verity/db";
import { buildApp } from "./app.js";
import { createAuthenticator } from "./auth.js";

const required = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};

const pool = createPool(required("DATABASE_URL"));
const authenticate = createAuthenticator(
  {
    issuer: process.env.AUTH_ISSUER || undefined,
    audience: process.env.AUTH_AUDIENCE ?? "verity-api",
    jwksUrl: process.env.AUTH_JWKS_URL || undefined,
    devSecret: process.env.AUTH_DEV_SECRET || undefined,
  },
  pool,
);
const app = buildApp({ pool, authenticate });
await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
