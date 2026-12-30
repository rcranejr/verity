import type { QuestionKey } from "./dealTruth.js";
import type { PlanInput } from "./fourVs.js";

/**
 * Methodology modules. A customer turns on the ones it uses. "included" modules ship with Selverity;
 * "licensed" modules are owned by a training company and stay off until the customer enters a license reference.
 * The tier and rights-holder fields are a working classification for planning, to be confirmed with counsel
 * and the rights holders before launch.
 */

/** What a methodology element can be measured from: a Deal Proof question, or a signal from the account plan. */
export type PlanSignal = "plan.current_state" | "plan.future_state" | "plan.gap" | "plan.capabilities" | "plan.value_model" | "plan.time_to_value";
export type Signal = QuestionKey | PlanSignal;

export interface ModuleDef {
  key: string;
  name: string;
  kind: "qualification" | "discovery" | "forecast" | "pipeline" | "coaching";
  tier: "included" | "licensed";
  core?: boolean;               // always on, can't be turned off
  rightsHolder?: string;
  description: string;
  elements?: Record<string, Signal[]>; // scored modules only
}

export const MODULES: ModuleDef[] = [
  // Selverity's own
  { key: "deal_truth", name: "Selverity Deal Proof", kind: "qualification", tier: "included", core: true, description: "Eight evidence-backed questions under every methodology." },
  { key: "four_vs", name: "Selverity 4Vs", kind: "qualification", tier: "included", core: true, description: "Value, Vision, Velocity and Volume." },
  {
    key: "problem_to_outcome", name: "Selverity Problem-to-Outcome", kind: "discovery", tier: "included",
    description: "Selverity's own current-state to future-state discovery: problems, impact, the gap, and a reason to act now.",
    elements: { "Current state": ["plan.current_state"], Problems: ["why_change"], Impact: ["worth"], "Future state": ["plan.future_state"], "The gap": ["plan.gap"], "Reason to act now": ["why_now"] },
  },
  // Widely published qualification frameworks
  { key: "bant", name: "BANT", kind: "qualification", tier: "included", description: "Budget, Authority, Need, Timing.",
    elements: { Budget: ["worth"], Authority: ["decider"], Need: ["why_change"], Timing: ["why_now"] } },
  { key: "meddic", name: "MEDDIC", kind: "qualification", tier: "included", description: "Metrics, Economic buyer, Decision criteria, Decision process, Identify pain, Champion.",
    elements: { Metrics: ["worth"], "Economic buyer": ["decider"], "Decision criteria": ["criteria"], "Decision process": ["process"], "Identify pain": ["why_change"], Champion: ["champion"] } },
  { key: "meddicc", name: "MEDDICC", kind: "qualification", tier: "included", description: "MEDDIC plus Competition.",
    elements: { Metrics: ["worth"], "Economic buyer": ["decider"], "Decision criteria": ["criteria"], "Decision process": ["process"], "Identify pain": ["why_change"], Champion: ["champion"], Competition: ["competition"] } },
  { key: "meddpicc", name: "MEDDPICC", kind: "qualification", tier: "included", description: "MEDDICC plus Paper process.",
    elements: { Metrics: ["worth"], "Economic buyer": ["decider"], "Decision criteria": ["criteria"], "Decision process": ["process"], "Paper process": ["process"], "Identify pain": ["why_change"], Champion: ["champion"], Competition: ["competition"] } },
  // Branded methodologies owned by training companies
  { key: "gap_selling", name: "Gap Selling", kind: "discovery", tier: "licensed", rightsHolder: "A Sales Growth Company",
    description: "Problem-centric selling: current state, problems, impact, root cause, future state, and the gap between them.",
    elements: { "Current state": ["plan.current_state"], Problems: ["why_change"], Impact: ["worth"], "Root cause": ["why_change"], "Future state": ["plan.future_state"], "The gap": ["plan.gap"] } },
  { key: "spiced", name: "SPICED", kind: "qualification", tier: "licensed", rightsHolder: "Winning by Design",
    description: "Situation, Pain, Impact, Critical event, Decision.",
    elements: { Situation: ["plan.current_state"], Pain: ["why_change"], Impact: ["worth"], "Critical event": ["why_now"], Decision: ["decider", "process"] } },
  { key: "sandler", name: "Sandler", kind: "qualification", tier: "licensed", rightsHolder: "Sandler Systems",
    description: "Pain, Budget, Decision.", elements: { Pain: ["why_change"], Budget: ["worth"], Decision: ["decider", "process"] } },
  { key: "command_of_the_message", name: "Command of the Message", kind: "discovery", tier: "licensed", rightsHolder: "Force Management",
    description: "Value framework: before and after scenarios, positive business outcomes, required capabilities, metrics, differentiators.",
    elements: { "Before scenarios": ["plan.current_state"], "Negative consequences": ["why_change", "why_now"], "Positive business outcomes": ["plan.future_state", "worth"],
      "Required capabilities": ["plan.capabilities", "criteria"], Metrics: ["plan.value_model"], "How we do it better": ["competition"] } },
  { key: "value_selling", name: "Value Selling Framework", kind: "qualification", tier: "licensed", rightsHolder: "ValueSelling Associates",
    description: "Value, Pain, Power, Plan.", elements: { Value: ["plan.value_model", "worth"], Pain: ["why_change"], Power: ["decider"], Plan: ["process"] } },
  { key: "challenger", name: "Challenger", kind: "coaching", tier: "licensed", rightsHolder: "Gartner",
    description: "Teach, tailor, take control. Scored on rep behavior in calls (Manager Hub), not on the deal." },
  // Forecast and pipeline management
  { key: "three_source_forecast", name: "Three-source forecast", kind: "forecast", tier: "included", core: true, description: "Worst, commit and best from the rep, the CRM and the evidence." },
  { key: "checkpoint_cadence", name: "Week 1 / 4 / 8 checkpoints", kind: "forecast", tier: "included", description: "Locked forecast snapshots at set weeks of the quarter." },
  { key: "stage_velocity", name: "Stage velocity benchmarks", kind: "pipeline", tier: "included", description: "Days in stage against won deals, from CRM stage history." },
  { key: "stage_exit_criteria", name: "Buyer-verified stage exit criteria", kind: "pipeline", tier: "included", description: "Deals move stage only when the required Deal Proof answers are verified (set in Playbook Studio)." },
];

export const moduleByKey = new Map(MODULES.map((m) => [m.key, m]));

export interface ModuleSetting { enabled: boolean; licenseRef: string | null }

/** Effective on/off: core modules always on; otherwise the customer's setting, else included on and licensed off. */
export function isEnabled(m: ModuleDef, setting?: ModuleSetting): boolean {
  if (m.core) return true;
  if (!setting) return m.tier === "included";
  return setting.enabled && (m.tier === "included" || !!setting.licenseRef?.trim());
}

/** 0..1 values for account plan signals, so methodologies can be scored from the plan as well as deal evidence. */
export function planSignals(p: PlanInput | null): Record<PlanSignal, number> {
  if (!p) return { "plan.current_state": 0, "plan.future_state": 0, "plan.gap": 0, "plan.capabilities": 0, "plan.value_model": 0, "plan.time_to_value": 0 };
  const sourced = (text: string | null, src: string | null) => (text?.trim() ? (src && src !== "guess" ? 1 : 0.25) : 0);
  const cov = { full: 1, partial: 0.5, none: 0, unknown: null } as const;
  const known = p.capabilities.map((c) => cov[c.coverage]).filter((v): v is 0 | 0.5 | 1 => v !== null);
  const annual = p.valueItems.filter((v) => v.kind === "annual");
  const total = annual.reduce((s, v) => s + v.amount, 0);
  return {
    "plan.current_state": p.currentState?.trim() ? 1 : 0,
    "plan.future_state": sourced(p.futureState, p.futureStateSource),
    "plan.gap": p.currentState?.trim() && p.futureState?.trim() ? 1 : 0,
    "plan.capabilities": known.length ? known.reduce((a: number, b) => a + b, 0) / known.length : 0,
    "plan.value_model": total ? annual.reduce((s, v) => s + v.amount * (v.buyerConfirmed ? 1 : 0.25), 0) / total : 0,
    "plan.time_to_value": p.ttvDays && p.ttvMilestone ? (p.ttvBuyerConfirmed ? 1 : 0.5) : 0,
  };
}

export interface ModuleScore {
  key: string; name: string; tier: ModuleDef["tier"]; score: number; gap: string | null;
  elements: { element: string; signals: Signal[]; score: number }[];
}

/** Scores a methodology from Deal Proof question values (-1..1) and account plan signals (0..1). */
export function scoreModule(m: ModuleDef, questionValues: Map<string, number>, signals: Record<PlanSignal, number>): ModuleScore | null {
  if (!m.elements) return null;
  const val = (s: Signal) => (s.startsWith("plan.") ? signals[s as PlanSignal] : questionValues.get(s) ?? 0);
  const elements = Object.entries(m.elements).map(([element, sigs]) => ({
    element, signals: sigs, score: Math.round(Math.max(0, Math.min(1, sigs.reduce((a, s) => a + val(s), 0) / sigs.length)) * 100),
  }));
  const score = Math.round(elements.reduce((a, e) => a + e.score, 0) / elements.length);
  const low = elements.reduce((a, b) => (b.score < a.score ? b : a), elements[0]!);
  return { key: m.key, name: m.name, tier: m.tier, score, gap: low.score < 100 ? low.element : null, elements };
}
