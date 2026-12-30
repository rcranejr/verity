/**
 * The account cockpit: the account thesis (a short story of why this account buys and grows),
 * how much of it the buyer has actually said or done (account evidence), the six chapters behind it,
 * and the gaps worth closing first. Rules only, so every number traces back to evidence.
 */
import { computeTruthScore, type EvidenceItem, type QuestionStatus } from "./truthScore.js";
import type { QuestionKey } from "./dealTruth.js";

export type ClaimStatus = "verified" | "claimed" | "inferred" | "at_risk";

export interface CockpitInput {
  accountName: string;
  deal: { id: string; name: string; amount: number; closeDate: string | null; repCategory: string | null } | null;
  evidence: EvidenceItem[];                      // the main deal's evidence, for the truth now and over time
  priorityText: string | null;
  prioritySource: string | null;                 // call, email... or "guess"
  annualValue: number;                           // sum of the plan's annual value items
  valueConfirmedShare: number;                   // share of that value the buyer confirmed, 0..1
  hasSnapshot: boolean;
  stakeholders: { name: string; title: string | null; confirmedRole: string | null; contacted: boolean; voices: number }[];
  committedSteps: number; totalSteps: number;
  mutualSteps: { status: string; buyerAgreed: boolean }[];
  capabilities: string[];                        // coverage of each capability: full, partial, none, unknown
  whiteSpace: { businessUnit: string; product: string; status: string; amount: number }[];
  initiatives: { title: string; status: string }[];
}

export interface Gap { id: string; chapter: string; title: string; gain: number; status: ClaimStatus; cta: string; target: "deal" | "build" | "mutual"; stake: string }

const WEIGHTS = { date: 2, goal: 2, cost: 2, champ: 1, signs: 2, expand: 1 } as const;
type ClaimId = keyof typeof WEIGHTS;

const fmtMoney = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M` : `$${Math.round(n / 1000)}K`);
const fmtDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const level = (title: string | null): "C-level" | "VP" | "Director" | "Other" =>
  !title ? "Other" : /\b(C[EFIOTR]O|Chief)\b/i.test(title) ? "C-level" : /\b(VP|Vice President|SVP|EVP)\b/i.test(title) ? "VP" : /\bDirector|Head of\b/i.test(title) ? "Director" : "Other";

function questionsAt(evidence: EvidenceItem[], at: Date) {
  const t = computeTruthScore(evidence.filter((e) => e.occurredAt <= at), undefined, at);
  return new Map(t.questions.map((q) => [q.key, q.status])) as Map<QuestionKey, QuestionStatus>;
}

const fromQuestion = (s: QuestionStatus | undefined, fallback: ClaimStatus): ClaimStatus =>
  s === "verified" ? "verified" : s === "at_risk" ? "at_risk" : s === "claimed" ? "claimed" : fallback;

function claimsAt(i: CockpitInput, q: Map<QuestionKey, QuestionStatus>) {
  const champ = i.stakeholders.find((s) => s.confirmedRole === "champion");
  const eb = i.stakeholders.find((s) => s.confirmedRole === "economic_buyer");
  const openSpace = i.whiteSpace.filter((w) => w.status === "open").reduce((a, w) => a + w.amount, 0);
  const inPipe = i.whiteSpace.filter((w) => w.status === "in_pipeline").reduce((a, w) => a + w.amount, 0);
  const grown = (i.deal?.amount ?? 0) + inPipe + openSpace;
  const claims: Record<ClaimId, { text: string; status: ClaimStatus; evidence: string; verify: string }> = {
    date: {
      text: i.deal?.closeDate ? `by ${fmtDate(i.deal.closeDate)}` : "this year",
      status: fromQuestion(q.get("process"), i.deal?.repCategory === "commit" ? "claimed" : "inferred"),
      evidence: "The close date stands on the buyer's close plan: how they buy, who signs, and how long legal takes.",
      verify: "The buyer walks you through every step between their yes and a signed contract.",
    },
    goal: {
      text: i.priorityText ? `to ${i.priorityText.replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase())}` : "to fix a problem they haven't named yet",
      status: fromQuestion(q.get("why_change"), i.priorityText && i.prioritySource && i.prioritySource !== "guess" ? "claimed" : "inferred"),
      evidence: "Their reason to change, in their own words.",
      verify: "The buyer describes the problem and what it costs them, on a call or in writing.",
    },
    cost: {
      text: i.annualValue ? `worth ${fmtMoney(i.annualValue)} a year to them` : "worth an amount nobody has put a number on",
      status: fromQuestion(q.get("worth"), i.valueConfirmedShare > 0 ? "claimed" : "inferred"),
      evidence: `${Math.round(i.valueConfirmedShare * 100)}% of the value in the plan is buyer-confirmed.`,
      verify: "The economic buyer states the number, or corrects yours.",
    },
    champ: {
      text: champ ? `${champ.name} champions it` : "nobody is championing it yet",
      status: fromQuestion(q.get("champion"), champ ? "claimed" : "inferred"),
      evidence: "A champion is someone who acts for you: sets up meetings, shares internal documents.",
      verify: "Your champion does something for the deal you didn't ask for.",
    },
    signs: {
      text: eb ? `${eb.name} signs` : "the signer is unknown",
      status: fromQuestion(q.get("decider"), eb ? "claimed" : "inferred"),
      evidence: "Who decides and pays, from the buyer.",
      verify: "The economic buyer says they sign, or the champion names who does.",
    },
    expand: {
      text: grown ? `it grows to ${fmtMoney(grown)}` : "it grows from there",
      status: i.initiatives.some((x) => x.status === "verified") && inPipe > 0 ? "claimed" : "inferred",
      evidence: `White space: ${fmtMoney(inPipe)} in pipeline, ${fmtMoney(openSpace)} open.`,
      verify: "A second business unit engages, or the buyer names the next initiative.",
    },
  };
  return claims;
}

function truthOf(claims: ReturnType<typeof claimsAt>) {
  const total = Object.values(WEIGHTS).reduce((a, b) => a + b, 0);
  const won = (Object.keys(claims) as ClaimId[]).filter((k) => claims[k].status === "verified").reduce((a, k) => a + WEIGHTS[k], 0);
  return Math.round((won / total) * 100);
}

export function accountCockpit(i: CockpitInput, now: Date) {
  const q = questionsAt(i.evidence, now);
  const claims = claimsAt(i, q);
  const truth = truthOf(claims);
  // Truth at the end of each of the last eight weeks: what the evidence said then.
  const trend = Array.from({ length: 8 }, (_, k) => {
    const at = new Date(now.getTime() - (7 - k) * 7 * 86_400_000);
    return { at: at.toISOString().slice(0, 10), truth: truthOf(claimsAt(i, questionsAt(i.evidence, at))) };
  });
  const v = (s: QuestionStatus | undefined) => (s === "verified" ? 1 : 0);
  const share = (n: number, d: number) => (d ? n / d : 0);
  const pct = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 100);
  const champ = i.stakeholders.find((s) => s.confirmedRole === "champion");
  const uncontactedExecs = i.stakeholders.filter((s) => !s.contacted && (level(s.title) === "C-level" || level(s.title) === "VP"));
  const openSpace = [...i.whiteSpace].filter((w) => w.status === "open").sort((a, b) => b.amount - a.amount);
  const byUnit = new Map<string, number>();
  for (const w of openSpace) byUnit.set(w.businessUnit, (byUnit.get(w.businessUnit) ?? 0) + w.amount);
  const topUnit = [...byUnit.entries()].sort((a, b) => b[1] - a[1])[0];

  const chapters = [
    { key: "world", title: "Their world", short: "World", public: true, pct: i.hasSnapshot ? 100 : 0,
      line: i.hasSnapshot ? "Kept current from filings, news and job posts" : "Run research to fill this in", next: i.hasSnapshot ? "Auto-updated" : "Run research" },
    { key: "goals", title: "Their goals", short: "Goals", public: false,
      pct: pct(share(v(q.get("why_change")) + i.initiatives.filter((x) => x.status === "verified").length, 1 + i.initiatives.length)),
      line: i.priorityText ?? "No goal in their words yet", next: i.initiatives.some((x) => x.status === "ask") ? "Ask about their new initiative" : "Confirm the goal" },
    { key: "value", title: "Why it matters", short: "Value", public: false,
      pct: q.get("worth") === "verified" ? 100 : pct(i.valueConfirmedShare),
      line: i.annualValue ? `${fmtMoney(i.annualValue)} a year${q.get("worth") === "verified" ? ", confirmed by the buyer" : " (not confirmed)"}` : "No value case yet", next: "Get the number in their words" },
    { key: "deciders", title: "Who decides", short: "Deciders", public: false,
      pct: pct((v(q.get("champion")) + v(q.get("decider")) + share(i.stakeholders.filter((s) => s.contacted).length, i.stakeholders.length)) / 3),
      line: `${champ ? `${champ.name} champions` : "No champion"}; ${uncontactedExecs.length ? `${uncontactedExecs.length} executive${uncontactedExecs.length === 1 ? "" : "s"} never contacted` : "every executive contacted"}`,
      next: uncontactedExecs.length ? `Meet ${uncontactedExecs[0]!.name}` : "Map the sign-off" },
    { key: "fit", title: "Where we fit", short: "Fit", public: false,
      pct: pct((v(q.get("criteria")) + share(i.capabilities.filter((c) => c === "full").length, i.capabilities.length) + (q.get("competition") === "at_risk" ? 0 : 1)) / 3),
      line: i.whiteSpace.length && !i.whiteSpace.some((w) => w.amount) ? `${openSpace.length} open ${openSpace.length === 1 ? "fit" : "fits"}, no deal sizes yet` : `${fmtMoney(i.whiteSpace.filter((w) => w.status === "in_pipeline").reduce((a, w) => a + w.amount, 0))} in pipeline, ${fmtMoney(openSpace.reduce((a, w) => a + w.amount, 0))} open`,
      next: topUnit ? `Open ${topUnit[0]}` : "Check the white space" },
    { key: "plan", title: "How we win", short: "Plan", public: false,
      pct: pct((v(q.get("process")) + share(i.committedSteps, i.totalSteps) + share(i.mutualSteps.filter((s) => s.buyerAgreed).length, i.mutualSteps.length)) / 3),
      line: q.get("process") === "verified" ? "Close plan confirmed by the buyer" : q.get("process") === "at_risk" ? "The buyer's close plan contradicts ours" : "Close plan not confirmed",
      next: "Review the mutual plan" },
  ];

  for (const c of chapters) if (c.pct >= 100 && !c.public) c.next = "Keep it current";
  const LABEL: Record<ClaimId, string> = { date: "Deciders", goal: "Goals", cost: "Value", champ: "Deciders", signs: "Deciders", expand: "Fit" };
  const GAP: Record<ClaimId, { title: string; cta: string; target: "deal" | "build" | "mutual" }> = {
    date: { title: "The buyer's close plan", cta: "Ask for the close plan", target: "deal" },
    goal: { title: "Their goal, in their words", cta: "Ask why now", target: "deal" },
    cost: { title: "What the problem costs them", cta: "Ask the economic buyer", target: "deal" },
    champ: { title: "A champion who acts for you", cta: "Test the champion", target: "deal" },
    signs: { title: "Who signs, in what order", cta: "Ask the champion", target: "deal" },
    expand: { title: "A second business unit", cta: "Start a Signal Sprint", target: "build" },
  };
  const gaps: Gap[] = (Object.keys(claims) as ClaimId[])
    .filter((k) => claims[k].status !== "verified" && (i.deal || k !== "date"))
    .map((k) => ({ id: k, chapter: LABEL[k], title: GAP[k].title, gain: WEIGHTS[k] * 10, status: claims[k].status, cta: GAP[k].cta, target: GAP[k].target,
      stake: k === "expand" ? `${fmtMoney(openSpace.reduce((a, w) => a + w.amount, 0))} white space` : i.deal ? `${fmtMoney(i.deal.amount)} deal` : "" }));
  gaps.sort((a, b) => Number(b.status === "at_risk") - Number(a.status === "at_risk") || b.gain - a.gain);
  // Always keep room for the most senior person nobody has met: they can reopen the decision.
  const execGaps: Gap[] = uncontactedExecs.slice(0, 1).map((s) => ({ id: `meet-${s.name}`, chapter: "Deciders", title: `${s.name}${s.title ? `, ${s.title.split(",")[0]}` : ""}: never met`,
    gain: 5, status: "inferred", cta: "Ask for an intro", target: "deal", stake: "Can reopen the decision" }));
  const topGaps = [...gaps.slice(0, 4 - execGaps.length), ...execGaps];
  const levels = ["C-level", "VP", "Director"] as const;
  const engagedLevels = levels.filter((l) => i.stakeholders.some((s) => s.contacted && level(s.title) === l)).length;
  const forecastable = q.get("process") === "verified";
  const mutualAgreed = i.mutualSteps.length > 0 && i.mutualSteps.some((s) => s.buyerAgreed);
  return {
    truth, trend, gained4w: truth - (trend[3]?.truth ?? truth),
    thesis: (Object.keys(claims) as ClaimId[]).map((k) => ({ id: k, ...claims[k], weight: WEIGHTS[k] })),
    chapters, gaps: topGaps, available: topGaps.reduce((a, g) => a + g.gain, 0),
    finish: [
      { label: "Forecastable", done: forecastable, detail: forecastable ? "Close plan buyer-confirmed: counts as Commit" : "Counts as Commit once the buyer verifies the close plan" },
      { label: "Co-signed", done: mutualAgreed, detail: mutualAgreed ? "The buyer has worked on the mutual plan" : "Share the mutual plan with the buyer" },
      { label: claims.expand.text.startsWith("it grows to ") ? `Grow to ${claims.expand.text.replace("it grows to ", "")}` : "Grow the account", done: false, detail: "Land, then open the next business unit" },
    ],
    levels: levels.map((l) => ({
      level: l,
      people: i.stakeholders.filter((s) => level(s.title) === l).map((s) => ({ name: s.name, title: s.title, contacted: s.contacted, strength: Math.min(5, s.voices) })),
    })),
    engagedLevels,
  };
}
export type Cockpit = ReturnType<typeof accountCockpit>;
