import type { QuestionKey } from "./dealTruth.js";

/**
 * The after-call note: one or two sentences about a conversation nobody recorded, split into the separate points a
 * buyer could confirm. Rules, no AI: these run when Claude isn't connected, and check what Claude suggests when it is.
 */
export interface NotePoint { questionKey?: QuestionKey; summary: string }

const OPENER = /^\s*(?:i\s+)?(?:just\s+)?(?:got off|hung up|finished|came off|spoke|talked|had)\b[^.,;:\n]*?\b(?:phone|call|chat|meeting|with|to)\b[^.,;:\n]*[.,;:\n]+\s*/i;
/** "Just got off the phone with Dana, ..." */
export const startsAsCall = (s: string) => /^\s*(?:i\s+)?(?:just\s+)?(?:got off|hung up|finished|came off|spoke|talked|had)\b.{0,40}\b(?:phone|call|chat|with|to)\b/i.test(s);

const TOLD = "said|says|told (?:me|us)|confirmed|confirms|agreed|agrees|mentioned|promised|thinks|expects";
/** Where a new point starts after "and" or a comma: a new subject with its own verb, not a list. */
const NEW_POINT = new RegExp(`(?:,\\s*(?:and|but)?|\\s+and|\\s+but)\\s+(?:also\\s+)?(?=(?:that\\s+)?(?:the |their |our |his |her )?(?:[\\w'’-]+\\s+){1,3}?(?:is|are|was|were|has|have|will|won't|can|can't|needs?|wants?|starts?|signs?|moved|went|goes|takes?|must|${TOLD})\\b)`, "i");

const TOPICS: [QuestionKey, RegExp][] = [
  ["process", /\b(legal|procurement|security review|paperwork|redlines?|contract|msa|purchase order|p\.?o\.?|sign(s|ing)? (by|on|before|in))\b/i],
  ["decider", /\b(signs?|decides?|approv\w+|sign(s|ing)? off|decision maker|final say)\b/i],
  ["why_now", /\b(live by|go(es|ing)? live|deadline|before (the )?\w+|by (the end of |q[1-4]|january|february|march|april|may|june|july|august|september|october|november|december)|urgen\w+)\b/i],
  ["competition", /\b(compet\w+|other vendors?|also (looking|talking)|alternatives?|incumbent)\b/i],
  ["worth", /\b(budget|sav(e|es|ing|ings)|roi|worth|costs?|\$\s?\d|\d+\s?k\b)\b/i],
  ["criteria", /\b(criteria|must have|requirements?|integrat\w+|evaluat\w+)\b/i],
  ["champion", /\b(champion|push(ing)? (for )?(this|us)|on our side|vouch\w*)\b/i],
  ["why_change", /\b(pain|problem|struggl\w+|manual(ly)?|by hand|broken|slow)\b/i],
];
/** The question a point answers, when its words make it plain. */
export const topicOf = (s: string): QuestionKey | undefined => TOPICS.find(([, re]) => re.test(s))?.[0];

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The points in a note, at most eight. A plain one-line note comes back whole. */
export function notePoints(note: string): NotePoint[] {
  const body = note.replace(OPENER, "").trim();
  const parts = (body || note).split(/(?<=[.!?])\s+|[;\n]+/).flatMap((s) => {
    const out: string[] = [];
    let rest = s;
    for (let m = NEW_POINT.exec(rest); m; m = NEW_POINT.exec(rest)) { out.push(rest.slice(0, m.index)); rest = rest.slice(m.index + m[0].length); }
    return [...out, rest];
  });
  return parts.map((s) => s.trim().replace(/[.,\s]+$/, "").replace(/^(?:and|but|also|that)\s+/i, "")).filter((s) => s.length >= 3 && /\s/.test(s)).slice(0, 8)
    .map((s) => { const q = topicOf(s); return { ...(q ? { questionKey: q } : {}), summary: cap(s) }; });
}

/** A note as the buyer should read it: "Dana said they need legal first" becomes "You need legal first". */
export function forBuyer(summary: string): string {
  const s = summary.trim().replace(new RegExp(`^(?:[A-Z][\\w'’-]+(?:\\s+[A-Z][\\w'’-]+)?|she|he|they)\\s+(?:also\\s+)?(?:${TOLD})\\s+(?:that\\s+)?`, "i"), "")
    .replace(/\bthey\b/gi, "you").replace(/\btheirs\b/gi, "yours").replace(/\btheir\b/gi, "your").replace(/\bthem\b/gi, "you").replace(/\bthey(?=['’])/gi, "you");
  return cap(s);
}

const HEDGE = /\b(but|except|however|not|\w*n['’]t|actually|instead|though|although|only|almost|mostly|partly|change[sd]?|correction|wrong|incorrect|one thing|first|second|third|last|unless|if|maybe|think|should)\b|\?/i;
/**
 * Whether an email reply plainly agrees with everything in a recap. Anything with a condition, a correction or a
 * question in it isn't a plain yes, and a person reads it instead.
 */
export function agreesToAll(reply: string): boolean {
  const s = reply.trim().replace(/^(hi|hey|hello|dear)\b[^,\n]{0,30},?\s*/i, "");
  const yes = (x: string) => /^(yes|yep|yeah|yup|confirmed|exactly|spot on|agreed|((this|it|that|all|everything)\s+)?((looks|is|sounds)\s+)?(all\s+)?(good|right|correct|accurate|perfect)|that['’]?s (all )?(right|correct|accurate)|you (got|have) (it|this|that) right)(?=\s*([.,!\n]|$|thanks|thank you|to (me|us)\b|on (my|our) (end|side)\b))/i.test(x);
  return s.length <= 300 && !HEDGE.test(s) && (yes(s) || yes(s.replace(/^[A-Z][a-z]+,\s*/, "")));
}
