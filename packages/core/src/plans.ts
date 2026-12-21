/**
 * Plans and the product features each one turns on. Verity staff set a customer's plan in the Verity Console
 * and can switch single features on or off for one customer. Plan names and contents are placeholders until
 * pricing is decided.
 */

export const FEATURES = [
  { key: "deal_truth", label: "Deal Truth and Deal Room", core: true },
  { key: "forecast", label: "Forecast and team forecast", core: false },
  { key: "crm_sync", label: "CRM connection", core: false },
  { key: "proposals", label: "Proposals", core: false },
  { key: "se_workbench", label: "SE Workbench", core: false },
  { key: "ai_research", label: "AI account research", core: false },
  { key: "csm_workbench", label: "CSM Workbench and customer health", core: false },
  { key: "claude_builder", label: "Claude builder (coming soon)", core: false },
] as const;

export type FeatureKey = (typeof FEATURES)[number]["key"];
export const FEATURE_KEYS = FEATURES.map((f) => f.key) as [FeatureKey, ...FeatureKey[]];

export const PLANS = [
  { key: "starter", name: "Starter", features: ["deal_truth", "forecast", "crm_sync"] },
  { key: "growth", name: "Growth", features: ["deal_truth", "forecast", "crm_sync", "proposals", "se_workbench", "ai_research"] },
  { key: "enterprise", name: "Enterprise", features: FEATURE_KEYS },
] as const satisfies readonly { key: string; name: string; features: readonly FeatureKey[] }[];

export type PlanKey = (typeof PLANS)[number]["key"];
export const PLAN_KEYS = PLANS.map((p) => p.key) as [PlanKey, ...PlanKey[]];

export const TENANT_STATUSES = ["trial", "active", "paused"] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

/**
 * The features a customer has: its plan's, then any per-customer switch on top. Core features are always on.
 * An unknown plan falls back to Starter, so a bad value never unlocks more than the smallest plan.
 */
export function effectiveFeatures(plan: string, overrides: Partial<Record<string, boolean>> = {}): FeatureKey[] {
  const base = new Set<string>((PLANS.find((p) => p.key === plan) ?? PLANS[0]).features);
  return FEATURES.filter((f) => f.core || (overrides[f.key] ?? base.has(f.key))).map((f) => f.key);
}
