import { QUESTION_KEYS } from "./dealTruth.js";
import { JOURNEY_GATES, currentGate, needsBuyerProof, type DealState, type GateDef, type GateRole, type Requirement } from "./ontology.js";

/**
 * The buyer journey in three layers:
 *   1. Core rules (Selverity's IP, locked): what any journey must respect, below in CORE_RULES. Also exported as SHACL.
 *   2. Templates (published by Selverity in the Console): starting journeys a customer can copy.
 *   3. The customer's own journey: their gates, names, definitions and order, checked against the core rules.
 * Customers own what their process is. Selverity owns what counts as true.
 */

export const GATE_ROLES: { key: GateRole; label: string; meaning: string }[] = [
  { key: "start", label: "Start", meaning: "Where every deal begins. Always first, always cleared." },
  { key: "close_plan", label: "Close plan", meaning: "Where the buyer agrees how and when they'll sign. Selverity coaches on deals stuck here." },
  { key: "won", label: "Won", meaning: "The deal is won. Always last." },
];

export const JOURNEY_LIMITS = { minGates: 3, maxGates: 12, maxDepth: 4, labelMax: 40, meaningMax: 200 } as const;

/** The core rules every journey must follow, in plain English. Customers and Claude see these; neither can change them. */
export const CORE_RULES: string[] = [
  "A gate clears only on evidence, never because a CRM stage was picked.",
  "Every gate between the start and won gates needs something the buyer verified. A rep's claim alone never clears one.",
  "Every fact keeps its source: who said it, when, and where.",
  "There is exactly one start gate, it comes first, and it is always cleared.",
  "There is exactly one won gate, it comes last, and only a won deal clears it.",
  "There is at most one close plan gate, and it sits between start and won.",
  `A journey has ${JOURNEY_LIMITS.minGates} to ${JOURNEY_LIMITS.maxGates} gates, and a gate's requirement nests at most ${JOURNEY_LIMITS.maxDepth} levels deep.`,
  "How proof is scored stays the same for every customer.",
];

const KEY = /^[a-z][a-z0-9_]{1,39}$/;

export function requirementDepth(req: Requirement): number {
  return req.kind === "all" || req.kind === "any" ? 1 + Math.max(0, ...req.of.map(requirementDepth)) : 1;
}

export function requirementProblems(req: Requirement, where: string): string[] {
  switch (req?.kind) {
    case "always": return [];
    case "verified": case "verified_or_claimed":
      return (QUESTION_KEYS as string[]).includes(req.question) ? [] : [`${where}: "${req.question}" is not a Deal Proof question.`];
    case "fact": return ["buyerEvidence", "proposalSent", "isWon"].includes(req.fact) ? [] : [`${where}: "${req.fact}" is not a deal fact.`];
    case "all": case "any":
      return Array.isArray(req.of) && req.of.length ? req.of.flatMap((r) => requirementProblems(r, where)) : [`${where}: "${req.kind}" needs at least one requirement.`];
    default: return [`${where}: unknown requirement.`];
  }
}

const mentionsWon = (req: Requirement): boolean =>
  req.kind === "fact" ? req.fact === "isWon" : req.kind === "all" || req.kind === "any" ? req.of.some(mentionsWon) : false;

/**
 * Journeys saved before gates had roles: the first gate starts, the last is won, and the built-in "Agree the plan"
 * keeps its close plan role. Journeys that already carry roles are returned as they are.
 */
export function withRoles(gates: GateDef[]): GateDef[] {
  if (gates.some((g) => g.role)) return gates;
  return gates.map((g, i) => ({ ...g, role: i === 0 ? "start" : i === gates.length - 1 ? "won" : g.key === "agree_plan" ? "close_plan" : undefined }));
}

/** Everything that breaks a core rule, in plain English. An empty list means the journey may go live. */
export function journeyProblems(input: GateDef[]): string[] {
  const p: string[] = [];
  const gates = input ?? [];
  if (gates.length < JOURNEY_LIMITS.minGates || gates.length > JOURNEY_LIMITS.maxGates)
    p.push(`A journey needs ${JOURNEY_LIMITS.minGates} to ${JOURNEY_LIMITS.maxGates} gates (this one has ${gates.length}).`);
  const keys = gates.map((g) => g.key);
  if (new Set(keys).size !== keys.length) p.push("Two gates share a key.");
  const count = (r: GateRole) => gates.filter((g) => g.role === r).length;
  if (count("start") !== 1) p.push("There must be exactly one start gate.");
  else if (gates[0]?.role !== "start") p.push("The start gate must come first.");
  if (count("won") !== 1) p.push("There must be exactly one won gate.");
  else if (gates[gates.length - 1]?.role !== "won") p.push("The won gate must come last.");
  if (count("close_plan") > 1) p.push("There can be only one close plan gate.");

  for (const g of gates) {
    const name = `Gate "${g.label?.trim() || g.key}"`;
    if (!KEY.test(g.key ?? "")) p.push(`${name}: its key must be lowercase letters, numbers and underscores.`);
    if (!g.label?.trim()) p.push(`Gate "${g.key}" needs a name.`);
    else if (g.label.length > JOURNEY_LIMITS.labelMax) p.push(`${name}: the name can be at most ${JOURNEY_LIMITS.labelMax} characters.`);
    if ((g.meaning ?? "").length > JOURNEY_LIMITS.meaningMax) p.push(`${name}: the description can be at most ${JOURNEY_LIMITS.meaningMax} characters.`);
    if (g.role && !GATE_ROLES.some((r) => r.key === g.role)) { p.push(`${name}: "${g.role}" is not a gate role.`); continue; }
    const reqP = requirementProblems(g.requires, name);
    p.push(...reqP);
    if (reqP.length) continue;
    if (requirementDepth(g.requires) > JOURNEY_LIMITS.maxDepth) p.push(`${name}: the requirement nests too deep (at most ${JOURNEY_LIMITS.maxDepth} levels).`);
    if (g.role === "start") { if (g.requires.kind !== "always") p.push(`${name}: the start gate is always cleared, so it can't require anything.`); continue; }
    if (g.role === "won") { if (g.requires.kind !== "fact" || g.requires.fact !== "isWon") p.push(`${name}: the won gate clears only when the deal is won.`); continue; }
    if (mentionsWon(g.requires)) p.push(`${name}: only the won gate can depend on the deal being won.`);
    if (!needsBuyerProof(g.requires)) p.push(`${name}: it must need something the buyer verified. A rep's claim alone can't clear it.`);
  }
  return p;
}

/** The 1-based position of the gate with a role, or 0 when the journey has none. */
export function gateWithRole(gates: GateDef[], role: GateRole): number {
  return gates.findIndex((g) => g.role === role) + 1;
}

// ------------------------------------------------------------------------------------------------ templates

export interface JourneyTemplate { key: string; label: string; description: string; gates: GateDef[] }

const g = (key: string, label: string, meaning: string, requires: Requirement, role?: GateRole): GateDef => ({ key, label, meaning, requires, core: false, ...(role ? { role } : {}) });

/** Starting journeys Selverity ships besides the default one. Published versions of the ontology carry their own copies. */
export const BUILT_IN_TEMPLATES: JourneyTemplate[] = [
  {
    key: "transactional", label: "Transactional", description: "Short sales cycle, one decision maker, few steps.",
    gates: [
      g("target", "Target", "It's a deal.", { kind: "always" }, "start"),
      g("qualify", "Qualify", "They met us and told us why they'd change.", { kind: "all", of: [{ kind: "fact", fact: "buyerEvidence" }, { kind: "verified", question: "why_change" }] }),
      g("agree_terms", "Agree terms", "The buyer confirmed who signs and the price.", { kind: "all", of: [{ kind: "verified", question: "decider" }, { kind: "verified", question: "worth" }] }, "close_plan"),
      g("close", "Close", "Won.", { kind: "fact", fact: "isWon" }, "won"),
    ],
  },
  {
    key: "enterprise", label: "Enterprise", description: "Long cycle with a security review and procurement.",
    gates: [
      ...JOURNEY_GATES.slice(0, 4).map((x) => ({ ...x })),
      g("security_review", "Security review", "Their security team has what it needs and a sponsor is pushing it.",
        { kind: "all", of: [{ kind: "verified", question: "criteria" }, { kind: "any", of: [{ kind: "verified", question: "champion" }, { kind: "verified", question: "decider" }] }] }),
      ...JOURNEY_GATES.slice(4, 6).map((x) => ({ ...x })),
      g("procurement", "Procurement & legal", "Paper process confirmed by the buyer, proposal in their hands.",
        { kind: "all", of: [{ kind: "verified", question: "process" }, { kind: "fact", fact: "proposalSent" }] }),
      { ...JOURNEY_GATES[6]! },
    ],
  },
];

// ------------------------------------------------------------------------------------------------ impact of a change

export interface JourneyDeal { id: string; name: string; amount: number; state: DealState }
export interface JourneyMove { id: string; name: string; amount: number; from: string; to: string; direction: "back" | "forward" | "renamed" }

const at = (gates: GateDef[], n: number) => (n > gates.length ? "Won" : gates[n - 1]!.label);

/**
 * What a journey change would do to real deals. A deal moves back when the gate it now sits at comes before where its
 * old gate sits in the new journey, and forward when after. When its old gate was removed, the share of the journey
 * cleared decides.
 */
export function journeyMoves(before: GateDef[], after: GateDef[], deals: JourneyDeal[]): { moves: JourneyMove[]; back: number; forward: number; unchanged: number } {
  const moves: JourneyMove[] = [];
  let unchanged = 0;
  for (const d of deals) {
    const a = currentGate(d.state, before), b = currentGate(d.state, after);
    const oldKey = a > before.length ? "__won" : before[a - 1]!.key;
    const newKey = b > after.length ? "__won" : after[b - 1]!.key;
    const from = at(before, a), to = at(after, b);
    let cmp: number;
    if (oldKey === "__won" || after.some((x) => x.key === oldKey)) {
      const where = oldKey === "__won" ? after.length + 1 : after.findIndex((x) => x.key === oldKey) + 1;
      cmp = b - where;
    } else cmp = b / (after.length + 1) - a / (before.length + 1);
    if (cmp === 0 && oldKey === newKey) {
      if (from === to) { unchanged++; continue; }
      moves.push({ id: d.id, name: d.name, amount: d.amount, from, to, direction: "renamed" });
      continue;
    }
    moves.push({ id: d.id, name: d.name, amount: d.amount, from, to, direction: cmp < 0 ? "back" : cmp > 0 ? "forward" : "renamed" });
  }
  moves.sort((x, y) => y.amount - x.amount);
  return { moves, back: moves.filter((m) => m.direction === "back").length, forward: moves.filter((m) => m.direction === "forward").length, unchanged };
}
