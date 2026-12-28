import type { QuestionKey } from "./dealTruth.js";

/**
 * The path a seller follows at one account. Winning a prospect and expanding a client are different jobs, so each has
 * its own steps. A step the buyer has to answer clears only on the buyer's own words; the rest can be ticked off.
 */
export type Motion = "win" | "expand";
export interface PathInput {
  motion: Motion;
  accountName: string;
  proofStep: string | null;
  /** The best open play in the white space. */
  play: { product: string; unit: string; useCase: string | null; quote: string | null; question: string | null; buyers: string[] } | null;
  owned: { product: string; unit: string }[];
  /** Questions a buyer has confirmed on an open deal. */
  verified: Set<QuestionKey>;
  hasOpenDeal: boolean;
  people: { name: string; title: string | null; role: string | null; contacted: boolean }[];
  buyerConfirmedValue: boolean;
  renewalDate: string | null;
  marks: Record<string, string>;
  tailored: Record<string, { action?: string | null; who?: string | null; say?: string | null }>;
}
export interface PathStep {
  key: string; title: string; why: string; action: string; who: string | null; say: string | null; doneWhen: string;
  /** Clears only on what the buyer said, so it can't be ticked off by hand. */
  buyerProof: boolean; state: "done" | "now" | "later";
}

interface Def { key: string; title: string; why: string; action: string; who?: string | null; say?: string | null; doneWhen: string; proof?: QuestionKey; auto?: boolean }

const first = (xs: string[]) => xs[0] ?? null;

/** Won before, already owns something, or is on the customer list: expand. Otherwise win. */
export function inferMotion(i: { wonDeals: number; owned: number; isCustomer: boolean }): Motion {
  return i.wonDeals > 0 || i.owned > 0 || i.isCustomer ? "expand" : "win";
}

function steps(i: PathInput): Def[] {
  const play = i.play ? `${i.play.product}${i.play.unit === "Company-wide" ? "" : ` in ${i.play.unit}`}` : "your best-fit product";
  const role = (r: string) => i.people.find((p) => p.role === r)?.name ?? null;
  const named = i.people.filter((p) => !p.contacted);
  const buyers = i.play?.buyers.slice(0, 3).join(", ") || "the people who own the problem";
  const deal = i.hasOpenDeal ? "" : " Open the deal in your CRM once they agree to talk, so their answers count toward it.";
  const close: Def[] = [
    { key: "worth", title: "Agree what it's worth", proof: "worth", who: role("economic_buyer") ?? role("champion"),
      why: "A number they said out loud survives budget season. Yours won't.", action: "Work out the cost of the problem with them, in their numbers, and put it in the Value tab.",
      say: "What does this cost you today, and how would you measure that it's fixed?", doneWhen: "The buyer states or corrects the number." },
    { key: "signer", title: "Meet the person who signs", proof: "decider", who: role("economic_buyer"),
      why: "Deals that never reach the signer stall at the end.", action: "Ask your champion to bring the economic buyer into the results meeting.",
      say: "Who else has to say yes before this is bought, and can we show them together?", doneWhen: "The buyer confirms who decides and pays." },
  ];
  if (i.motion === "expand") return [
    { key: "owned", title: "Mark what they own, and where", auto: i.owned.length > 0,
      why: "You can't see the gaps until you know what's already there.", action: "In White space, set each product a team already uses to \"They own it\".", doneWhen: "At least one product is marked as owned." },
    { key: "delivered", title: "Prove what they already got", auto: i.buyerConfirmedValue, who: role("champion"),
      why: "The first purchase is your best reference for the second.", action: "Get your sponsor to confirm one result from what they bought, with a number.",
      say: `What has ${i.owned[0]?.product ?? "what you bought"} changed for your team so far? Could you put a number on it?`, doneWhen: "A value line is marked as confirmed by the buyer." },
    { key: "sponsor", title: "Check your sponsor is still in place", auto: i.people.some((p) => p.role === "champion" && p.contacted), who: role("champion"),
      why: "Expansions die quietly when the sponsor moves on.", action: "Speak with your champion, and find a second person who'd vouch for you.", doneWhen: "You've spoken with a confirmed champion." },
    { key: "play", title: "Choose one next play", auto: !!i.play,
      why: "One clear offer beats a tour of the catalog.", action: i.play ? `Lead with ${play}${i.play.useCase ? `: ${i.play.useCase}` : ""}.` : "Check the white space, then pick the strongest open fit.", doneWhen: "The white space shows a fit you can back with a source." },
    { key: "intro", title: "Get introduced to the next team", who: role("champion") ?? first(named.map((p) => p.name)),
      why: "An introduction from inside gets a meeting that a cold email won't.", action: `Ask your champion to introduce you to ${buyers}.${deal}`,
      say: `Who runs ${i.play?.unit && i.play.unit !== "Company-wide" ? i.play.unit : "the next team"}, and would you introduce us?`, doneWhen: "You've met someone on the new team." },
    { key: "problem", title: "Hear the new team's problem in their words", proof: "why_change",
      why: "The second team has its own reasons to buy.", action: "Run discovery as if they were a new customer.", say: i.play?.question, doneWhen: "The buyer describes the problem on a call or in writing." },
    ...close,
    { key: "close_plan", title: "Agree the dates", proof: "process",
      why: "Tying the expansion to the renewal gives both sides one decision.", action: i.renewalDate ? `Agree the steps to signature, ahead of the ${i.renewalDate} renewal.` : "Agree the steps to signature, and line them up with the renewal.",
      say: "If we wanted this in place by the renewal, what has to happen, and who does it?", doneWhen: "The buyer confirms how they buy and by when." },
  ];
  return [
    { key: "reason", title: "Have a reason to call", auto: !!i.play,
      why: "They should hear something about their business in the first sentence.", action: i.play ? `Lead with ${play}${i.play.useCase ? `: ${i.play.useCase}` : ""}.` : "Build the plan from their website, then pick the strongest open fit in White space.",
      say: i.play?.quote ? `I read that "${i.play.quote}"` : null, doneWhen: "The white space shows a fit you can back with a source." },
    { key: "people", title: "Find three people who own the problem", auto: i.people.length >= 3,
      why: "One contact is one resignation away from no deal.", action: `Look for ${buyers}. Check each one on LinkedIn before you write.`, doneWhen: "Three named people are on the buying team." },
    { key: "meeting", title: "Get the first conversation", auto: i.people.some((p) => p.contacted), who: first(named.map((p) => p.name)),
      why: "Every step after this one needs an answer from the buyer.", action: `Reach out about one thing you found, and ask for 20 minutes.${deal}`, doneWhen: "You've spoken with someone there." },
    { key: "problem", title: "Hear the problem in their words", proof: "why_change",
      why: "Your research is a guess until they say it.", action: "Ask, then listen. Replace the guesses in the Vision tab with what they said.", say: i.play?.question, doneWhen: "The buyer describes the problem on a call or in writing." },
    { key: "champion", title: "Find someone who'll sell it inside", proof: "champion", who: role("champion"),
      why: "Most of the decision happens in rooms you aren't in.", action: "Give one person something useful to share, and see if they act on it.", say: "Who else should see this, and would you take it to them?", doneWhen: "A buyer does something for the deal: an intro, a document, a meeting." },
    { key: "prove", title: "Prove it on their own data", proof: "criteria",
      why: "A test they designed is a test they believe.", action: i.proofStep || "Agree a small test, and what result would make them buy.", say: "What would you need to see to be sure this works for you?", doneWhen: "The buyer confirms what they'll judge you on." },
    ...close,
    { key: "close_plan", title: "Agree the close plan", proof: "process",
      why: "A date without steps is a hope.", action: "Write the steps between yes and signature together, in the Mutual plan.", say: "Once you say yes, what happens next, and who's involved?", doneWhen: "The buyer confirms how they buy." },
  ];
}

/** Every step with its state. The first one that isn't done is the one to work on now. */
export function accountPath(i: PathInput): PathStep[] {
  let now = false;
  return steps(i).map((d) => {
    const done = d.proof ? i.verified.has(d.proof) : !!d.auto || !!i.marks[d.key];
    const t = i.tailored[d.key] ?? {};
    const state = done ? "done" : now ? "later" : "now";
    if (state === "now") now = true;
    return { key: d.key, title: d.title, why: d.why, action: t.action || d.action, who: t.who || d.who || null, say: t.say || d.say || null, doneWhen: d.doneWhen, buyerProof: !!d.proof, state };
  });
}
