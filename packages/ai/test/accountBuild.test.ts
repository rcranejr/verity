import { describe, expect, it } from "vitest";
import { SELL_TEMPLATES } from "@verity/core";
import { assessWhiteSpaceV1, groundCells, researchCompany, type AssessInput } from "../src/index.js";

const input: AssessInput = {
  accountName: "Acme", profile: SELL_TEMPLATES.graphwise!, units: [],
  notes: "Grid is hiring an ontologist to model asset data. [1] Acme has standardized on OtherGraph for GraphRAG work. [2]",
  sources: [{ n: 1, url: "https://acme.example/jobs", title: "Jobs" }, { n: 2, url: "https://news.example", title: "News" }],
  evidence: [{ id: "e1", speaker: "Dana", text: "Honestly nobody trusts what the assistant tells them." }],
};
const run = (cells: unknown[]) => groundCells(input, assessWhiteSpaceV1.output.parse({ units: [{ name: "Grid" }], cells }));

describe("matching what we sell", () => {
  it("keeps quotes that are really there, with their source", () => {
    const r = run([{ unit: "Grid", product: "graph_ai_suite", signals: [
      { signal: "graph_ai_suite-4", quote: "hiring an ontologist to model asset data", sourceN: "[1]" },
      { signal: "graph_ai_suite-2", quote: "nobody trusts what the assistant tells them", evidenceId: "e1" }] }]);
    expect(r.cells[0]!.reasons).toEqual([
      { signalId: "graph_ai_suite-4", quote: "hiring an ontologist to model asset data", url: "https://acme.example/jobs", title: "Jobs" },
      { signalId: "graph_ai_suite-2", quote: "nobody trusts what the assistant tells them", url: null, title: "Dana, on a call or in writing" }]);
  });
  it("drops invented quotes, signals and products", () => {
    const quote = "hiring an ontologist to model asset data";
    expect(run([
      { unit: "Grid", product: "graphdb", signals: [{ signal: "graphdb-1", quote: "our engineers write SPARQL every day", sourceN: 1 }] },
      { unit: "Grid", product: "data_suite", signals: [{ signal: "made-up", quote, sourceN: 1 }] },
      { unit: "Grid", product: "time_machine", signals: [{ signal: "graphdb-1", quote, sourceN: 1 }] },
    ]).cells).toEqual([]);
  });
  it("takes a rule-out only with a quote, and only where the product has one", () => {
    const misfit = { quote: "standardized on OtherGraph for GraphRAG work", sourceN: 2 };
    const r = run([{ unit: "Grid", product: "graph_ai_suite", signals: [], misfit }, { unit: "Grid", product: "data_suite", signals: [], misfit }]);
    expect(r.cells.map((c) => [c.productKey, c.misfit?.url])).toEqual([["graph_ai_suite", "https://news.example"]]);
  });
});

describe("research", () => {
  const db = { query: async () => ({ rows: [{ id: "call" }], rowCount: 1 }) } as never;
  const ctx = { tenantId: "t", userId: "u" } as never;
  it("links a fetched page to its address, and looks for the seller's signals", async () => {
    const seen: Record<string, unknown>[] = [];
    const client = { messages: { create: async (req: Record<string, unknown>) => { seen.push(req); return { stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: [
      { type: "web_fetch_tool_result", content: { type: "web_fetch_tool_error", error_code: "url_not_accessible" } },
      { type: "web_fetch_tool_result", content: { type: "web_fetch_result", url: "https://acme.example/about", content: { title: "About Acme" } } },
      { type: "text", text: "Acme runs the grid.", citations: [{ type: "char_location", document_index: 0, document_title: "About Acme" }] },
      { type: "text", text: " It is hiring.", citations: [{ type: "web_search_result_location", url: "https://jobs.example", title: "Jobs" }] },
      { type: "text", text: " Nothing else." },
    ] }; } } };
    const r = await researchCompany(client, { model: "m", inputUsdPerMTok: 0, outputUsdPerMTok: 0, webSearchUsdPerSearch: 0 }, db, ctx, { name: "Acme", website: "acme.example" }, "signals",
      { profile: "Graphwise", pitch: "Graphs", buyers: ["CDO"], signals: ["Hiring ontologists"] });
    expect(r.notes).toBe("Acme runs the grid. [1] It is hiring. [2] Nothing else.");
    expect(r.sources).toEqual([{ n: 1, url: "https://acme.example/about", title: "About Acme" }, { n: 2, url: "https://jobs.example", title: "Jobs" }]);
    expect(JSON.stringify(seen[0]!.messages)).toContain("- Hiring ontologists");
  });
});
