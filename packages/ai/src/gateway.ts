import type pg from "pg";
import { audit, withContext, type Db, type RequestContext } from "@verity/db";
import type { GatewayConfig, ModelClient, Photo, PromptDef, SourceRef } from "./types.js";

export class PermissionError extends Error {}
export class OutputError extends Error {}

export interface RunResult<O> {
  output: O;
  aiCallId: string;
}

/**
 * The single path for every Claude call in Selverity.
 * 1. Checks the user may see every source before anything is sent to the model.
 * 2. Uses a versioned prompt.
 * 3. Validates the model's output against a schema.
 * 4. Logs prompt version, sources, tokens, cost and latency, and writes an audit entry.
 */
export class AiGateway {
  /**
   * @param logPool Optional separate pool used to record failed and rejected calls, so those records
   *   survive even when the request's own transaction rolls back.
   */
  constructor(private client: ModelClient, private config: GatewayConfig, private logPool?: pg.Pool) {}

  async run<I, O>(db: Db, ctx: RequestContext, prompt: PromptDef<I, O>, input: I, sources: SourceRef[], photo?: Photo): Promise<RunResult<O>> {
    const dealIds = [...new Set(sources.map((s) => s.dealId))];
    // Row-level security means this only returns deals the current user may see.
    const visible = new Set(
      (await db.query<{ id: string }>("SELECT id FROM deals WHERE id = ANY($1::uuid[])", [dealIds])).rows.map((r) => r.id),
    );
    const blocked = dealIds.filter((id) => !visible.has(id));
    if (blocked.length > 0) {
      await this.log(db, ctx, prompt, sources, { status: "rejected", error: `No access to ${blocked.length} source deal(s)` });
      throw new PermissionError("You don't have access to some of the data this request needs.");
    }

    const started = Date.now();
    let res;
    try {
      res = await this.client.messages.create({
        model: this.config.model,
        max_tokens: prompt.maxTokens,
        system: prompt.system,
        messages: [{ role: "user", content: photo ? [{ type: "image", source: { type: "base64", media_type: photo.type, data: photo.data } }, { type: "text", text: prompt.render(input) }] : prompt.render(input) }],
      });
    } catch (err) {
      await this.log(db, ctx, prompt, sources, { status: "error", error: (err as Error).message, latencyMs: Date.now() - started });
      throw err;
    }
    const latencyMs = Date.now() - started;
    const usage = res.usage;
    const text = res.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("");

    const parsed = prompt.output.safeParse(extractJson(text));
    if (!parsed.success) {
      // Record which fields failed (paths only, never content) so a format problem can be fixed quickly.
      const fields = parsed.error.issues.slice(0, 5).map((i) => i.path.join(".") || "(whole reply)").join(", ");
      await this.log(db, ctx, prompt, sources, { status: "error", error: `Output failed validation: ${fields}`, usage, latencyMs });
      throw new OutputError(`Model output did not match ${prompt.id} v${prompt.version}`);
    }
    const aiCallId = await this.log(db, ctx, prompt, sources, { status: "ok", usage, latencyMs });
    await audit(db, ctx, {
      actorType: "ai", action: `ai.${prompt.id}`, entityType: "ai_call", entityId: aiCallId,
      details: { promptVersion: prompt.version, sources: sources.map((s) => s.ref) },
    });
    return { output: parsed.data, aiCallId };
  }

  private async log(
    db: Db, ctx: RequestContext, prompt: PromptDef<unknown, unknown>, sources: SourceRef[],
    r: { status: "ok" | "error" | "rejected"; error?: string; usage?: { input_tokens: number; output_tokens: number }; latencyMs?: number },
  ): Promise<string> {
    if (r.status !== "ok" && this.logPool) {
      return withContext(this.logPool, ctx, (logDb) => this.insertLog(logDb, ctx, prompt, sources, r));
    }
    return this.insertLog(db, ctx, prompt, sources, r);
  }

  private async insertLog(
    db: Db, ctx: RequestContext, prompt: PromptDef<unknown, unknown>, sources: SourceRef[],
    r: { status: "ok" | "error" | "rejected"; error?: string; usage?: { input_tokens: number; output_tokens: number }; latencyMs?: number },
  ): Promise<string> {
    const cost = r.usage
      ? (r.usage.input_tokens * this.config.inputUsdPerMTok + r.usage.output_tokens * this.config.outputUsdPerMTok) / 1_000_000
      : null;
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO ai_calls (tenant_id, user_id, prompt_id, prompt_version, model, source_refs, input_tokens, output_tokens, cost_usd, latency_ms, status, error)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [
        ctx.tenantId, ctx.userId, prompt.id, prompt.version, this.config.model, JSON.stringify(sources),
        r.usage?.input_tokens ?? null, r.usage?.output_tokens ?? null, cost, r.latencyMs ?? null, r.status, r.error ?? null,
      ],
    );
    return rows[0]!.id;
  }
}

/** Accepts plain JSON or JSON inside a fenced code block. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = (fenced ? fenced[1]! : text).trim();
  try {
    return JSON.parse(raw);
  } catch {
    // A sentence before or after the JSON: take the outermost object.
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { return JSON.parse(raw.slice(start, end + 1)); } catch { /* fall through */ }
    }
    return undefined;
  }
}
