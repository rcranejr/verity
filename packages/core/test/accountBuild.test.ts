import { describe, expect, it } from "vitest";
import { combineResearch, inferMotion, nameFromDomain, quotedIn, scoreFit, SELL_TEMPLATES, settle, type FitReason } from "../src/index.js";

const product = { signals: [{ id: "a", text: "A", weight: 1 }, { id: "b", text: "B", weight: 3 }, { id: "c", text: "C", weight: 2 }], typicalDeal: 100000, active: true };
const why = (id: string): FitReason => ({ signalId: id, quote: `about ${id}`, url: null, title: null });

describe("fit", () => {
  it("is strong only with two different signals and 4 points", () => {
    expect(scoreFit(product, [why("b")], null)).toEqual({ fit: "possible", points: 3, found: 1, of: 3 });
    expect(scoreFit(product, [why("b"), why("b")], null).fit).toBe("possible"); // the same signal twice is still one
    expect(scoreFit(product, [why("a"), why("c")], null)).toMatchObject({ fit: "possible", points: 3 });
    expect(scoreFit(product, [why("a"), why("b")], null)).toMatchObject({ fit: "strong", points: 4 });
    expect(scoreFit(product, ["a", "b"].map((id) => ({ ...why(id), quote: "One sentence." })), null).fit).toBe("possible"); // one sentence can't be two proofs
    expect(scoreFit(product, [why("gone")], null).fit).toBe("unknown"); // a signal since removed from the product
  });
  it("a rule-out wins over any signal", () => {
    const misfit = { quote: "q", url: null, title: null };
    expect(scoreFit(product, [why("b"), why("c")], misfit).fit).toBe("weak");
    expect(settle(product, [why("b"), why("c")], misfit, false)).toEqual({ status: "not_fit", amount: 0 });
  });
  it("sizes an open cell from the typical deal, never twice under a bundle and never guessed", () => {
    expect(settle(product, [why("b")], null, false)).toEqual({ status: "open", amount: 100000 });
    expect(settle(product, [why("b")], null, true)).toEqual({ status: "open", amount: 0 });
    expect(settle({ ...product, typicalDeal: null }, [why("b")], null, false)).toEqual({ status: "open", amount: 0 });
    expect(settle(product, [], null, false)).toEqual({ status: "unknown", amount: 0 });
    expect(settle({ ...product, active: false }, [why("b")], null, false).status).toBe("unknown");
  });
});

describe("research", () => {
  it("accepts a quote only when it's in the text, whatever the case, punctuation or source marks", () => {
    const text = "The grid unit is hiring an ontologist [2] to connect asset data, it said.";
    expect(quotedIn("Hiring an ontologist to connect asset data", text)).toBe(true);
    expect(quotedIn("hiring three ontologists to connect asset data", text)).toBe(false);
    expect(quotedIn("asset data", text)).toBe(false); // too short to prove anything
    expect(quotedIn("he grid unit is hiring", text)).toBe(false); // not on a word boundary
  });
  it("numbers sources once across passes and drops marks with no source", () => {
    const r = combineResearch([
      { focus: "Company", notes: "Fact one. [1]", sources: [{ n: 1, url: "https://a.example", title: "A" }] },
      { focus: "People", notes: "Fact two. [1] Fact three. [2][9]", sources: [{ n: 1, url: "https://b.example", title: "B" }, { n: 2, url: "https://a.example", title: "A" }] },
    ]);
    expect(r.sources.map((s) => [s.n, s.url])).toEqual([[1, "https://a.example"], [2, "https://b.example"]]);
    expect(r.notes).toBe("## Company\nFact one. [1]\n\n## People\nFact two. [2] Fact three. [1]");
  });
  it("reads a name from a web address", () => {
    expect(nameFromDomain("siemens-energy.com")).toBe("Siemens Energy");
    expect(nameFromDomain("tesco.co.uk")).toBe("Tesco");
    expect(nameFromDomain("shop.acme.com")).toBe("Acme");
  });
});

it("works out win or expand", () => {
  expect(inferMotion({ wonDeals: 0, owned: 0, isCustomer: false })).toBe("win");
  expect(inferMotion({ wonDeals: 0, owned: 1, isCustomer: false })).toBe("expand");
});

describe("the Graphwise profile", () => {
  const p = SELL_TEMPLATES.graphwise!;
  it("can score every product, points only at products it has, and doesn't invent prices", () => {
    const keys = p.products.map((x) => x.key);
    expect(new Set(keys).size).toBe(6);
    for (const x of p.products) {
      expect(scoreFit(x, x.signals.map((s) => why(s.id)), null).fit).toBe("strong");
      expect(x.includedIn.every((k) => keys.includes(k) && k !== x.key)).toBe(true);
      expect(x.buyers.length && x.questions.length && x.proof.length).toBeTruthy();
      expect(x.proof.every((y) => y.url?.startsWith("https://graphwise.ai/"))).toBe(true);
      expect(x.typicalDeal).toBeNull();
    }
  });
});
