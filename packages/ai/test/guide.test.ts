import { describe, expect, it } from "vitest";
import { chooseBetsV1, groundBets, groundLearned, groundPeople, unsourcedNumbers, type BetsInput } from "../src/index.js";

const input: BetsInput = {
  accountName: "Acme", seller: "Graphwise", pitch: "Graphs", motion: "win", owned: [], fits: [], taken: ["Finance"],
  notes: "The Grid unit is hiring an ontologist to connect asset data. [1] The turbine team already runs a rival graph database. [2]",
  sources: [{ n: 1, url: "https://acme.example/jobs", title: "Jobs" }, { n: 2, url: "https://news.example", title: "News" }], evidence: [],
  profile: { id: "p", name: "Graphwise", pitch: "", products: [{ id: "1", key: "graphdb", name: "GraphDB", active: true, signals: [], misfits: [], about: "" }] } as unknown as BetsInput["profile"],
};
const real = { text: "They're hiring", quote: "hiring an ontologist to connect asset data", sourceN: 1 }, fake = { text: "They have budget", quote: "a budget of ten million for graph software", sourceN: 1 };

describe("bets from Claude", () => {
  it("keeps only what rests on a sentence in the research", () => {
    const out = chooseBetsV1.output.parse({ bets: [
      { unit: "Grid", product: "graphdb", bet: "Could help.", whyNow: fake, for: [real, fake], against: [{ text: "Rival in place", quote: "already runs a rival graph database", sourceN: 2, blocks: true }] },
      { unit: "Sales", product: "made_up", bet: "Guess.", whyNow: null, for: [fake], against: [] },
      { unit: "finance", product: null, bet: "Again.", whyNow: null, for: [real], against: [] },
    ] });
    const bets = groundBets(input, out);
    expect(bets).toHaveLength(1);
    expect(bets[0]).toMatchObject({ unit: "Grid", productKey: "graphdb", whyNow: null, reasons: [{ url: "https://acme.example/jobs" }], against: [{ blocks: true, url: "https://news.example" }] });
  });
  it("drops findings it can't trace", () => {
    expect(groundLearned(input, { found: [real, fake], missing: ["Who pays", ""] } as Parameters<typeof groundLearned>[1])).toMatchObject({ found: [{ text: "They're hiring" }], missing: ["Who pays"] });
  });
  it("names only people we know of or who are in the notes", () => {
    const people = [{ name: "Ana Ruiz", title: "CDO", contacted: false }];
    const p = (name: string) => ({ name, title: null, why: "x" });
    const got = groundPeople({ people, notes: "Ben Okafor leads the Grid team." }, { people: [p("ana ruiz"), p("Ben Okafor"), p("Cara Made"), p("Ben")], opener: "", whyOpener: "", avoid: [], followUps: {} });
    expect(got.map((x) => [x.name, x.title])).toEqual([["Ana Ruiz", "CDO"], ["Ben Okafor", null]]);
  });
  it("flags numbers in a draft that nothing backs", () => {
    expect(unsourcedNumbers({ subject: "Your 210 apps", body: "Teams like yours save 35% and $1,200 a day on M365." }, ["More than 210 apps", "costs 1200 a day"])).toEqual(["35%"]);
  });
});
