import { audit, type Db, type RequestContext } from "@verity/db";
import type { GatewayConfig } from "./types.js";

/** Minimal shape of an Anthropic response that used the web search server tool. */
interface ResearchResponse {
  content: Array<{ type: string; text?: string; citations?: Array<{ type: string; url?: string; title?: string; cited_text?: string }> }>;
  stop_reason?: string | null;
  usage: { input_tokens: number; output_tokens: number; server_tool_use?: { web_search_requests?: number } };
}
export interface ResearchClient {
  messages: { create(req: Record<string, unknown>): Promise<ResearchResponse> };
}

export interface CompanyResearch {
  notes: string;                              // research brief; every cited sentence is followed by [n]
  sources: { n: number; url: string; title: string }[];
  aiCallId: string;
}

const SYSTEM = [
  "You research a company for a B2B sales account plan. Use web search. Prefer the company's own website, annual reports, earnings calls, press releases, and reputable news.",
  "Write a brief with these headings: Company facts (size, revenue, locations, what they sell); Strategy and stated goals (quote leaders where possible); Recent changes (leadership, acquisitions, funding, hiring); Leadership and likely buyers (names and titles found publicly); Technology in use; Possible challenges we could help with.",
  "Only state what the sources say. If something isn't found, write 'Not found'. Never guess revenue, names or titles.",
  "Do not include personal information beyond names, titles and public professional statements.",
].join("\n");

/**
 * Researches a company on the public web with Claude's web search tool. The model's cited sentences are kept with
 * numbered source links, so every researched fact in the plan traces to a URL. Logged and audited like every AI call.
 */
export async function researchCompany(
  client: ResearchClient, config: GatewayConfig & { webSearchUsdPerSearch: number; maxSearches?: number },
  db: Db, ctx: RequestContext, company: { name: string; website: string | null },
): Promise<CompanyResearch> {
  const messages: Array<{ role: "user" | "assistant"; content: unknown }> = [{
    role: "user",
    content: `Research ${company.name}${company.website ? ` (website: ${company.website})` : ""} for an account plan.`,
  }];
  const started = Date.now();
  let res: ResearchResponse | null = null;
  let inTok = 0, outTok = 0, searches = 0;
  const blocks: ResearchResponse["content"] = [];
  try {
    // A long research turn can pause; continue it by sending the paused message back (up to 3 times).
    for (let i = 0; i < 4; i++) {
      res = await client.messages.create({
        model: config.model, max_tokens: 4000, system: SYSTEM, messages,
        tools: [{ type: "web_search_20250305", name: "web_search", max_uses: config.maxSearches ?? 8 }],
      });
      inTok += res.usage.input_tokens; outTok += res.usage.output_tokens; searches += res.usage.server_tool_use?.web_search_requests ?? 0;
      blocks.push(...res.content);
      if (res.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: res.content });
    }
  } catch (err) {
    await logCall(db, ctx, config, { status: "error", error: (err as Error).message, inTok, outTok, searches, latency: Date.now() - started, sources: [] });
    throw err;
  }

  const sources: CompanyResearch["sources"] = [];
  const numberFor = (url: string, title: string) => {
    let s = sources.find((x) => x.url === url);
    if (!s) { s = { n: sources.length + 1, url, title }; sources.push(s); }
    return s.n;
  };
  let notes = "";
  for (const b of blocks) {
    if (b.type !== "text" || !b.text) continue;
    notes += b.text;
    const refs = [...new Set((b.citations ?? []).filter((c) => c.url).map((c) => numberFor(c.url!, c.title ?? c.url!)))];
    if (refs.length) notes += ` ${refs.map((n) => `[${n}]`).join("")}`;
  }
  const aiCallId = await logCall(db, ctx, config, { status: "ok", inTok, outTok, searches, latency: Date.now() - started, sources });
  await audit(db, ctx, { actorType: "ai", action: "ai.research_company", entityType: "ai_call", entityId: aiCallId, details: { company: company.name, sources: sources.length, searches } });
  return { notes: notes.trim(), sources, aiCallId };
}

async function logCall(
  db: Db, ctx: RequestContext, config: GatewayConfig & { webSearchUsdPerSearch: number },
  r: { status: string; error?: string; inTok: number; outTok: number; searches: number; latency: number; sources: { url: string }[] },
): Promise<string> {
  const cost = (r.inTok * config.inputUsdPerMTok + r.outTok * config.outputUsdPerMTok) / 1_000_000 + r.searches * config.webSearchUsdPerSearch;
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO ai_calls (tenant_id, user_id, prompt_id, prompt_version, model, source_refs, input_tokens, output_tokens, cost_usd, latency_ms, status, error)
     VALUES ($1,$2,'research_company',1,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [ctx.tenantId, ctx.userId, config.model, JSON.stringify(r.sources.map((s) => s.url)), r.inTok, r.outTok, cost, r.latency, r.status, r.error ?? null],
  );
  return rows[0]!.id;
}
