import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { createPool, withContext } from "@verity/db";
import { AiGateway, OutputError, PermissionError, extractAndStoreEvidence, type ModelClient, type ExtractEvidenceInput } from "../src/index.js";
import { APP_URL } from "../../db/test/env.js";
import { seed, type Seed } from "../../db/test/seed.js";

let pool: pg.Pool;
let s: Seed;
beforeAll(async () => { s = await seed(); pool = createPool(APP_URL); });
afterAll(async () => pool.end());

const fakeClient = (reply: string): ModelClient & { calls: number } => {
  const c = {
    calls: 0,
    messages: {
      create: async () => {
        c.calls++;
        return { content: [{ type: "text", text: reply }], usage: { input_tokens: 2000, output_tokens: 500 } };
      },
    },
  };
  return c;
};
const config = { model: "test-model", inputUsdPerMTok: 3, outputUsdPerMTok: 15 };

const input: ExtractEvidenceInput = {
  dealName: "Rep1 deal",
  sourceRef: "call:discovery-1",
  repEntries: { why_change: "Fuel costs up 20%" },
  lines: [
    { at: "12:41", speaker: "Dana Ortiz", side: "buyer", text: "We lose about 40 hours a week re-routing trucks by hand." },
    { at: "13:05", speaker: "Jordan Reyes", side: "seller", text: "Our customers usually cut fuel costs 20%." },
  ],
};

describe("AI gateway", () => {
  it("refuses to send data from a deal the user can't see, and never calls the model", async () => {
    const client = fakeClient("{}");
    const gw = new AiGateway(client, config);
    const ctx = { tenantId: s.tenantA, userId: s.users.rep2 };
    await expect(withContext(pool, ctx, (db) => extractAndStoreEvidence(gw, db, ctx, s.deals.rep1, input))).rejects.toThrow(PermissionError);
    expect(client.calls).toBe(0);
  });

  it("stores only quotes that really appear in buyer lines, with provenance and cost", async () => {
    const reply = JSON.stringify({
      evidence: [
        { questionKey: "why_change", status: "verified", quote: "We lose about 40 hours a week re-routing trucks by hand.", speaker: "Dana Ortiz", at: "12:41", summary: "Manual re-routing costs 40 hrs/week" },
        { questionKey: "why_change", status: "contradicted", quote: "fuel is not a concern for us", speaker: "Dana Ortiz", at: "12:41", summary: "Invented quote" },
        { questionKey: "worth", status: "verified", quote: "Our customers usually cut fuel costs 20%.", speaker: "Jordan Reyes", at: "13:05", summary: "Seller claim" },
      ],
    });
    const gw = new AiGateway(fakeClient(reply), config);
    const ctx = { tenantId: s.tenantA, userId: s.users.rep1 };
    const stored = await withContext(pool, ctx, (db) => extractAndStoreEvidence(gw, db, ctx, s.deals.rep1, input));
    expect(stored).toBe(1);

    const row = await withContext(pool, ctx, async (db) =>
      (await db.query("SELECT e.source_ref, e.speaker, e.created_by, a.cost_usd, a.prompt_version FROM evidence e JOIN ai_calls a ON a.id = e.ai_call_id WHERE e.deal_id = $1 AND e.created_by = 'ai'", [s.deals.rep1])).rows[0],
    );
    expect(row).toMatchObject({ source_ref: "call:discovery-1@12:41", speaker: "Dana Ortiz", created_by: "ai", prompt_version: 1 });
    expect(Number(row.cost_usd)).toBeCloseTo(0.0135, 6); // 2000 in at $3/M + 500 out at $15/M
  });

  it("rejects model output that doesn't match the schema, and the failure is still logged", async () => {
    const gw = new AiGateway(fakeClient("Sure! Here are some thoughts..."), config, pool);
    const ctx = { tenantId: s.tenantA, userId: s.users.rep1 };
    await expect(withContext(pool, ctx, (db) => extractAndStoreEvidence(gw, db, ctx, s.deals.rep1, input))).rejects.toThrow(OutputError);
    const errors = await withContext(pool, ctx, async (db) => (await db.query("SELECT id FROM ai_calls WHERE status = 'error'")).rowCount);
    expect(errors).toBe(1);
  });

  it("logs blocked requests even though the request fails", async () => {
    const gw = new AiGateway(fakeClient("{}"), config, pool);
    const ctx = { tenantId: s.tenantA, userId: s.users.rep2 };
    await expect(withContext(pool, ctx, (db) => extractAndStoreEvidence(gw, db, ctx, s.deals.rep1, input))).rejects.toThrow(PermissionError);
    const rejected = await withContext(pool, ctx, async (db) => (await db.query("SELECT id FROM ai_calls WHERE status = 'rejected'")).rowCount);
    expect(rejected).toBe(1);
  });
});
