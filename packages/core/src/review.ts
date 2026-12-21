/**
 * The weekly evidence review: which deals a manager should look at this week, and why, in plain words.
 * A deal makes the list for what changed in its evidence, not for its stage. Rules, no AI.
 */

export interface ReviewDealInput {
  id: string;
  name: string;
  amount: number;
  call: string;                    // the rep's forecast call: commit, best_case, pipeline, omit
  evidence: string;                // Selverity's evidence category for the same deal
  truth: number;
  contradictions: { quote: string | null; summary: string; speaker: string | null }[];   // new this week
  staleClaims: number;             // rep claims with no buyer proof, older than 14 days
  oldestClaimDays: number | null;
  daysSinceBuyer: number | null;   // days since a buyer last confirmed anything; null if never
  verifiedThisWeek: number;
}

export interface ReviewReason { kind: "contradiction" | "commit_gap" | "stale_claims" | "quiet"; text: string; ask: string; weight: number }

const forecast = (c: string) => c === "commit" || c === "best_case";

/** Every reason a deal belongs in this week's review, most important first. */
export function reviewReasons(d: ReviewDealInput): ReviewReason[] {
  const out: ReviewReason[] = [];
  const c = d.contradictions[0];
  if (c) out.push({ kind: "contradiction", weight: 4,
    text: `${c.speaker ? `${c.speaker} said` : "The buyer said"} otherwise this week${c.quote ? `: \u201c${c.quote}\u201d` : `: ${c.summary}`}`,
    ask: "What changed on their side, and does the plan still hold?" });
  if (d.call === "commit" && d.evidence !== "commit") out.push({ kind: "commit_gap", weight: 3,
    text: `In Commit, but the buyer hasn\u2019t confirmed how they\u2019ll sign (proof ${d.truth}%)`,
    ask: "Who signs, in what order, and when did the buyer tell us?" });
  if (d.staleClaims > 0 && forecast(d.call)) out.push({ kind: "stale_claims", weight: 2,
    text: `${d.staleClaims} claim${d.staleClaims === 1 ? "" : "s"} with no buyer proof for ${d.oldestClaimDays} days`,
    ask: "Can we send these to the buyer to confirm this week?" });
  if (forecast(d.call) && (d.daysSinceBuyer === null || d.daysSinceBuyer >= 21) && !d.verifiedThisWeek) out.push({ kind: "quiet", weight: 2,
    text: d.daysSinceBuyer === null ? "No buyer has confirmed anything yet" : `No buyer confirmation in ${d.daysSinceBuyer} days`,
    ask: "When did we last hear from the buyer in their own words?" });
  return out.sort((a, b) => b.weight - a.weight);
}

/** The review list: deals with a reason, ordered by reason weight times money at stake. */
export function reviewList<T extends ReviewDealInput>(deals: T[], limit = 12) {
  return deals.map((d) => ({ deal: d, reasons: reviewReasons(d) }))
    .filter((x) => x.reasons.length)
    .sort((a, b) => b.reasons[0]!.weight * b.deal.amount - a.reasons[0]!.weight * a.deal.amount)
    .slice(0, limit);
}
