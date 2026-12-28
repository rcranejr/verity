/**
 * Account personality: what is usual for this kind of account, checked against what we know about this one.
 * Rules only, so every tag, move and warning can be traced back to a trait and a piece of evidence.
 *
 * 1. classify  places the account in the taxonomy, with a confidence and the clues behind it
 * 2. inherit   collects the traits from every level above it; a child's trait replaces the parent's with the same key
 * 3. resolve   checks each trait at the account: confirmed, expected, different here, or unknown
 * 4. moves / warnings / label  turn that into things the rep can act on
 */

export type TraitKind = "role" | "buying" | "step" | "calendar" | "trigger" | "measure" | "proof" | "objection";
export type TraitState = "confirmed" | "expected" | "different" | "unknown";

export interface VNode { id: string; parentId: string | null; key: string; name: string; level: "sector" | "vertical" | "sub"; naics: string[]; synonyms: string[]; sizeUnit: string | null; norms: Norms; status: string }
export interface Norms { cycleMonths?: [number, number]; groupSize?: [number, number]; pilot?: string; note?: string }
export interface VTrait { id: string; nodeId: string; key: string; kind: TraitKind; term: string; text: string; strength: "always" | "usual" | "sometimes"; minSize: number | null; maxSize: number | null; rule: { match?: string; months?: number[]; type?: string }; source: string | null; origin: string; status: string }

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthRange = (m: number[]) => (m.length ? (m.length === 1 ? MONTHS[m[0]! - 1]! : `${MONTHS[m[0]! - 1]}\u2013${MONTHS[m[m.length - 1]! - 1]}`) : "");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const has = (text: string, phrase: string) => phrase.trim().length > 1 && new RegExp(`(^|[^a-z0-9])${esc(phrase.toLowerCase())}([^a-z0-9]|$)`).test(text);
const safeRe = (src: string | undefined) => { if (!src) return null; try { return new RegExp(src, "i"); } catch { return null; } };

// ---------------------------------------------------------------------------------------------- classify

export interface ClassifyInput { name: string; industry: string | null; website: string | null; text: string; naics?: string | null }
export interface Classification { nodeId: string | null; confidence: number; clues: { src: string; text: string }[]; options: { nodeId: string; name: string; confidence: number }[] }

/** Leaf-most published node whose names best match the account. Industry counts most, then the name, then everything else we know. */
export function classify(input: ClassifyInput, nodes: VNode[]): Classification {
  const live = nodes.filter((n) => n.status === "published");
  const byId = new Map(live.map((n) => [n.id, n]));
  const fields = [
    { src: "CRM industry", text: (input.industry ?? "").toLowerCase(), w: 3 },
    { src: "Account name", text: input.name.toLowerCase(), w: 2 },
    { src: "Website", text: (input.website ?? "").toLowerCase().replace(/[-_.]/g, " "), w: 1 },
    { src: "Research and plan", text: input.text.toLowerCase(), w: 1 },
  ];
  const own = new Map<string, { score: number; hits: { src: string; text: string }[] }>();
  for (const n of live) {
    let score = 0; const hits: { src: string; text: string }[] = [];
    for (const f of fields) {
      const words = [n.name, ...n.synonyms].filter((w, i, all) => all.findIndex((x) => x.toLowerCase() === w.toLowerCase()) === i && has(f.text, w));
      if (words.length) { score += f.w * Math.min(2, words.length); hits.push({ src: f.src, text: `mentions \u201C${words.slice(0, 2).join("\u201D, \u201C")}\u201D` }); }
    }
    if (input.naics && n.naics.some((c) => input.naics!.startsWith(c))) { score += 4; hits.push({ src: "NAICS", text: `${input.naics} is in ${n.name}` }); }
    // One passing word in the research ("legal name", "retail price") says nothing about what the company does.
    own.set(n.id, score === 1 && hits[0]?.src === "Research and plan" ? { score: 0, hits: [] } : { score, hits });
  }
  const parentIds = new Set(live.map((n) => n.parentId).filter(Boolean));
  const total = (n: VNode): number => { let s = own.get(n.id)!.score; let p = n.parentId ? byId.get(n.parentId) : undefined; while (p) { s += own.get(p.id)!.score * 0.5; p = p.parentId ? byId.get(p.parentId) : undefined; } return s; };
  // A sub-vertical only wins when something points at it; otherwise its parent vertical is the honest answer.
  const ranked = live
    .filter((n) => n.level !== "sector" && (own.get(n.id)!.score > 0 || !parentIds.has(n.id)))
    .map((n) => ({ n, s: total(n) + (n.level === "sub" && own.get(n.id)!.score > 0 ? 0.5 : 0) }))
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  if (!ranked.length) return { nodeId: null, confidence: 0, clues: [], options: [] };
  const best = ranked[0]!, second = ranked.find((x) => x.n.id !== best.n.parentId && x.n.parentId !== best.n.id && x.n.id !== best.n.id);
  const margin = second ? (best.s - second.s) / best.s : 1;
  const conf = (s: number, m: number) => Math.max(5, Math.min(97, Math.round(38 + 36 * m + 23 * Math.min(1, s / 8))));
  const confidence = conf(best.s, margin);
  const chain: VNode[] = []; let c: VNode | undefined = best.n; while (c) { chain.unshift(c); c = c.parentId ? byId.get(c.parentId) : undefined; }
  // Most specific first, one line per source and phrase.
  const seen = new Set<string>();
  const clues = [...chain].reverse().flatMap((n) => own.get(n.id)!.hits).filter((h) => { const k = h.text; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 4);
  // Other places it could go, with a share of the confidence in proportion to how well each matched.
  const options = ranked.filter((x) => x.n.id !== best.n.parentId).slice(0, 3).map((x, i) => ({ nodeId: x.n.id, name: x.n.name,
    confidence: i === 0 ? confidence : Math.max(5, Math.min(confidence - 5, Math.round((100 - confidence) * (x.s / best.s)))) }));
  return { nodeId: best.n.id, confidence, clues, options };
}

// ---------------------------------------------------------------------------------------------- inherit

export function chainOf(nodeId: string, nodes: VNode[]): VNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: VNode[] = []; let c = byId.get(nodeId);
  while (c) { out.unshift(c); c = c.parentId ? byId.get(c.parentId) : undefined; }
  return out;
}

/** Every trait the node has, from the sector down. A lower level's trait with the same key replaces the one above. */
export function inherit(nodeId: string, nodes: VNode[], traits: VTrait[], opts: { includeDrafts?: boolean } = {}) {
  const chain = chainOf(nodeId, nodes);
  const out = new Map<string, VTrait & { fromNode: string; fromLevel: string }>();
  for (const n of chain) {
    for (const t of traits.filter((x) => x.nodeId === n.id && (x.status === "accepted" || (opts.includeDrafts && x.status === "draft")))) {
      out.set(t.key, { ...t, fromNode: n.name, fromLevel: n.level });
    }
  }
  const norms = chain.reduce<Norms>((a, n) => ({ ...a, ...n.norms }), {});
  const sizeUnit = [...chain].reverse().find((n) => n.sizeUnit)?.sizeUnit ?? null;
  return { chain, traits: [...out.values()], norms, sizeUnit };
}

// ---------------------------------------------------------------------------------------------- resolve

export interface AccountFacts {
  accountName: string;
  size: number | null;
  stakeholders: { name: string; title: string | null; contacted: boolean; role: string | null }[];
  steps: string[];                 // mutual plan steps, plan steps and plan history, as text
  signals: { headline: string }[];
  states: Map<string, { state: "different" | "confirmed"; note: string | null }>;
}
export interface Resolved {
  id: string; key: string; kind: TraitKind; term: string; text: string; strength: string; state: TraitState; evidence: string;
  fromNode: string; origin: string; source: string | null; rule: VTrait["rule"]; minSize: number | null; uses: string[];
}

const USES: Record<TraitKind, string[]> = {
  role: ["missing"], buying: ["missing"], step: ["missing", "forecast"], calendar: ["today", "forecast"],
  trigger: ["sprint", "proposal"], measure: ["proposal", "missing"], proof: ["proposal"], objection: ["missing"],
};

export function resolve(traits: ReturnType<typeof inherit>["traits"], f: AccountFacts): Resolved[] {
  return traits
    .filter((t) => f.size === null || ((t.minSize === null || f.size >= t.minSize) && (t.maxSize === null || f.size <= t.maxSize)))
    .map((t) => {
      const base = { id: t.id, key: t.key, kind: t.kind, term: t.term, text: t.text, strength: t.strength, fromNode: t.fromNode, origin: t.origin, source: t.source, rule: t.rule, minSize: t.minSize, uses: USES[t.kind] };
      const st = f.states.get(t.id);
      if (st) return { ...base, state: st.state as TraitState, evidence: st.note ?? (st.state === "different" ? "Marked not true here" : "Confirmed by the buyer") };
      const re = safeRe(t.rule.match);
      if (t.kind === "role" && re) {
        const who = f.stakeholders.filter((s) => s.title && re.test(s.title));
        const met = who.find((s) => s.contacted);
        if (met) return { ...base, state: "confirmed" as const, evidence: `${met.name}, ${met.title}, is engaged` };
        if (who[0]) return { ...base, state: "unknown" as const, evidence: `${who[0].name} (${who[0].title}) not met yet` };
        return { ...base, state: "unknown" as const, evidence: f.stakeholders.length ? "Nobody in this role mapped yet" : "No buying group mapped yet" };
      }
      if (t.kind === "step" && re) {
        const hit = f.steps.find((s) => re.test(s));
        return hit ? { ...base, state: "confirmed" as const, evidence: hit.length > 90 ? `${hit.slice(0, 88)}\u2026` : hit } : { ...base, state: "unknown" as const, evidence: "Not in the plan" };
      }
      if (t.kind === "trigger" && re) {
        const hit = f.signals.find((s) => re.test(s.headline));
        return hit ? { ...base, state: "confirmed" as const, evidence: hit.headline } : { ...base, state: "expected" as const, evidence: "Not seen yet" };
      }
      return { ...base, state: "expected" as const, evidence: t.kind === "calendar" && t.rule.months ? monthRange(t.rule.months) : "Not discussed yet" };
    });
}

// ---------------------------------------------------------------------------------------------- what the rep sees

export interface PersonalityMove {
  id: string; traitId: string; chapter: string; title: string; usual: string; why: string;
  person: string | null; channel: "email" | "meeting" | "call"; ask: string; subject: string;
}

const MASS = /(retail|manufacturing|software|saas|distribution|storage|brokerage|accounting|consulting|legal|trucking|services|logistics|grocery|health)$/i;
/** "Regional carrier" -> "regional carriers", "Specialty retail" -> "specialty retail companies". */
export const pluralName = (name: string) => (MASS.test(name.trim()) ? `${name} companies` : /y$/.test(name) ? `${name.slice(0, -1)}ies` : /s$/.test(name) ? name : `${name}s`).toLowerCase();
const plural = pluralName;
const first = (n: string | null | undefined) => (n ?? "").split(" ")[0] ?? "";
const lower1 = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
/** "Peak season (Oct–Dec): no rollouts" -> "no rollouts", so a sentence that already names the term doesn't repeat it. */
const afterColon = (s: string) => (s.includes(": ") ? s.slice(s.indexOf(": ") + 2) : s);

/** Up to three moves the profile adds to What's missing: people the buying group usually has, steps the plan usually has, and when budgets move. */
export function personalityMoves(r: Resolved[], f: AccountFacts, nodeName: string, sizeUnit: string | null, hasOpenDeal: boolean): PersonalityMove[] {
  const champ = f.stakeholders.find((s) => s.role === "champion") ?? f.stakeholders.find((s) => s.contacted) ?? null;
  const eb = f.stakeholders.find((s) => s.role === "economic_buyer") ?? champ;
  const them = plural(nodeName);
  const sizeNote = (t: Resolved) => (t.minSize ? ` over ${t.minSize.toLocaleString("en-US")} ${sizeUnit ?? ""}`.trimEnd() : "");
  const out: PersonalityMove[] = [];
  for (const t of r) {
    if (t.state !== "unknown" || t.strength === "sometimes") continue;
    if (t.kind === "role" && f.stakeholders.length) {
      const re = safeRe(t.rule.match);
      const who = re ? f.stakeholders.find((s) => s.title && re.test(s.title) && !s.contacted) : undefined;
      const target = who ? `${who.name}` : `your ${t.term}`;
      out.push({ id: `trait:${t.id}`, traitId: t.id, chapter: "Deciders",
        title: who ? `${who.name} (${who.title?.split(",")[0]}) hasn\u2019t been met` : `No ${t.term} in the buying group`,
        usual: `Usual for ${them}${sizeNote(t)}: ${lower1(t.text)}.`,
        why: `${t.text} at most ${them}${sizeNote(t)}. ${who ? `${who.name} is on the account but hasn\u2019t been in a meeting.` : "Nobody in that role is mapped yet."}`,
        person: champ?.name ?? null, channel: "call",
        subject: `Bringing ${who ? first(who.name) : `your ${t.term}`} in`,
        ask: `${first(champ?.name) || "Hi"}, at ${them} your size, ${lower1(t.text)}. Could you introduce us to ${target} so nothing surprises them late?` });
    } else if (t.kind === "step") {
      out.push({ id: `trait:${t.id}`, traitId: t.id, chapter: "Plan", title: `No ${t.term.toLowerCase()} in the plan`,
        usual: `Usual for ${them}: ${lower1(t.text)}.`, why: `${t.text} at most ${them}. It isn\u2019t in the mutual plan, so the close date may be missing a step.`,
        person: champ?.name ?? null, channel: "meeting", subject: `Adding a ${t.term.toLowerCase()} step`,
        ask: `${first(champ?.name) || "Hi"}, most ${them} start with ${lower1(t.text)}. Should we add that to our plan, and who on your side would run it?` });
    }
  }
  const budget = r.find((t) => t.kind === "calendar" && t.rule.type === "budget" && t.state === "expected");
  if (budget && hasOpenDeal && eb) {
    out.push({ id: `trait:${budget.id}`, traitId: budget.id, chapter: "Deciders", title: "When their budget is released",
      usual: `Usual for ${them}: ${lower1(budget.text)}.`, why: `${budget.text} at most ${them}. Nobody at ${f.accountName} has said when theirs is, and the close date depends on it.`,
      person: eb.name, channel: "email", subject: "One date to check",
      ask: `${first(eb.name)}, at most ${them}, ${lower1(budget.text)}. When does that happen at ${f.accountName}, and does this fit inside it?` });
  }
  return out.slice(0, 3);
}

export interface Warning { kind: "timing" | "cycle"; text: string; traitId: string | null }

/** The close date against what is normal for this kind of account: blackout months and cycle length. */
export function personalityWarnings(r: Resolved[], norms: Norms, nodeName: string, deal: { closeDate: string | null; startedAt: Date | null } | null): Warning[] {
  if (!deal?.closeDate) return [];
  const out: Warning[] = [];
  const close = new Date(`${deal.closeDate}T12:00:00Z`);
  const them = plural(nodeName);
  const dateText = close.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  for (const t of r) {
    if (t.kind !== "calendar" || t.rule.type !== "blackout" || t.state === "different" || !t.rule.months?.includes(close.getUTCMonth() + 1)) continue;
    out.push({ kind: "timing", traitId: t.id, text: `The close date is ${dateText}, in ${t.term.toLowerCase()} (${monthRange(t.rule.months)}) for most ${them}: ${lower1(afterColon(t.text))}.` });
  }
  if (deal.startedAt && norms.cycleMonths) {
    const days = Math.round((close.getTime() - deal.startedAt.getTime()) / 86_400_000);
    const [lo, hi] = norms.cycleMonths;
    if (days > 0 && days < lo * 30 * 0.6) {
      const pilot = r.find((t) => t.kind === "step" && /pilot/i.test(t.term));
      out.push({ kind: "cycle", traitId: pilot?.id ?? null,
        text: `Planned at ${Math.max(1, Math.round(days / 7))} weeks from first conversation to signature. ${nodeName} deals usually take ${lo}\u2013${hi} months${norms.pilot === "usual" ? ", with a pilot" : ""}.${pilot && pilot.state !== "confirmed" ? " There\u2019s no pilot step in the plan." : ""}` });
    }
  }
  return out;
}

/** The one line under the account name: the vertical, how they buy, and the month that matters most. */
export function personalityLabel(r: Resolved[], nodeName: string): string {
  const parts = [nodeName];
  const buying = r.find((t) => t.kind === "buying" && t.state !== "different");
  if (buying) parts.push(`${buying.term.toLowerCase()} buyer`);
  const budget = r.find((t) => t.kind === "calendar" && t.rule.type === "budget" && t.state !== "different");
  if (budget?.rule.months) parts.push(`budgets set ${monthRange(budget.rule.months)}`);
  const black = r.find((t) => t.kind === "calendar" && t.rule.type === "blackout" && t.state !== "different");
  if (black?.rule.months) parts.push(`${black.term.toLowerCase()} ${monthRange(black.rule.months)}`);
  return parts.join(" \u00b7 ");
}

/** Which trigger trait a signal matches, so Signal Sprint can rank and tag it. */
export function triggerFor(traits: { id: string; kind: string; term: string; rule: { match?: string } }[], headline: string) {
  return traits.find((t) => t.kind === "trigger" && safeRe(t.rule.match)?.test(headline)) ?? null;
}

// ---------------------------------------------------------------------------------------------- benchmarks

export interface Benchmarks { source: "yours" | "research"; closed: number; winRate: number | null; cycleMonths: [number, number] | number | null; pilotShare: number | null; note: string }

/** The customer's own numbers once there are 15 closed deals in the vertical; Selverity's researched norms until then. */
export function benchmarks(closed: { won: boolean; days: number | null; hadPilot: boolean }[], norms: Norms): Benchmarks {
  if (closed.length >= 15) {
    const days = closed.filter((d) => d.won && d.days !== null).map((d) => d.days!).sort((a, b) => a - b);
    const won = closed.filter((d) => d.won);
    return { source: "yours", closed: closed.length, winRate: Math.round((won.length / closed.length) * 100),
      cycleMonths: days.length ? Math.round((days[Math.floor(days.length / 2)]! / 30) * 10) / 10 : null,
      pilotShare: won.length ? Math.round((won.filter((d) => d.hadPilot).length / won.length) * 100) : null,
      note: `From your ${closed.length} closed deals in this vertical.` };
  }
  return { source: "research", closed: closed.length, winRate: null, cycleMonths: norms.cycleMonths ?? null, pilotShare: null,
    note: `${closed.length} closed deal${closed.length === 1 ? "" : "s"} here so far. Selverity uses researched norms until there are 15.` };
}
