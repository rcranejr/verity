import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPool } from "@verity/db";
import { buildApp } from "../src/app.js";
import { AuthError } from "../src/auth.js";
import { APP_URL } from "../../../packages/db/test/env.js";

const dist = mkdtempSync(join(tmpdir(), "verity-web-"));
writeFileSync(join(dist, "index.html"), "<!doctype html><title>Selverity</title>");
const pool = createPool(APP_URL);
const app = buildApp({
  pool, prefix: "/api", webDist: dist, accessCode: "correct horse",
  authenticate: async () => { throw new AuthError("No such user"); },
  devSignIn: async () => "token",
});
beforeAll(() => app.ready());
afterAll(async () => { await app.close(); await pool.end(); });

describe("one deployable unit", () => {
  it("serves the API under /api and the web app everywhere else", async () => {
    expect((await app.inject({ url: "/api/health" })).json()).toMatchObject({ ok: true });
    const page = await app.inject({ url: "/forecast" });
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.body).toContain("<title>Selverity</title>");
    expect((await app.inject({ url: "/api/no-such-thing" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/deals" })).statusCode).toBe(401);
  });
});

describe("staging access code", () => {
  it("tells the sign-in page a code is needed, and rejects sign-in without it", async () => {
    expect((await app.inject({ url: "/api/dev/config" })).json()).toEqual({ accessCodeRequired: true, canResetDemo: false, orgs: [{ id: "demo", name: "Demo Co" }] });
    const r = await app.inject({ method: "POST", url: "/api/dev/sign-in", payload: { email: "jordan@demo.verity", accessCode: "wrong" }, remoteAddress: "10.0.0.1" });
    expect(r.statusCode).toBe(403);
    // The right code gets past the gate (this test server has no users, so sign-in then fails normally).
    expect((await app.inject({ method: "POST", url: "/api/dev/sign-in", payload: { email: "jordan@demo.verity", accessCode: "correct horse" }, remoteAddress: "10.0.0.2" })).statusCode).toBe(401);
  });

  it("locks an address out after 10 wrong codes, even if the 11th is right", async () => {
    const tryCode = (accessCode: string) => app.inject({ method: "POST", url: "/api/dev/sign-in", payload: { email: "x@y.z", accessCode }, remoteAddress: "10.0.0.9" });
    for (let i = 0; i < 10; i++) expect((await tryCode(`guess-${i}`)).statusCode).toBe(403);
    expect((await tryCode("correct horse")).statusCode).toBe(429);
  });
});

describe("Claude API errors", () => {
  it("show Claude's reason instead of a generic error", async () => {
    const Anthropic = (await import("@anthropic-ai/sdk")).default;
    const a = buildApp({ pool, authenticate: async () => ({ tenantId: "t", userId: "u" }) });
    a.get("/boom", async () => { throw new Anthropic.APIError(400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }, undefined, new Headers()); });
    const r = await a.inject({ url: "/boom" });
    expect(r.statusCode).toBe(502);
    expect(r.json().error).toBe("Claude couldn't complete this (400): Your credit balance is too low to access the Anthropic API.");
    await a.close();
  });
});
