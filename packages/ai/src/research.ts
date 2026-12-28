import { audit, type Db, type RequestContext } from "@verity/db";
import type { GatewayConfig } from "./types.js";

/** Minimal shape of an Anthropic response that used the web search server tool. */
interface ResearchResponse {
  content: Array<{
    type: string; text?: string;
    /** Web search cites a URL. A fetched page is cited by its position among the fetched pages. */
    citations?: Array<{ type: string; url?: string; title?: string; document_index?: number; document_title?: string | null; cited_text?: string }>;
    content?: unknown;
  }>;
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

export type ResearchFocus = "company" | "people" | "signals";

/** What the seller offers, so research looks for the things that matter to this sale. */
export interface SellingContext { profile: string; pitch: string | null; buyers: string[]; signals: string[] }

const RULES = [
  "Only state what the sources say, one fact per sentence. If something isn't found, write 'Not found'. Never guess revenue, names or titles.",
  "Give the date of anything that could have changed, and prefer sources from the last 18 months.",
  "Do not include personal information beyond names, titles and public professional statements.",
];
const ASK: Record<ResearchFocus, string[]> = {
  company: [
    "You research a company for a B2B sales account plan. Read the company's own website first, then search for annual reports, earnings calls, press releases and reputable news.",
    "Start with one line: 'Company name: ' and the name the company uses. Then write a brief with these headings: Company facts (size, revenue, locations, what they sell); Business units (name each one and what it does); Strategy and stated goals (quote leaders where possible); Recent changes (leadership, acquisitions, funding, restructuring); Risks and pressures.",
  ],
  people: [
    "You find the people a B2B seller should know at a company. Use web search: the company's leadership page, press releases, conference speaker pages, bylined articles, and public LinkedIn results that appear in search.",
    "Write these headings: Executives (the leaders whose area this sale touches); Likely owners of the problem (people with the target titles or close to them); Recent joiners and leavers; What they've said publicly about the topic. Give each person's name, current title and the source. Leave out anyone you can't confirm still works there.",
  ],
  signals: [
    "You look for evidence that a company needs what a seller offers. Use web search: job posts, engineering blogs, conference talks, case studies, partner announcements, tenders and filings.",
    "Work through the seller's list of signals one at a time. For each, write the signal, then what you found, saying which business unit it concerns when the source does. Also report anything that points the other way, such as a competing product already in place. Finish with Technology in use.",
  ],
};

/**
 * Researches a company on the public web with Claude's web search tool. The model's cited sentences are kept with
 * numbered source links, so every researched fact in the plan traces to a URL. Logged and audited like every AI call.
 */
export async function researchCompany(
  client: ResearchClient, config: GatewayConfig & { webSearchUsdPerSearch: number; maxSearches?: number },
  db: Db, ctx: RequestContext, company: { name: string; website: string | null },
  focus: ResearchFocus = "company", selling: SellingContext | null = null,
): Promise<CompanyResearch> {
  const messages: Array<{ role: "user" | "assistant"; content: unknown }> = [{
    role: "user",
    content: [
      `Research ${company.name}${company.website ? ` (website: https://${company.website.replace(/^https?:\/\//, "")})` : ""} for an account plan.`,
      ...(selling ? [`The seller offers: ${selling.profile}. ${selling.pitch ?? ""}`] : []),
      ...(selling && focus === "people" ? [`Target titles: ${selling.buyers.join("; ")}`] : []),
      ...(selling && focus === "signals" ? [`Signals to look for:\n${selling.signals.map((x) => `- ${x}`).join("\n")}`] : []),
    ].join("\n\n"),
  }];
  const started = Date.now();
  let res: ResearchResponse | null = null;
  let inTok = 0, outTok = 0, searches = 0;
  const blocks: ResearchResponse["content"] = [];
  try {
    // A long research turn can pause; continue it by sending the paused message back (up to 3 times).
    for (let i = 0; i < 4; i++) {
      res = await client.messages.create({
        model: config.model, max_tokens: 16000, system: [...ASK[focus], ...RULES].join("\n"), messages,
        tools: [
          { type: "web_search_20250305", name: "web_search", max_uses: config.maxSearches ?? 8 },
          // Reads the company's own pages, starting from the address the rep typed. Can't open LinkedIn, which blocks automated readers.
          { type: "web_fetch_20250910", name: "web_fetch", max_uses: 5, max_content_tokens: 20000, citations: { enabled: true } },
        ],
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
  // Pages Claude opened, in order: a citation to one carries its position and title, not its address.
  const pages = blocks.filter((b) => b.type === "web_fetch_tool_result").map((b) => b.content as { type?: string; url?: string; content?: { title?: string | null } } | undefined)
    .filter((c) => c?.type === "web_fetch_result" && !!c.url).map((c) => ({ url: c!.url!, title: c!.content?.title ?? null }));
  type Cite = NonNullable<ResearchResponse["content"][number]["citations"]>[number];
  const cited = (c: Cite) => {
    if (c.url) return { url: c.url, title: c.title ?? c.url };
    const named = c.document_title ? pages.filter((p) => p.title === c.document_title) : [];
    const page = named.length === 1 ? named[0] : pages[c.document_index ?? -1];
    return page ? { url: page.url, title: page.title ?? page.url } : null;
  };
  let notes = "";
  for (const b of blocks) {
    if (b.type !== "text" || !b.text) continue;
    notes += b.text;
    const refs = [...new Set((b.citations ?? []).map(cited).filter((c) => c !== null).map((c) => numberFor(c.url, c.title)))];
    if (refs.length) notes += ` ${refs.map((n) => `[${n}]`).join("")}`;
  }
  const aiCallId = await logCall(db, ctx, config, { status: "ok", inTok, outTok, searches, latency: Date.now() - started, sources });
  await audit(db, ctx, { actorType: "ai", action: "ai.research_company", entityType: "ai_call", entityId: aiCallId, details: { company: company.name, focus, sources: sources.length, searches } });
  return { notes: notes.trim(), sources, aiCallId };
}

async function logCall(
  db: Db, ctx: RequestContext, config: GatewayConfig & { webSearchUsdPerSearch: number },
  r: { status: string; error?: string; inTok: number; outTok: number; searches: number; latency: number; sources: { url: string }[] },
): Promise<string> {
  const cost = (r.inTok * config.inputUsdPerMTok + r.outTok * config.outputUsdPerMTok) / 1_000_000 + r.searches * config.webSearchUsdPerSearch;
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO ai_calls (tenant_id, user_id, prompt_id, prompt_version, model, source_refs, input_tokens, output_tokens, cost_usd, latency_ms, status, error)
     VALUES ($1,$2,'research_company',2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [ctx.tenantId, ctx.userId, config.model, JSON.stringify(r.sources.map((s) => s.url)), r.inTok, r.outTok, cost, r.latency, r.status, r.error ?? null],
  );
  return rows[0]!.id;
}
