/**
 * Drafts a buyer-facing proposal from what Selverity already knows, and scores how much of it is in the buyer's own words.
 * Every sentence is a segment: "said" (the buyer said or did it, with the source), "ours" (our estimate or claim),
 * or "plain" (connective text that claims nothing). Nothing is invented: a section with no material is left out.
 */

export type SegKind = "said" | "ours" | "plain";
export interface Segment { text: string; kind: SegKind; source?: string }
export interface ProposalSection { key: SectionKey; title: string; segments: Segment[]; figures?: { label: string; value: string; kind: SegKind }[]; note?: string;
  phases?: { step: string; price: string; body: string }[] }
export type SectionKey = "summary" | "why_now" | "what_you_get" | "value" | "investment" | "next_steps";

export interface ProposalInput {
  accountName: string;
  title: string | null;
  priority: { text: string; sourced: boolean; source?: string } | null;
  currentState: { text: string; sourced: boolean; source?: string } | null;
  futureState: { text: string; sourced: boolean; source?: string } | null;
  stakeholders: { name: string; title: string | null; role: string | null }[];
  /** The economic buyer's words, when the rep put them in the summary. */
  summaryQuote: { quote: string; speaker: string; when: string } | null;
  /** The best quote from the economic buyer that could go in the summary. */
  availableQuote: { evidenceId: string; quote: string; speaker: string; when: string } | null;
  initiatives: { title: string; insideQuote: string | null; insideSource: string | null; verified: boolean }[];
  story: { words: string; who: string; capability: string }[];
  capabilities: { capability: string; coverage: string }[];
  criteria: { status: "verified" | "claimed" | "missing"; detail: string | null } | null;
  valueItems: { label: string; amount: number; confirmed: boolean; kind: "annual" | "ongoing" }[];
  lines: { product: string; unit: string | null; qty: number; listPrice: number; discountPct: number; recurring: boolean }[];
  phased: { price: number; days: number; scope: string | null } | null;
  steps: { text: string; due: string | null; agreed: boolean; done: boolean }[];
  champion: string | null;
}

export interface Fix { key: "value" | "eb_quote" | "criteria" | "plan_dates"; title: string; gain: number; action: "use_quote" | "ask"; to: string | null; ask: string; evidenceId?: string }
export interface ProposalDraft {
  title: string;
  preparedFor: string;
  sections: ProposalSection[];
  claims: { said: number; ours: number; missing: number };
  truth: number;
  fixes: Fix[];
  totals: { annual: number; oneTime: number; value: number; confirmedValue: number; paybackMonths: number | null; maxDiscount: number };
}

export const SEND_LINE = 60;
export const DISCOUNT_LIMIT = 15;

const money = (n: number) => (n >= 1_000_000 ? `$${(Math.round(n / 100_000) / 10).toString()}M` : n >= 1000 ? `$${Math.round(n / 1000)}K` : `$${Math.round(n)}`);
const first = (s: string) => s.split(" ")[0];
const sentence = (s: string) => { const t = s.trim().replace(/\s+/g, " "); return /[.!?"”]$/.test(t) ? t : `${t}.`; };
const lower = (s: string) => s.replace(/^./, (c) => c.toLowerCase());
const net = (l: ProposalInput["lines"][number]) => l.qty * l.listPrice * (1 - l.discountPct / 100);

/** Truth over the claims: the buyer's words count fully, our estimates a quarter, missing nothing. */
export function proposalTruth(c: { said: number; ours: number; missing: number }) {
  const n = c.said + c.ours + c.missing;
  return n ? Math.round(((c.said + c.ours * 0.25) / n) * 100) : 0;
}

function buildSections(p: ProposalInput) {
  const eb = p.stakeholders.find((s) => s.role === "economic_buyer") ?? null;
  const champ = p.stakeholders.find((s) => s.role === "champion") ?? null;
  const sections: ProposalSection[] = [];
  let missing = 0;

  // Summary: what they want, in their words, and the economic buyer's own words when the rep has added them.
  const summary: Segment[] = [];
  if (p.priority) summary.push({ text: `${p.accountName} wants to ${lower(sentence(p.priority.text))}`, kind: p.priority.sourced ? "said" : "ours", source: p.priority.source });
  if (p.futureState) summary.push({ text: `The goal: ${lower(sentence(p.futureState.text))}`, kind: p.futureState.sourced ? "said" : "ours", source: p.futureState.source });
  if (p.summaryQuote) summary.push({ text: `"${p.summaryQuote.quote.replace(/^"|"$/g, "")}" ${p.summaryQuote.speaker}`, kind: "said", source: `${p.summaryQuote.speaker}, ${p.summaryQuote.when}` });
  else if (eb) missing += 1; // A proposal the signer hasn't spoken in is missing its most important line.
  if (summary.length) sections.push({ key: "summary", title: "Summary", segments: summary });

  // Value: buyer-confirmed and estimated value, kept apart.
  const annual = p.valueItems.filter((v) => v.kind === "annual");
  const valueAll = p.valueItems.reduce((a, v) => a + v.amount, 0);
  const confirmedValue = p.valueItems.filter((v) => v.confirmed).reduce((a, v) => a + v.amount, 0);
  const recurring = p.lines.filter((l) => l.recurring).reduce((a, l) => a + net(l), 0);
  const oneTime = p.lines.filter((l) => !l.recurring).reduce((a, l) => a + net(l), 0);
  const allConfirmed = valueAll > 0 && confirmedValue === valueAll;

  // Why now: the problem in their words, initiatives they told us about, and what waiting costs.
  const why: Segment[] = [];
  if (p.currentState) why.push({ text: sentence(p.currentState.text), kind: p.currentState.sourced ? "said" : "ours", source: p.currentState.source });
  // An initiative the buyer confirmed is stated as theirs; the private remark behind it stays in Selverity as the source.
  for (const i of p.initiatives.filter((x) => x.verified && x.insideQuote).slice(0, 2))
    why.push({ text: `Your goal: ${lower(sentence(i.title))}`, kind: "said", source: `${i.insideSource ?? "Said to us"}: "${i.insideQuote!.replace(/^"|"$/g, "")}"` });
  if (valueAll > 0) why.push({ text: `Every week of waiting gives up about ${money(valueAll / 52)}.`, kind: allConfirmed ? "said" : "ours", source: allConfirmed ? "Value you confirmed" : "Our estimate" });
  if (why.length) sections.push({ key: "why_now", title: "Why now", segments: why });

  // What you'll get: their words next to the capability that answers them (the SE's technical story), then what we've agreed.
  const get: Segment[] = [];
  for (const s of p.story.slice(0, 3)) {
    get.push({ text: `"${s.words.replace(/^"|"$/g, "")}"`, kind: "said", source: s.who });
    get.push({ text: `${sentence(s.capability)}`, kind: "plain" });
  }
  if (!p.story.length) for (const c of p.capabilities.filter((x) => x.coverage === "full").slice(0, 3)) get.push({ text: sentence(c.capability), kind: "ours" });
  if (p.criteria) get.push(p.criteria.status === "verified"
    ? { text: "Success criteria agreed with your team.", kind: "said", source: p.criteria.detail ?? undefined }
    : { text: "We'll agree the success criteria with your team before we start.", kind: "ours" });
  if (get.length) sections.push({ key: "what_you_get", title: "What you'll get", segments: get });

  if (p.valueItems.length) {
    const payback = recurring && valueAll ? Math.round(((recurring + oneTime) / valueAll) * 12 * 10) / 10 : null;
    const est = valueAll - confirmedValue;
    sections.push({ key: "value", title: "The value", segments: p.valueItems.map((v) => ({ text: `${v.label}: ${money(v.amount)} a year.`, kind: v.confirmed ? "said" : "ours", source: v.confirmed && eb ? `Agreed with ${eb.name}` : v.confirmed ? "Agreed with your team" : "Our estimate" })),
      figures: [
        { label: "Value a year", value: money(valueAll), kind: allConfirmed ? "said" : "ours" },
        { label: "Investment a year", value: recurring ? money(recurring) : "—", kind: "plain" },
        { label: "Pays back in", value: payback ? `${payback} months` : "—", kind: allConfirmed ? "said" : "ours" },
      ],
      note: est > 0 ? `${money(confirmedValue)} agreed${eb ? ` with ${eb.name}` : ""}; ${money(est)} is our estimate.` : undefined });
  }

  // Investment: the price, or two steps when the rep chooses a phased start.
  if (p.lines.length) {
    const what = p.lines.filter((l) => l.recurring).map((l) => lower(l.product)).join(", ");
    sections.push(p.phased
      ? { key: "investment", title: "How we start", segments: [], phases: [
          { step: "Step 1 · Prove the value", price: `${money(p.phased.price)} · ${p.phased.days} days`, body: `${p.phased.scope ? sentence(p.phased.scope) + " " : ""}We agree what success looks like up front, and the fee is credited in full to year one.` },
          { step: "Step 2 · Realize the value", price: `${money(recurring)} a year`, body: "The full rollout, starting as soon as step 1 hits the agreed results." },
        ] }
      : { key: "investment", title: "Your investment", segments: [{ text: `${money(recurring)} a year${what ? ` for ${what}` : ""}${oneTime ? `, plus ${money(oneTime)} one-time` : ""}.`, kind: "plain" }] });
  }

  // Next steps: the mutual plan, with dates the buyer agreed marked as theirs.
  const open = p.steps.filter((s) => !s.done);
  if (open.length) sections.push({ key: "next_steps", title: champ ? `Next steps, as planned with ${first(champ.name)}` : "Next steps",
    segments: open.slice(0, 4).map((s) => ({ text: `${s.text}${s.due ? ` · ${s.due}` : ""}`, kind: s.agreed ? "said" : "ours", source: s.agreed ? "Agreed in the mutual plan" : "Proposed, not yet agreed" })) });

  return { sections, missing, eb, champ, valueAll, confirmedValue, recurring, oneTime, open };
}

const countClaims = (secs: ProposalSection[], missing: number) => {
  const segs = secs.flatMap((s) => s.segments).filter((s) => s.kind !== "plain");
  return { said: segs.filter((s) => s.kind === "said").length, ours: segs.filter((s) => s.kind === "ours").length, missing };
};
const draftClaims = (p: ProposalInput) => { const b = buildSections(p); return countClaims(b.sections, b.missing); };

export function draftProposal(p: ProposalInput): ProposalDraft {
  const { sections, missing, eb, champ, valueAll, confirmedValue, recurring, oneTime, open } = buildSections(p);
  const claims = countClaims(sections, missing);
  const truth = proposalTruth(claims);

  // Fixes: what would move the most, worked out by re-drafting with the fix in place.
  const fixes: Fix[] = [];
  const gainIf = (q: Partial<ProposalInput>) => proposalTruth(draftClaims({ ...p, ...q })) - truth;
  const est = valueAll - confirmedValue;
  if (est > 0) fixes.push({ key: "value", title: `${money(est)} of the value is our estimate.${eb ? ` ${first(eb.name)} agreed ${money(confirmedValue)}.` : ""}`,
    gain: gainIf({ valueItems: p.valueItems.map((v) => ({ ...v, confirmed: true })) }), action: "ask", to: eb?.name ?? p.champion,
    ask: `Confirm ${p.valueItems.filter((v) => !v.confirmed).map((v) => lower(v.label)).join(" and ")} (${money(est)} a year)` });
  if (!p.summaryQuote && eb) fixes.push(p.availableQuote
    ? { key: "eb_quote", title: `The summary has no words from ${first(eb.name)}, who signs.`, gain: gainIf({ summaryQuote: p.availableQuote }), action: "use_quote", to: eb.name,
        ask: `Use "${p.availableQuote.quote}"`, evidenceId: p.availableQuote.evidenceId }
    : { key: "eb_quote", title: `${first(eb.name)}, who signs, hasn't told us what this is worth to them.`, gain: gainIf({ summaryQuote: { quote: "…", speaker: eb.name, when: "" } }), action: "ask", to: eb.name,
        ask: "Ask what would make this an easy yes" });
  if (p.criteria && p.criteria.status !== "verified") fixes.push({ key: "criteria", title: "The success criteria aren't agreed by the buyer yet.", gain: gainIf({ criteria: { status: "verified", detail: null } }),
    action: "ask", to: p.champion, ask: "Agree the success criteria in writing" });
  const unagreed = open.slice(0, 4).filter((s) => !s.agreed);
  if (unagreed.length) fixes.push({ key: "plan_dates", title: `${unagreed.length} next-step date${unagreed.length === 1 ? " isn't" : "s aren't"} agreed by the buyer.`,
    gain: gainIf({ steps: p.steps.map((s) => ({ ...s, agreed: true })) }), action: "ask", to: p.champion, ask: `Confirm the dates for ${unagreed.map((s) => lower(s.text)).join(", ")}` });
  fixes.sort((a, b) => b.gain - a.gain);

  const title = p.title?.trim() || (p.futureState ? p.futureState.text.split(/[;.]/)[0]!.trim() : `${p.accountName} proposal`);
  const preparedFor = [eb, champ].filter(Boolean).map((s) => `${s!.name}${s!.title ? `, ${s!.title}` : ""}`).join(", and ");
  return {
    title, preparedFor, sections, claims, truth, fixes: fixes.slice(0, 3),
    totals: { annual: recurring, oneTime, value: valueAll, confirmedValue, paybackMonths: recurring && valueAll ? Math.round(((recurring + oneTime) / valueAll) * 12 * 10) / 10 : null,
      maxDiscount: Math.max(0, ...p.lines.map((l) => l.discountPct)) },
  };
}

