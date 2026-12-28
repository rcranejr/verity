import { describe, expect, it } from "vitest";
import { classify, inherit, personalityWarnings, resolve, type VNode, type VTrait } from "../src/personality.js";

const node = (id: string, parentId: string | null, name: string, level: VNode["level"], synonyms: string[]): VNode =>
  ({ id, parentId, key: id, name, level, naics: [], synonyms, sizeUnit: "trucks", norms: { cycleMonths: [4, 6], pilot: "usual" }, status: "published" });
const nodes = [node("t", null, "Transportation", "sector", ["logistics"]), node("tr", "t", "Trucking", "vertical", ["trucking", "carrier"]),
  node("rc", "tr", "Regional carrier", "sub", ["regional carrier"]), node("law", null, "Legal", "vertical", ["law firm"])];
const trait = (id: string, nodeId: string, key: string, kind: VTrait["kind"], text: string, rule: VTrait["rule"] = {}, minSize: number | null = null): VTrait =>
  ({ id, nodeId, key, kind, term: key, text, strength: "usual", minSize, maxSize: null, rule, source: null, origin: "base", status: "accepted" });
const traits = [
  trait("a", "tr", "role.it", "role", "IT reviews dispatch", { match: "\\bCIO\\b|IT" }, 300),
  trait("b", "tr", "step.pilot", "step", "A pilot first", { match: "pilot" }),
  trait("c", "tr", "calendar.peak", "calendar", "Peak season (Oct–Dec): no rollouts", { type: "blackout", months: [10, 11, 12] }),
  trait("d", "rc", "step.pilot", "step", "A pilot on one region", { match: "pilot" }),
];

describe("account personality", () => {
  it("places an account in the most specific vertical the clues point to", () => {
    const c = classify({ name: "Ridge Freight", industry: "Regional carrier", website: null, text: "" }, nodes);
    expect(c.nodeId).toBe("rc");
    expect(c.confidence).toBeGreaterThan(60);
    expect(classify({ name: "Unknown Co", industry: null, website: null, text: "" }, nodes).nodeId).toBeNull();
  });

  it("a lower level's trait replaces its parent's, and size limits apply", () => {
    const inh = inherit("rc", nodes, traits);
    expect(inh.traits.find((t) => t.key === "step.pilot")!.text).toBe("A pilot on one region");
    const small = resolve(inh.traits, { accountName: "X", size: 100, stakeholders: [], steps: [], signals: [], states: new Map() });
    expect(small.some((t) => t.key === "role.it")).toBe(false);
  });

  it("checks each trait against the evidence: met people confirm roles, plan steps confirm steps, reps can overrule", () => {
    const inh = inherit("rc", nodes, traits);
    const r = resolve(inh.traits, { accountName: "X", size: 800, stakeholders: [{ name: "Kim", title: "CIO", contacted: false, role: null }], steps: ["Pilot at two depots"], signals: [],
      states: new Map([["c", { state: "different" as const, note: "Their peak is spring" }]]) });
    expect(r.find((t) => t.key === "role.it")!.state).toBe("unknown");
    expect(r.find((t) => t.key === "step.pilot")!.state).toBe("confirmed");
    expect(r.find((t) => t.key === "calendar.peak")!.state).toBe("different");
    expect(personalityWarnings(r, inh.norms, "Regional carrier", { closeDate: "2027-11-20", startedAt: new Date("2027-10-01") }).map((w) => w.kind)).toEqual(["cycle"]);
  });
});

describe("classifying from research", () => {
  const node = (key: string, name: string, synonyms: string[]) => ({ id: key, parentId: null, key, name, level: "vertical", naics: [], synonyms, sizeUnit: null, norms: {}, status: "published" }) as unknown as VNode;
  const nodes = [node("legal", "Legal", ["legal", "law firm", "attorneys"])];
  const account = { name: "Omterra", industry: null, website: "omterra.com" };
  it("one passing word doesn't decide the industry, two different ones do", () => {
    expect(classify({ ...account, text: "Its legal name is Siemens Energy AG" }, nodes).nodeId).toBeNull();
    expect(classify({ ...account, text: "A law firm with 300 attorneys" }, nodes).nodeId).toBe("legal");
  });
});
