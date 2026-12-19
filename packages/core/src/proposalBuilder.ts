/**
 * The visual proposal: the facts each section draws (numbers, charts, quotes), the two formats, and the rep's edits.
 * Facts come only from the deal. Each fact carries whether the buyer said it ("said") or it is our estimate ("ours"),
 * so the rep can see sources and the buyer copy can leave them out.
 */
import type { ProposalInput, SegKind } from "./proposal.js";

export type Format = "one" | "full";
export type Layout = "numbers" | "chart" | "quote" | "text" | "tiles" | "table" | "timeline";
export interface LayoutItem { key: string; hidden?: boolean; heading?: string; text?: string; layout?: Layout; locked?: boolean; title?: string }
export interface LibraryItem { id: string; kind: "story" | "security" | "team" | "terms" | "custom"; title: string; body: string; stat: string | null; required: boolean }

export interface Fact<T = string> { value: T; kind: SegKind }
export interface ProposalFacts {
  accountName: string; title: string; preparedFor: string; dateLabel: string;
  waiting: { weekly: number; kind: SegKind; sinceFirstMet: number | null; firstMet: string | null; byClose: number | null; closeLabel: string | null; points: number[]; todayIndex: number } | null;
  today: Fact[]; after: Fact[];
  solution: { words: string | null; who: string | null; capability: string; proof: string | null }[];
  value: { total: number; confirmed: number; investment: number; investmentIsInitial: boolean; paybackMonths: number | null; yearOneMultiple: number | null; kind: SegKind;
    quote: { text: string; who: string } | null } | null;
  roi: { drivers: { label: string; amount: number; calc: string | null; kind: SegKind }[]; total: number; confirmed: number; investment: number; oneTime: number;
    net: number; paybackMonths: number | null; roi3: number | null; net3: number; confirmedOnly: { net: number; roi3: number | null; paybackMonths: number | null } } | null;
  whyNow: { events: { label: string; date: string; when: "past" | "today" | "future" }[]; weekly: number | null; sinceFirstMet: number | null; byClose: number | null } | null;
  whyUs: { rows: { label: string; us: string; today: string }[] } | null;
  pricing: { lines: { product: string; unit: string | null; qty: number; net: number; recurring: boolean; discountPct: number }[]; annual: number; oneTime: number;
    years: { label: string; cost: number; value: number }[]; phased: { price: number; days: number; scope: string | null; annual: number } | null } | null;
  plan: { steps: { text: string; date: string | null; iso: string | null; agreed: boolean }[]; ask: string | null } | null;
  next: { text: string; date: string | null } | null;
}

export interface SectionDef { key: string; name: string; layouts: Layout[]; weight: number }
export const SECTIONS: Record<string, SectionDef> = {
  cover: { key: "cover", name: "Cover", layouts: ["numbers"], weight: 0 },
  waiting: { key: "waiting", name: "Cost of waiting", layouts: ["numbers", "chart", "text"], weight: 17 },
  today_after: { key: "today_after", name: "Today and after", layouts: ["numbers", "text"], weight: 20 },
  solution: { key: "solution", name: "The solution", layouts: ["tiles", "quote", "text"], weight: 16 },
  value: { key: "value", name: "The value", layouts: ["numbers", "chart", "quote", "text"], weight: 21 },
  why_now: { key: "why_now", name: "Why now", layouts: ["timeline", "numbers", "text"], weight: 22 },
  roi: { key: "roi", name: "ROI and value", layouts: ["chart", "numbers", "text"], weight: 34 },
  why_us: { key: "why_us", name: "Why us", layouts: ["table", "text"], weight: 24 },
  pricing: { key: "pricing", name: "Pricing schedule", layouts: ["table"], weight: 30 },
  plan: { key: "plan", name: "Plan and next steps", layouts: ["timeline", "text"], weight: 24 },
  next: { key: "next", name: "Next step", layouts: ["text"], weight: 7 },
};
export const DEFAULT_ORDER: Record<Format, string[]> = {
  one: ["waiting", "today_after", "solution", "value", "next"],
  full: ["cover", "why_now", "today_after", "solution", "roi", "why_us", "pricing", "plan"],
};

const DAY = 86_400_000;
export const moneyShort = (n: number) => (Math.abs(n) >= 1_000_000 ? `$${(Math.round(n / 10_000) / 100).toString()}M` : `$${Math.round(n / 1000)}K`);
const short = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const sentences = (s: string) => s.split(/(?<=[.!?])\s+|;\s*/).map((x) => x.trim().replace(/[.;]$/, "")).filter(Boolean);
const cap = (s: string) => s.replace(/^./, (c) => c.toUpperCase());

export interface FactsExtra {
  now: Date;
  firstMet: Date | null;
  closeDate: string | null;           // YYYY-MM-DD
  initialAmount: number | null;
  useInitial: boolean;                // the one-pager shows the starting number
  ebQuote: { text: string; who: string } | null;
  stepsIso: (string | null)[];        // due dates of input.steps, as YYYY-MM-DD
  initiativeDates: (string | null)[]; // created dates of input.initiatives
  title: string;
  preparedFor: string;
}

export function proposalFacts(p: ProposalInput, x: FactsExtra): ProposalFacts {
  const total = p.valueItems.reduce((a, v) => a + v.amount, 0);
  const confirmed = p.valueItems.filter((v) => v.confirmed).reduce((a, v) => a + v.amount, 0);
  const allSaid: SegKind = total > 0 && confirmed === total ? "said" : "ours";
  const net = (l: ProposalInput["lines"][number]) => l.qty * l.listPrice * (1 - l.discountPct / 100);
  const annual = p.lines.filter((l) => l.recurring).reduce((a, l) => a + net(l), 0);
  const oneTime = p.lines.filter((l) => !l.recurring).reduce((a, l) => a + net(l), 0);
  const weekly = total / 52;
  const close = x.closeDate ? new Date(`${x.closeDate}T12:00:00Z`) : null;
  const weeksSince = x.firstMet ? Math.max(0, Math.floor((x.now.getTime() - x.firstMet.getTime()) / (7 * DAY))) : null;
  const weeksTo = close ? Math.max(0, Math.ceil((close.getTime() - x.now.getTime()) / (7 * DAY))) : null;
  const sinceFirstMet = weeksSince !== null ? Math.round(weeksSince * weekly) : null;
  const byClose = weeksTo !== null ? Math.round((weeksSince ?? 0) * weekly + weeksTo * weekly) : null;
  const span = (weeksSince ?? 0) + (weeksTo ?? 4);
  const points = Array.from({ length: 6 }, (_, i) => Math.round((span * weekly * i) / 5));
  const payback = (inv: number, val: number) => (inv && val ? Math.round(((inv) / val) * 12 * 10) / 10 : null);
  const roi3 = (val: number) => (annual ? Math.round(((val * 3 - (annual * 3 + oneTime)) / (annual * 3 + oneTime)) * 100) : null);
  const plan = p.steps.map((s, i) => ({ s, iso: x.stepsIso[i] ?? null })).filter(({ s }) => !s.done);
  const nextStep = plan.find(({ s }) => !s.agreed) ?? plan[0];
  const investment = x.useInitial && x.initialAmount ? x.initialAmount : annual;

  return {
    accountName: p.accountName, title: x.title, preparedFor: x.preparedFor, dateLabel: x.now.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }),
    waiting: total > 0 ? { weekly: Math.round(weekly), kind: allSaid, sinceFirstMet, firstMet: x.firstMet ? x.firstMet.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }) : null,
      byClose, closeLabel: close ? short(close) : null, points, todayIndex: span ? Math.round(((weeksSince ?? 0) / span) * 5) : 0 } : null,
    today: p.currentState ? sentences(p.currentState.text).slice(0, 3).map((t) => ({ value: cap(t), kind: (p.currentState!.sourced ? "said" : "ours") as SegKind })) : [],
    after: p.futureState ? sentences(p.futureState.text).slice(0, 3).map((t) => ({ value: cap(t), kind: (p.futureState!.sourced ? "said" : "ours") as SegKind })) : [],
    solution: p.story.length ? p.story.slice(0, 3).map((s) => ({ words: s.words, who: s.who, capability: s.capability.split(/[,;]| so /)[0]!.trim(), proof: null }))
      : p.capabilities.filter((c) => c.coverage === "full").slice(0, 3).map((c) => ({ words: null, who: null, capability: c.capability, proof: null })),
    value: total > 0 ? { total, confirmed, investment, investmentIsInitial: x.useInitial && !!x.initialAmount, paybackMonths: payback(investment, total),
      yearOneMultiple: investment ? Math.round((total / investment) * 10) / 10 : null, kind: allSaid, quote: x.ebQuote } : null,
    roi: total > 0 ? { drivers: p.valueItems.map((v) => ({ label: v.label, amount: v.amount, calc: null, kind: (v.confirmed ? "said" : "ours") as SegKind })),
      total, confirmed, investment: annual, oneTime, net: total - annual, paybackMonths: payback(annual + oneTime, total), roi3: roi3(total), net3: Math.round(total * 3 - annual * 3 - oneTime),
      confirmedOnly: { net: confirmed - annual, roi3: roi3(confirmed), paybackMonths: payback(annual + oneTime, confirmed) } } : null,
    whyNow: {
      events: [
        ...p.initiatives.map((i, n) => ({ i, d: x.initiativeDates[n] })).filter(({ i }) => i.verified).slice(0, 2).map(({ i, d }) => ({ label: i.title, date: d ? short(new Date(`${d}T12:00:00Z`)) : "", when: "past" as const })),
        { label: "Today", date: short(x.now), when: "today" as const },
        ...plan.slice(0, 2).filter(({ iso }) => iso).map(({ s, iso }) => ({ label: s.text, date: short(new Date(`${iso}T12:00:00Z`)), when: "future" as const })),
        ...(close ? [{ label: "Target go-ahead", date: short(close), when: "future" as const }] : []),
      ],
      weekly: total ? Math.round(weekly) : null, sinceFirstMet, byClose,
    },
    whyUs: p.capabilities.length ? { rows: [
      ...p.capabilities.map((c) => ({ label: c.capability, us: c.coverage === "full" ? "Yes" : c.coverage === "partial" ? "Partly" : c.coverage === "none" ? "Not today" : "To confirm", today: "No" })),
      ...(total ? [{ label: "Cost of waiting", us: "$0", today: `${moneyShort(total)} a year` }] : []),
    ] } : null,
    pricing: p.lines.length ? { lines: p.lines.map((l) => ({ product: l.product, unit: l.unit, qty: l.qty, net: Math.round(net(l)), recurring: l.recurring, discountPct: l.discountPct })), annual, oneTime,
      years: [1, 2, 3].map((y) => ({ label: `Year ${y}`, cost: Math.round(annual + (y === 1 ? oneTime : 0)), value: total })),
      phased: p.phased ? { ...p.phased, annual } : null } : null,
    plan: plan.length ? { steps: plan.slice(0, 6).map(({ s, iso }) => ({ text: s.text, date: s.due, iso, agreed: s.agreed })), ask: nextStep ? `${nextStep.s.text}${nextStep.s.due ? ` by ${nextStep.s.due}` : ""}.` : null } : null,
    next: nextStep ? { text: nextStep.s.text, date: nextStep.s.due } : null,
  };
}

/** The sections of one format, in the rep's order, with library sections the company requires added to the full proposal. */
export function resolveSections(items: LayoutItem[] | undefined, format: Format, library: LibraryItem[]) {
  const base: LayoutItem[] = items?.length ? items : DEFAULT_ORDER[format].map((key) => ({ key }));
  const list = base.filter((i) => SECTIONS[i.key] || (i.key.startsWith("lib:") && library.some((l) => `lib:${l.id}` === i.key)) || i.key.startsWith("custom:"));
  if (format === "full") for (const l of library.filter((x) => x.required)) if (!list.some((i) => i.key === `lib:${l.id}`)) list.push({ key: `lib:${l.id}` });
  return list.map((i) => {
    const def = SECTIONS[i.key];
    const lib = i.key.startsWith("lib:") ? library.find((l) => `lib:${l.id}` === i.key) : undefined;
    const layouts: Layout[] = def ? def.layouts : lib?.kind === "story" ? ["numbers", "text"] : ["text"];
    return {
      key: i.key, hidden: !!i.hidden, locked: !!i.locked, required: !!lib?.required,
      name: def?.name ?? lib?.title ?? i.title ?? "Your section",
      heading: i.heading ?? null, text: i.text ?? null, layout: i.layout && layouts.includes(i.layout) ? i.layout : layouts[0]!, layouts,
      source: def ? (i.heading || i.text ? "edited" : "deal") : lib ? "library" : "custom",
      library: lib ? { kind: lib.kind, title: lib.title, body: lib.body, stat: lib.stat } : null,
    };
  });
}
export type ResolvedSection = ReturnType<typeof resolveSections>[number];

/** How full the one page is, from each section's usual height and any text the rep wrote. Over 100 spills onto a second page. */
export function onePageFill(sections: ResolvedSection[]) {
  const header = 12;
  return Math.round(header + sections.filter((s) => !s.hidden).reduce((a, s) =>
    a + (s.layout === "text" || !SECTIONS[s.key] ? 6 + Math.ceil(((s.text ?? s.library?.body ?? "").length || 120) / 95) * 2.6 : SECTIONS[s.key]!.weight), 0));
}
