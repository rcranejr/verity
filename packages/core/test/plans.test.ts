import { describe, expect, it } from "vitest";
import { FEATURE_KEYS, effectiveFeatures } from "../src/index.js";

describe("plans", () => {
  it("each plan turns on its features, and enterprise has everything", () => {
    expect(effectiveFeatures("starter")).toEqual(["deal_truth", "forecast", "crm_sync"]);
    expect(effectiveFeatures("enterprise")).toEqual(FEATURE_KEYS);
  });
  it("a per-customer switch beats the plan, but core features stay on", () => {
    expect(effectiveFeatures("starter", { proposals: true, forecast: false, deal_truth: false })).toEqual(["deal_truth", "crm_sync", "proposals"]);
  });
  it("an unknown plan gets the smallest plan", () => {
    expect(effectiveFeatures("platinum")).toEqual(effectiveFeatures("starter"));
  });
});
