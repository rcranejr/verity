/**
 * Customer pulse and the buyer journey gates. Rules only, so every number traces back to its inputs.
 *
 * Pulse (0-100) is a weighted read of six things a CSM can check: value proven against the sale's promises,
 * the sponsor, usage, sentiment in the customer's own words, support load, and outside signals.
 */

export type PulseBand = "thriving" | "steady" | "watch" | "risk";
export interface PulseInput {
  promises: { status: "proven" | "delivered" | "at_risk" | "open" }[];
  sponsorStatus: "engaged" | "quiet" | "left" | "none";
  sponsorName: string | null;
  sponsorDaysSinceTouch: number | null;
  usageTrend: number | null;
  usageSource: string | null;
  sentiment: "positive" | "neutral" | "negative" | null;
  sentimentQuote: string | null;
  sentimentSource: string | null;
  openTickets: number;
  severeTickets: number;
  outside: { headline: string; at: Date }[];
}
export interface PulsePart { key: string; name: string; score: number; value: string; evidence: string; band: PulseBand }

const NEGATIVE = /layoff|lay off|cuts?\b|left |leaves |departs|resign|acquired by|bankrupt|lawsuit|recall|hiring .*(lead|manager).*(tms|routing|platform)|miss(ed)? (earnings|guidance)|soft quarter/i;
const POSITIVE = /opening|opens|expan|new (dc|distribution|plant|site|store|office)|raised|funding|record (quarter|year)|award|promoted/i;
export const bandOf = (score: number): PulseBand => (score >= 75 ? "thriving" : score >= 60 ? "steady" : score >= 45 ? "watch" : "risk");
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
const WEIGHTS: Record<string, number> = { value: 0.25, sponsor: 0.2, usage: 0.2, sentiment: 0.15, support: 0.1, outside: 0.1 };

export function pulse(i: PulseInput): { score: number; band: PulseBand; parts: PulsePart[] } {
  const proven = i.promises.filter((p) => p.status === "proven" || p.status === "delivered").length;
  const value = i.promises.length ? (i.promises.reduce((a, p) => a + (p.status === "proven" || p.status === "delivered" ? 1 : p.status === "open" ? 0.5 : 0), 0) / i.promises.length) * 100 : 55;
  const sponsor = { engaged: 90, quiet: 50, left: 10, none: 25 }[i.sponsorStatus];
  const usage = i.usageTrend === null ? 55 : clamp(65 + i.usageTrend * 1.2);
  const sentiment = i.sentiment === null ? 55 : { positive: 88, neutral: 60, negative: 28 }[i.sentiment];
  const support = i.severeTickets > 0 ? 35 : i.openTickets > 5 ? 50 : 85;
  const neg = i.outside.find((s) => NEGATIVE.test(s.headline)), pos = i.outside.find((s) => POSITIVE.test(s.headline));
  const outside = neg ? 35 : pos ? 85 : 65;
  const parts: PulsePart[] = [
    { key: "value", name: "Value proven", score: clamp(value), value: i.promises.length ? `${proven} of ${i.promises.length} promises` : "No promises recorded",
      evidence: i.promises.some((p) => p.status === "at_risk") ? `${i.promises.filter((p) => p.status === "at_risk").length} at risk` : i.promises.length ? "From the sale's promise ledger" : "Add what the sale promised" },
    { key: "sponsor", name: "Sponsor", score: sponsor,
      value: i.sponsorStatus === "left" ? `${i.sponsorName ?? "Sponsor"} left` : i.sponsorStatus === "none" ? "No sponsor named" : i.sponsorStatus === "quiet" ? `${i.sponsorName ?? "Sponsor"} has gone quiet` : `${i.sponsorName ?? "Sponsor"} engaged`,
      evidence: i.sponsorDaysSinceTouch !== null ? `Last contact ${i.sponsorDaysSinceTouch} days ago` : "No contact recorded" },
    { key: "usage", name: "Usage", score: usage, value: i.usageTrend === null ? "No usage data" : `${i.usageTrend > 0 ? "\u25b2" : i.usageTrend < 0 ? "\u25bc" : ""} ${Math.abs(i.usageTrend)}% weekly active`.trim(),
      evidence: i.usageTrend === null ? "Connect usage or a customer success platform" : `Last 30 days${i.usageSource ? `, from ${i.usageSource}` : ""}` },
    { key: "sentiment", name: "Sentiment", score: sentiment, value: i.sentiment ? i.sentiment.charAt(0).toUpperCase() + i.sentiment.slice(1) : "Not heard yet",
      evidence: i.sentimentQuote ? `\u201c${i.sentimentQuote}\u201d${i.sentimentSource ? ` (${i.sentimentSource})` : ""}` : "No recent conversation captured" },
    { key: "support", name: "Support", score: support, value: `${i.openTickets} open ticket${i.openTickets === 1 ? "" : "s"}`,
      evidence: i.severeTickets ? `${i.severeTickets} severe` : "None severe" },
    { key: "outside", name: "Outside", score: outside, value: neg ? "Warning sign" : pos ? "Good news" : "Quiet",
      evidence: (neg ?? pos)?.headline ?? "Nothing new in 60 days" },
  ].map((p) => ({ ...p, band: bandOf(p.score) }));
  const score = clamp(parts.reduce((a, p) => a + p.score * WEIGHTS[p.key]!, 0));
  return { score, band: bandOf(score), parts };
}

export const RENEWAL_STAGES = ["not_started", "discussed", "terms_agreed", "sent", "signed"] as const;
export type RenewalStage = (typeof RENEWAL_STAGES)[number];

/** Renewal gates, in the customer's words where we have them. */
export function renewalGates(i: PulseInput, stage: RenewalStage) {
  const proven = i.promises.filter((p) => p.status === "proven" || p.status === "delivered").length;
  const at = RENEWAL_STAGES.indexOf(stage);
  type G = { key: string; text: string; state: "yes" | "part" | "no"; evidence: string };
  const gates: G[] = [
    { key: "value", text: "Value proven in their words", state: !i.promises.length ? "no" : proven === i.promises.length ? "yes" : proven ? "part" : "no", evidence: i.promises.length ? `${proven} of ${i.promises.length} promises` : "No promises recorded" },
    { key: "sponsor", text: "Sponsor engaged", state: i.sponsorStatus === "engaged" ? "yes" : i.sponsorStatus === "quiet" ? "part" : "no",
      evidence: i.sponsorStatus === "left" ? `${i.sponsorName ?? "Sponsor"} left; nobody named` : i.sponsorName ? `${i.sponsorName}${i.sponsorDaysSinceTouch !== null ? `, ${i.sponsorDaysSinceTouch} days ago` : ""}` : "Nobody named" },
    { key: "terms", text: "Renewal terms agreed", state: at >= 2 ? "yes" : at === 1 ? "part" : "no", evidence: at >= 2 ? "Agreed" : at === 1 ? "Discussed, not agreed" : "Not started" },
    { key: "signed", text: "Signed", state: at === 4 ? "yes" : at === 3 ? "part" : "no", evidence: at === 4 ? "Signed" : at === 3 ? "Order form sent" : "" },
  ];
  return gates;
}

// ------------------------------------------------------------------------------------------------ journey

export const JOURNEY = ["Target", "Plan & open", "Discover", "Prove", "Agree the plan", "Propose", "Close"] as const;

/**
 * The gate a deal is working on: the first one the buyer hasn't cleared. A gate is cleared by buyer evidence,
 * never by the CRM stage the rep picked. Returns 1-7; 8 means won.
 */
export function journeyGate(d: { statuses: Record<string, string | undefined>; buyerEvidence: boolean; proposalSent: boolean; isWon: boolean }) {
  const v = (k: string) => d.statuses[k] === "verified";
  const cleared = [
    true,                                                     // 1 Target: it's a deal
    d.buyerEvidence,                                          // 2 Plan & open: the buyer met with us
    v("why_change") && (v("worth") || d.statuses.worth === "claimed"),  // 3 Discover: their problem and its cost
    v("criteria"),                                            // 4 Prove: they agreed what we'll be judged on
    v("process") && v("decider"),                             // 5 Agree the plan: close plan and signer, from them
    d.proposalSent && v("worth"),                             // 6 Propose: the number, confirmed
    d.isWon,                                                  // 7 Close
  ];
  const at = cleared.findIndex((c) => !c);
  return at === -1 ? 8 : at + 1;
}
