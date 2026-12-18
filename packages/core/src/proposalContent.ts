/**
 * Builds proposal content from an account plan. Every proposal section the builder offers is filled from the plan,
 * and each is labeled: "sourced" (backed by the buyer), "needs_buyer" (filled but not confirmed), or "missing".
 * The proposal module renders these; it never invents content the plan doesn't have.
 */
export type SectionStatus = "sourced" | "needs_buyer" | "missing";

export interface ProposalPlanInput {
  accountName: string;
  priorityText: string | null; prioritySource: string | null;
  currentState: string | null; currentStateSource: string | null; futureState: string | null; futureStateSource: string | null;
  ttvDays: number | null; ttvMilestone: string | null; ttvBuyerConfirmed: boolean;
  stakeholders: { name: string; title: string | null; confirmedRole: string | null }[];
  valueItems: { kind: "annual" | "ongoing"; label: string; amount: number; calculation: string | null; buyerConfirmed: boolean }[];
  capabilities: { capability: string; coverage: string }[];
  steps: { text: string; ownerName: string | null; dueDate: string | null; committed: boolean }[];
  price: number | null; // annual price from the primary quote or the deal amount
}

export interface Section<T> { status: SectionStatus; content: T | null; note?: string }

const sourced = (src: string | null) => !!src && src !== "guess";
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

export function buildProposalContent(p: ProposalPlanInput) {
  const annual = p.valueItems.filter((v) => v.kind === "annual");
  const ongoing = p.valueItems.filter((v) => v.kind === "ongoing");
  const annualValue = annual.reduce((s, v) => s + v.amount, 0);
  const confirmedValue = annual.filter((v) => v.buyerConfirmed).reduce((s, v) => s + v.amount, 0);
  const valueStatus: SectionStatus = !annual.length ? "missing" : confirmedValue === annualValue ? "sourced" : "needs_buyer";
  const text = (t: string | null, src: string | null): Section<string> =>
    t?.trim() ? { status: sourced(src) ? "sourced" : "needs_buyer", content: t.trim() } : { status: "missing", content: null };

  const preparedFor = p.stakeholders.filter((s) => s.confirmedRole === "economic_buyer" || s.confirmedRole === "champion")
    .map((s) => ({ name: s.name, title: s.title }));
  const payback = p.price && confirmedValue ? round((p.price / confirmedValue) * 12) : null;
  const threeYearRoi = p.price && confirmedValue ? Math.round(((confirmedValue * 3 - p.price * 3) / (p.price * 3)) * 100) : null;
  const covered = p.capabilities.filter((c) => c.coverage === "full" || c.coverage === "partial");

  return {
    preparedFor,
    executiveSummary: {
      status: p.priorityText && p.futureState && annual.length ? (sourced(p.prioritySource) && valueStatus === "sourced" ? "sourced" : "needs_buyer") : "missing",
      content: p.priorityText && p.futureState
        ? `${p.accountName} wants to ${p.priorityText.replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase())}. ` +
          `The goal: ${p.futureState.replace(/\.$/, "")}.` + (annualValue ? ` Worth $${Math.round(annualValue).toLocaleString("en-US")} a year.` : "")
        : null,
    } as Section<string>,
    currentState: text(p.currentState, p.currentStateSource),
    futureState: text(p.futureState, p.futureStateSource),
    costOfInaction: {
      status: confirmedValue ? "sourced" : annualValue ? "needs_buyer" : "missing",
      content: annualValue ? { perWeek: Math.round((confirmedValue || annualValue) / 52), perQuarter: Math.round((confirmedValue || annualValue) / 4) } : null,
      note: confirmedValue ? "Based on buyer-confirmed value only" : annualValue ? "Based on value the buyer hasn't confirmed" : undefined,
    } as Section<{ perWeek: number; perQuarter: number }>,
    financialImpact: {
      status: valueStatus,
      content: annual.length ? {
        annualValue, confirmedValue, ongoingValue: ongoing.reduce((s, v) => s + v.amount, 0),
        lines: annual.map((v) => ({ label: v.label, amount: v.amount, calculation: v.calculation, confirmed: v.buyerConfirmed })),
        price: p.price, paybackMonths: payback, threeYearRoiPct: threeYearRoi,
      } : null,
    } as Section<Record<string, unknown>>,
    solution: {
      status: covered.length ? "sourced" : p.capabilities.length ? "needs_buyer" : "missing",
      content: p.capabilities.length ? { weMeet: covered.map((c) => ({ capability: c.capability, coverage: c.coverage })), gaps: p.capabilities.filter((c) => c.coverage === "none").map((c) => c.capability) } : null,
      note: p.capabilities.some((c) => c.coverage === "none") ? "Some required capabilities aren't met; address them openly in the proposal" : undefined,
    } as Section<{ weMeet: { capability: string; coverage: string }[]; gaps: string[] }>,
    entryAndExit: {
      status: p.ttvDays && p.ttvMilestone ? (p.ttvBuyerConfirmed ? "sourced" : "needs_buyer") : "missing",
      content: p.ttvDays && p.ttvMilestone ? { pov: { days: p.ttvDays, successMilestone: p.ttvMilestone }, exit: { annualPrice: p.price } } : null,
    } as Section<{ pov: { days: number; successMilestone: string }; exit: { annualPrice: number | null } }>,
    mutualActionPlan: {
      status: p.steps.some((s) => s.committed) ? "sourced" : p.steps.length ? "needs_buyer" : "missing",
      content: p.steps.length ? p.steps.map((s) => ({ step: s.text, owner: s.ownerName, due: s.dueDate, committed: s.committed })) : null,
    } as Section<{ step: string; owner: string | null; due: string | null; committed: boolean }[]>,
  };
}
