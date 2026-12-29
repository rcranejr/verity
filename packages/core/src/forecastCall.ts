import { BUYER_PATH, type BuyerStepKey } from "./buyerPath.js";

/** What a leader asks a rep about a buyer's question, and the one next step it turns into. */
export const COACH: Partial<Record<BuyerStepKey, { ask: string; task: (deal: string) => string; see: string }>> = {
  worth_fixing: { see: "said the problem is worth fixing", ask: "What did they say happens if they leave it alone?", task: (d) => `Hear from the buyer at ${d} what happens if they leave the problem alone` },
  matters: { see: "said what matters most to them", ask: "What did they say matters most to them?", task: (d) => `Ask the buyer at ${d} what matters most to them` },
  works_here: { see: "seen it work with their own setup", ask: "What do they still need to see working?", task: (d) => `Find out what the buyer at ${d} still needs to see working` },
  agree: { see: "told us who has to agree", ask: "Who else has to say yes, and have you met them?", task: (d) => `Find out who else has to say yes at ${d}, and ask to meet them` },
  money: { see: "said what it\u2019s worth", ask: "What number did they put on it, in their own words?", task: (d) => `Work out with the buyer at ${d} what this is worth to them` },
  start: { see: "told us how they\u2019ll sign", ask: "What has to happen on their side before they can sign, and by when?", task: (d) => `Find out what has to happen at ${d} before they can sign, and by when` },
};
export const coachFor = (step: BuyerStepKey) => COACH[step] ?? COACH.start!;

export interface CalledDeal { id: string; amount: number; isClosed: boolean; call: string; /** What the evidence backs. */ evidence: string }
/** The open deals between the call and what buyers back: called without the buyer, backed but not called, and what could still come in. Biggest first. */
export function callGap<T extends CalledDeal>(deals: T[]): { ourWord: T[]; uncalled: T[]; could: T[] } {
  const open = deals.filter((d) => !d.isClosed && d.call !== "omit").sort((a, b) => b.amount - a.amount);
  return {
    ourWord: open.filter((d) => d.call === "commit" && d.evidence !== "commit"),
    uncalled: open.filter((d) => d.call !== "commit" && d.evidence === "commit"),
    could: open.filter((d) => d.call === "best_case" && d.evidence !== "commit"),
  };
}

/** One open deal, as the coaching grid needs it. A question nothing tracks on a deal isn't counted for or against it. */
export interface GridDeal { id: string; name: string; amount: number; at: BuyerStepKey | null; steps: { key: BuyerStepKey; status: string; untracked: boolean }[] }
export interface GridCell { key: BuyerStepKey; answered: number; of: number }
export const GRID_STEPS = BUYER_PATH.filter((s) => s.key !== "paid_off").map((s) => ({ key: s.key, question: s.question }));

/** How many of a person's open deals have the buyer's own answer, question by question. */
export const gridRow = (deals: GridDeal[]): GridCell[] => GRID_STEPS.map(({ key }) => {
  const on = deals.map((d) => d.steps.find((s) => s.key === key)).filter((s) => s && !s.untracked);
  return { key, answered: on.filter((s) => s!.status === "verified").length, of: on.length };
});

/** The one thing to work on: the question their buyers answer least, and the biggest deal to try it on. A deal whose buyer is on that question now comes first. */
export function oneToWorkOn(deals: GridDeal[]): { step: BuyerStepKey; answered: number; of: number; deal: GridDeal } | null {
  const weak = gridRow(deals).filter((c) => c.of && c.answered < c.of).sort((a, b) => a.answered / a.of - b.answered / b.of)[0];
  if (!weak) return null;
  const open = deals.filter((d) => d.steps.some((s) => s.key === weak.key && !s.untracked && s.status !== "verified"))
    .sort((a, b) => Number(b.at === weak.key) - Number(a.at === weak.key) || b.amount - a.amount);
  return { step: weak.key, answered: weak.answered, of: weak.of, deal: open[0]! };
}
