import type { QuestionKey } from "./dealTruth.js";
import type { GapStatus } from "./today.js";

/**
 * A deal from the buyer's chair: the seven things people ask themselves before they buy, in the order they ask them.
 * Each one is answered by the same proof as everywhere else in Selverity, so nothing new counts as confirmed here.
 */
export type BuyerStepKey = "worth_fixing" | "matters" | "works_here" | "agree" | "money" | "start" | "paid_off";
export interface BuyerStep { key: BuyerStepKey; /** What the buyer is asking themselves. */ question: string; /** Deal Proof questions that settle it. */ proof: QuestionKey[]; /** What helps them past it. */ help: string }

export const BUYER_PATH: BuyerStep[] = [
  { key: "worth_fixing", question: "Is this worth fixing?", proof: ["why_change"], help: "Let them say the problem out loud." },
  { key: "matters", question: "What matters most to me?", proof: ["criteria"], help: "Ask, then leave out everything else." },
  { key: "works_here", question: "Will it work here?", proof: [], help: "Show it with their own setup." },
  { key: "agree", question: "Can I get everyone to agree?", proof: ["decider", "champion"], help: "Give them one page they can pass on." },
  { key: "money", question: "Is it worth the money?", proof: ["worth"], help: "Work out the number with them." },
  { key: "start", question: "How do we start?", proof: ["process", "why_now"], help: "Count back from their date." },
  { key: "paid_off", question: "Did it pay off?", proof: [], help: "Go back to what they said they wanted." },
];
/** The question to ask a person, in one line. */
export const WHAT_MATTERS = "What matters most to you?";

/** The buyer's question behind a Deal Proof question. Who else they're looking at is ours to know, so it has none. */
export const buyerStepFor = (key: string | null): BuyerStep | null => BUYER_PATH.find((s) => (s.proof as string[]).includes(key ?? "")) ?? null;

const RANK: Record<GapStatus, number> = { at_risk: 0, missing: 1, claimed: 2, verified: 3 };
const worst = (xs: GapStatus[]): GapStatus => xs.reduce((a, b) => (RANK[b] < RANK[a] ? b : a), "verified" as GapStatus);

export interface PathInput { statuses: Partial<Record<string, GapStatus>>; /** The technical list, when an engineer is on the deal. */ technical?: GapStatus[]; isClosed?: boolean; isWon?: boolean }
export interface PathStep { key: BuyerStepKey; question: string; help: string; status: GapStatus; /** Nothing on this deal tracks it, so it never holds the deal back. */ untracked: boolean }
export interface PathState { steps: PathStep[]; /** Where the buyer is, or null on a lost deal. */ current: BuyerStepKey | null }

/** Where the buyer is: whatever went backwards first, then the earliest question they haven't settled in their own words. */
export function buyerPath(i: PathInput): PathState {
  const steps = BUYER_PATH.map((s): PathStep => {
    const tech = s.key === "works_here" ? i.technical ?? [] : [];
    const untracked = !s.proof.length && !tech.length && s.key !== "paid_off";
    const status = s.key === "paid_off" ? "missing" : s.proof.length ? worst(s.proof.map((k) => i.statuses[k] ?? "missing")) : tech.length ? worst(tech) : "missing";
    return { key: s.key, question: s.question, help: s.help, status, untracked };
  });
  if (i.isClosed) return { steps, current: i.isWon ? "paid_off" : null };
  const open = steps.filter((s) => s.key !== "paid_off" && !s.untracked && s.status !== "verified");
  return { steps, current: (open.find((s) => s.status === "at_risk") ?? open[0] ?? steps.find((s) => s.key === "start")!).key };
}

// ------------------------------------------------------------------------------------------------ the people

export interface PathWord { speaker: string | null; questionKey: string; status: string; text: string; /** The text is exactly what they said, not a summary of it. */ quoted?: boolean; at: string }
export interface PathPerson { name: string; title: string | null }
export interface BuyerPerson {
  name: string; title: string | null;
  /** What this person said matters most, and whether they said it themselves or the rep noted it. */
  matters: { text: string; confirmed: boolean; quoted: boolean } | null;
  /** The buyer's question to help this person with next, and why. Null once they've settled their part. */
  next: { step: BuyerStepKey; question: string; why: "changed" | "not_heard" } | null;
  heard: boolean; lastAt: string | null;
}

/** "Dana Ortiz (VP Ops)" and "Dana Ortiz" are one person. "Buyer" on its own is nobody. */
const nameOf = (s: string) => s.replace(/\s*\([^)]*\)\s*$/, "").trim();
const titleIn = (s: string) => /\(([^)]+)\)\s*$/.exec(s)?.[1]?.trim() ?? null;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** What everyone answers for themselves. The rest only needs one person to answer it. */
const PERSONAL: BuyerStepKey[] = ["worth_fixing", "matters"];

/** Everyone on the buyer's side: what matters most to them, and what to help them with next. People we've heard from come first. */
export function buyerPeople(words: PathWord[], known: PathPerson[] = []): BuyerPerson[] {
  const people: { name: string; title: string | null; words: PathWord[] }[] = [];
  const add = (name: string, title: string | null) => {
    const short = !name.includes(" ");
    const full = people.filter((p) => same(p.name, name) || (short && same(p.name.split(" ")[0]!, name)));
    if (full.length === 1) { full[0]!.title ??= title; return full[0]!; }
    const p = { name, title, words: [] as PathWord[] };
    people.push(p);
    return p;
  };
  const said = words.filter((w) => w.speaker && nameOf(w.speaker) && !/\bbuyer\b/i.test(w.speaker)).sort((a, b) => b.at.localeCompare(a.at));
  for (const k of known) add(nameOf(k.name), k.title);
  // Full names first, so "Priya" on its own finds Priya Shah.
  for (const w of [...said].sort((a, b) => Number(nameOf(b.speaker!).includes(" ")) - Number(nameOf(a.speaker!).includes(" ")))) add(nameOf(w.speaker!), titleIn(w.speaker!)).words.push(w);

  return people.map((p) => {
    const mine = [...p.words].sort((a, b) => b.at.localeCompare(a.at));
    const own = mine.filter((w) => w.status === "verified"), settled = (s: BuyerStep) => own.some((w) => (s.proof as string[]).includes(w.questionKey));
    // A doubt stands until the same person says something newer on the same question.
    const doubt = mine.find((w) => w.status === "contradicted" && !own.some((o) => o.questionKey === w.questionKey && o.at > w.at));
    const back = doubt ? buyerStepFor(doubt.questionKey) : null;
    const todo = back ?? BUYER_PATH.find((s) => PERSONAL.includes(s.key) && !settled(s)) ?? null;
    const m = own.find((w) => w.questionKey === "criteria") ?? mine.find((w) => w.questionKey === "criteria" && w.status === "claimed");
    return {
      name: p.name, title: p.title, matters: m ? { text: m.text, confirmed: m.status === "verified", quoted: m.status === "verified" && !!m.quoted } : null,
      next: todo ? { step: todo.key, question: todo.question, why: back ? "changed" as const : "not_heard" as const } : null,
      heard: mine.some((w) => w.status !== "claimed"), lastAt: mine[0]?.at ?? null,
    };
  }).sort((a, b) => Number(b.heard) - Number(a.heard) || (b.lastAt ?? "").localeCompare(a.lastAt ?? "") || a.name.localeCompare(b.name));
}

/** Who to ask: the person who raised the doubt, else someone who hasn't answered it for themselves, else whoever we hear from most lately. */
export function whoToAsk(people: BuyerPerson[], key: string | null): BuyerPerson | null {
  const step = buyerStepFor(key), heard = people.filter((p) => p.heard);
  if (!step) return heard[0] ?? null;
  return heard.find((p) => p.next?.step === step.key && p.next.why === "changed") ?? heard.find((p) => p.next?.step === step.key) ?? heard[0] ?? null;
}

/** A deal in one line from the buyer's chair: the question they're on, who to go to, and what matters most to that person. */
export interface BuyerNow { step: BuyerStepKey; question: string; help: string; changed: boolean; who: { name: string; title: string | null } | null; matters: { text: string; confirmed: boolean } | null }
export function buyerNow({ path, people }: { path: PathState; people: BuyerPerson[] }): BuyerNow | null {
  const at = path.steps.find((s) => s.key === path.current), def = BUYER_PATH.find((s) => s.key === path.current);
  if (!at || !def) return null;
  const who = whoToAsk(people, def.proof[0] ?? null);
  return { step: at.key, question: at.question, help: at.help, changed: at.status === "at_risk", who: who && { name: who.name, title: who.title }, matters: who?.matters ? { text: who.matters.text, confirmed: who.matters.confirmed } : null };
}

// ------------------------------------------------------------------------------------------------ the two sides

/** Which side of the deals a person is looking from: our stages and calls, or the buyer's questions. */
export type Side = "ours" | "buyer";
export interface OurSide { /** The rep's forecast call. */ call: string | null; stage: string; /** Open sales stages, in order. */ stages: { key: string; label: string }[]; closeLabel?: string | null }
/** Where our side is further along than the buyer: what we say, and the question they may still be on. */
export interface SidesApart { ours: string; question: string; line: string }

const EARLY: BuyerStepKey[] = ["worth_fixing", "matters", "works_here"];
/**
 * Our side against the buyer's. We're ahead when we call Commit before they're down to how to start, or when we're in a late
 * stage or Best case while they're still working out the basics. Null when the two sides fit.
 */
export function sidesApart(us: OurSide, buyer: Pick<BuyerNow, "step" | "question" | "changed"> | null): SidesApart | null {
  if (!buyer || buyer.step === "paid_off") return null;
  const at = us.stages.findIndex((s) => s.key === us.stage), late = at >= 0 && at >= us.stages.length - (us.stages.length >= 4 ? 2 : 1);
  const early = EARLY.includes(buyer.step), by = us.closeLabel ? ` for ${us.closeLabel}` : "";
  const ours = us.call === "commit" && (buyer.step !== "start" || buyer.changed) ? `We say Commit${by}` : late && early ? `We\u2019re at ${us.stages[at]!.label}` : us.call === "best_case" && early ? `We say Best case${by}` : null;
  return ours ? { ours, question: buyer.question, line: `${ours}. They may ${buyer.changed ? "be back to" : "still be"} asking \u201c${buyer.question}\u201d` } : null;
}
