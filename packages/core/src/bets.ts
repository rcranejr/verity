import type { QuestionKey } from "./dealTruth.js";
import { DEFAULT_ASKS } from "./today.js";
import type { Motion } from "./whiteSpace.js";

/**
 * A plan is a few bets, one per part of the account. Claude points at sentences and suggests words. The rules here
 * decide how a bet is labelled, how far it has got, what comes next and which account needs the rep today.
 */
export type BetStage = "hunch" | "heard" | "confirmed";
export type BetLabel = "go" | "careful" | "explore";
/** Something said in plain words, and the sentence it rests on. */
export interface Backed { text: string; quote: string; url: string | null; title: string | null }
export interface Against extends Backed { /** Someone else already does this job there, or it rules us out. */ blocks: boolean }

const DAY = 86_400_000;

/** Go now needs a dated reason to write and two different sentences behind it. Anything already in the way means go carefully. */
export function betLabel(b: { whyNow: Backed | null; reasons: Backed[]; against: Against[] }): BetLabel {
  if (b.against.some((a) => a.blocks)) return "careful";
  const quotes = new Set([...b.reasons, ...(b.whyNow ? [b.whyNow] : [])].map((r) => r.quote.toLowerCase().trim()));
  return b.whyNow && quotes.size >= 2 ? "go" : "explore";
}
const LABEL_ORDER: Record<BetLabel, number> = { go: 0, careful: 1, explore: 2 };
export const rankBets = <T extends { label: BetLabel; stage: BetStage; reasons: Backed[] }>(bets: T[]): T[] => {
  const far = { confirmed: 0, heard: 1, hunch: 2 };
  return [...bets].sort((a, b) => far[a.stage] - far[b.stage] || LABEL_ORDER[a.label] - LABEL_ORDER[b.label] || b.reasons.length - a.reasons.length);
};

/**
 * Hunch: only public research. Heard: a buyer talked. Confirmed: the buyer agreed, in their own words, that it's a
 * problem worth fixing. A rep's note can take a bet to Heard, never to Confirmed.
 */
export function betStage(i: { talked: boolean; buyerSpoke: boolean; problemConfirmed: boolean }): BetStage {
  return i.problemConfirmed ? "confirmed" : i.talked || i.buyerSpoke ? "heard" : "hunch";
}

export interface Touch { kind: "sent" | "warm" | "replied"; outcome: "talked" | "referred" | "no" | null; person: string | null; at: Date }
export type OutreachKey = "first" | "share" | "second" | "change" | "stop";
export interface Outreach { step: OutreachKey; sent: number; dueAt: Date | null; due: boolean }
/** Days after the first message. */
export const FOLLOW_UPS: { step: Exclude<OutreachKey, "first" | "stop">; day: number }[] = [{ step: "share", day: 4 }, { step: "second", day: 9 }, { step: "change", day: 16 }];

/** Where outreach on one bet stands. A reply starts the count again. */
export function outreach(touches: Touch[], now: Date): Outreach {
  const all = [...touches].sort((a, b) => a.at.getTime() - b.at.getTime());
  const lastReply = all.map((t) => t.kind).lastIndexOf("replied");
  const sent = all.slice(lastReply + 1).filter((t) => t.kind === "sent");
  if (!sent.length) return { step: "first", sent: 0, dueAt: null, due: true };
  const next = FOLLOW_UPS[sent.length - 1];
  if (!next) return { step: "stop", sent: sent.length, dueAt: null, due: true };
  const dueAt = new Date(sent[0]!.at.getTime() + next.day * DAY);
  return { step: next.step, sent: sent.length, dueAt, due: dueAt.getTime() <= now.getTime() };
}

/** Five messages to at least two people with nothing back is enough to stop for now. */
export function letGo(touches: Touch[]): { tries: number; people: number } | null {
  if (touches.some((t) => t.kind === "replied")) return null;
  const sent = touches.filter((t) => t.kind === "sent");
  const people = new Set(sent.map((t) => t.person?.toLowerCase()).filter(Boolean)).size;
  return sent.length >= 5 && people >= 2 ? { tries: sent.length, people } : null;
}

export interface AheadStep { key: QuestionKey; title: string; unlocks: string; state: "done" | "now" | "later" }
const AHEAD: { key: QuestionKey; title: string; unlocks: string; whyNow: string }[] = [
  { key: "why_change", title: "The problem, confirmed", unlocks: "Now that someone has talked", whyNow: "Everything after this rests on them agreeing it's worth fixing." },
  { key: "worth", title: "What it's worth", unlocks: "Once they confirm the problem", whyNow: "Without a number from them, this stalls when finance looks at it." },
  { key: "decider", title: "Who signs", unlocks: "Once there's a number", whyNow: "Deals that meet the signer late tend to start over." },
  { key: "criteria", title: "Trying it on their data", unlocks: "Once the signer is known", whyNow: "A test they designed is one they'll believe." },
  { key: "process", title: "The close plan", unlocks: "Once they've said what a good test looks like", whyNow: "Once they want it, the paperwork decides the date." },
];

/** What's left to prove, in order. Only the buyer's own words finish a step. */
export function aheadOf(verified: Set<QuestionKey>): { steps: AheadStep[]; next: { key: QuestionKey; ask: string; why: string } | null } {
  const next = AHEAD.find((a) => !verified.has(a.key)) ?? null;
  return {
    steps: AHEAD.map((a) => ({ key: a.key, title: a.title, unlocks: a.unlocks, state: verified.has(a.key) ? "done" : a === next ? "now" : "later" })),
    next: next && { key: next.key, ask: DEFAULT_ASKS[next.key], why: next.whyNow },
  };
}

export type GuideStep = "learn" | "choose" | "get_in" | "prove";
export interface MoveInput {
  name: string; motion: Motion; researched: boolean; bets: number;
  parkedAt: Date | null;
  /** The newest thing that happened there: an outside signal. */
  news: { text: string; at: Date } | null;
  /** The bet being worked on: the chosen one, or an open deal nobody has made a bet of yet. */
  bet: { unit: string; stage: BetStage; touches: Touch[]; person: string | null; next: { key: QuestionKey } | null; contradicted: boolean; hasDeal: boolean; closeDate: Date | null; lastBuyerAt: Date | null } | null;
  /** Every message sent at this account, whichever bet it was for. */
  touches: Touch[];
}
export interface AccountMove { step: GuideStep; move: string; why: string; urgency: number; due: boolean; letGo: { tries: number; people: number } | null }

const days = (from: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY));
const ago = (n: number) => (n === 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`);
const MOVE: Record<QuestionKey, [string, string]> = {
  why_change: ["Get them to confirm the problem", "They've talked, but nobody there has confirmed it's worth fixing."],
  worth: ["Ask what the problem costs them", "They confirmed the problem but haven't given a number. Without one, this stalls in finance."],
  decider: ["Ask who signs", "Nobody there has said who approves this."],
  criteria: ["Agree how they'll test it", "They haven't said what a good result looks like."],
  process: ["Agree the steps to signature", "They haven't said what happens between yes and a signed contract."],
  why_now: ["Ask what happens if this waits", "Nobody there has said why now."],
  champion: ["Find who'll push for it inside", "Nobody there is selling this when you aren't in the room."],
  competition: ["Ask what else they're considering", "They haven't said what you're up against."],
};

/** The one move for an account, why, and how much it matters today. */
export function accountMove(a: MoveInput, now: Date): AccountMove {
  const quiet = a.bet?.stage === "hunch" || !a.bet ? letGo(a.touches) : null;
  const make = (step: GuideStep, move: string, why: string, urgency: number, due = true): AccountMove => ({ step, move, why, urgency, due, letGo: due ? quiet : null });
  if (a.parkedAt) return a.news && a.news.at > a.parkedAt
    ? make("learn", "Take another look", `You parked this one. Since then: ${a.news.text}`, 60)
    : make("learn", "Parked", "I'll bring it back if something changes there.", 0, false);
  const b = a.bet;
  const fresh = a.news && days(a.news.at, now) <= 14 ? a.news : null;
  if (!b) {
    if (a.bets) return make("choose", "Choose where to start", `I found ${a.bets === 1 ? "one way" : `${a.bets} ways`} in. Pick one and I'll plan the first message.`, 50);
    if (a.researched) return make("learn", "Go through what I found", "The research is done. Add what you know, and I'll suggest where to start.", 48);
    return fresh ? make("learn", "Start with the research", `Something just changed there: ${fresh.text}`, 45)
      : make("learn", "Start with the research", a.motion === "expand" ? "They already buy from you. I'll look for the next team that needs you." : "Nothing is known yet. I'll read up on them first.", 30);
  }
  const who = b.person ?? "them";
  const all = [...b.touches].sort((x, y) => x.at.getTime() - y.at.getTime());
  const last = all[all.length - 1];
  if (b.contradicted) return make("prove", "Ask what changed", "A buyer took back something they'd confirmed. Find out why before anything else.", 95);
  if (last?.kind === "replied" && last.outcome !== "no") return make(b.stage === "hunch" ? "get_in" : "prove", last.outcome === "referred" ? `Write to ${who}` : `Write back to ${last.person ?? "them"}`,
    last.outcome === "referred" ? `They pointed you to someone else ${ago(days(last.at, now))}. Use the introduction while it's fresh.` : `They replied ${ago(days(last.at, now))} and are waiting on you.`, 100);
  if (b.stage === "hunch") {
    if (last?.kind === "replied") return make("choose", "Try another way in", `${last.person ?? "They"} said no to ${b.unit}. There may be a better place to start.`, 70);
    const o = outreach(b.touches, now);
    if (o.step === "first" && b.hasDeal) return make("get_in", `Get a buyer talking about ${b.unit}`, "There's an open deal, but nothing a buyer has said is on record.", 72);
    if (o.step === "first") return make("get_in", `Write to ${b.person ?? "the first person"} about ${b.unit}`, "Nobody there has heard from you about this yet.", 70);
    if (!o.due) return make("get_in", "Give them time to answer", `The next try is due ${o.dueAt!.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" })}.`, 0, false);
    const late = o.dueAt ? Math.min(10, days(o.dueAt, now)) : 0;
    if (o.step === "share") return make("get_in", `Send ${who} something useful`, "No reply to your first message. Don't ask again yet, give them something.", 80 + late);
    if (o.step === "second") return make("get_in", "Try a second person", `Two messages about ${b.unit} and no reply. Someone else may own this.`, 80 + late);
    return make("choose", "Change the bet", `${o.sent} messages about ${b.unit} and nothing back. Try a different way in.`, 75 + late);
  }
  const soon = b.closeDate ? Math.ceil((b.closeDate.getTime() - now.getTime()) / DAY) : null;
  const silent = b.lastBuyerAt ? days(b.lastBuyerAt, now) : 0;
  const urgency = 62 + (soon !== null && soon <= 30 ? 20 : soon !== null && soon <= 60 ? 10 : 0) + (silent >= 14 ? 6 : 0);
  if (!b.next) return make("prove", "Keep to the dates you agreed", "The buyer has confirmed every part of this one.", 20, false);
  if (last?.kind === "sent" && days(last.at, now) < 4) return make("prove", "Give them time to answer", `You wrote ${ago(days(last.at, now))}.`, 0, false);
  const [move, why] = MOVE[b.next.key];
  return make("prove", move, silent >= 14 ? `${why} It's also been ${silent} days since you heard from them.` : why, urgency);
}
