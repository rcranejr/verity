import type { QuestionKey } from "./dealTruth.js";

/**
 * The after-call note: one or two sentences about a conversation nobody recorded, split into the separate points a
 * buyer could confirm. Rules, no AI: these run when Claude isn't connected, and check what Claude suggests when it is.
 */
export interface NotePoint { questionKey?: QuestionKey; summary: string }

const TOLD = "said|says|told (?:me|us)|confirmed|confirms|agreed|agrees|mentioned|promised|thinks|expects";
const LEAD = "(?:i\\s+)?(?:just\\s+)?(?:got off|hung up|finished|came off|spoke|talked|had)\\b";
/** What a note may be filed under before it starts: "Ridgeline:" or "On the Ridgeline deal,". */
const ABOUT = "(?:[\\w'’&. -]{1,40}:\\s*|(?:on|for|re|about)\\s+[\\w'’& -]{1,40},\\s*)?";
/** Where the news starts when no comma marks it: "... with Dana and she confirmed", "... with Dana who said". */
const NEWS = `(?:\\s+(?:and|but)\\s+(?=(?:[\\w'’-]+\\s+){1,2}?(?:also\\s+)?(?:${TOLD})\\b)|\\s+(?:who|where)\\s+(?=(?:[\\w'’-]+\\s+){0,2}?(?:${TOLD})\\b)|\\s+(?=(?:she|he|they)\\s+(?:also\\s+)?(?:${TOLD})\\b))`;
const OPENER = new RegExp(`^\\s*${ABOUT}${LEAD}[^.,;:\\n]*?\\b(?:phone|call|chat|meeting|with|to)\\b(?:(?!${NEWS})[^.,;:\\n])*(?:[.,;:\\n]+\\s*|${NEWS})`, "i");
/** "Just got off the phone with Dana, ..." */
export const startsAsCall = (s: string) => new RegExp(`^\\s*${ABOUT}${LEAD}.{0,40}\\b(?:phone|call|chat|with|to)\\b`, "i").test(s);

const ORDER = /^(?:(?:and|then|so|also|please|can you|could you|would you)\s+)*(update|log|record|save|change|add|put|mark|note|file)\b/i;
/** Words an order to the app is made of. Anything beyond them is news, and is kept. */
const APP_WORDS = /\b(?:the|this|that|these|it|them|their|there|in|on|to|for|under|as|of|with|and|please|accordingly|too|now|deal|deals|status|record|records|evidence|proof|score|question|answer|crm|notes?|section|field|account|selverity|app|system|how (?:do )?they buy|buying process|why (?:they )?change|why now|who decides(?: and pays)?|who (?:is|else) .{0,30})\b/gi;
/** "Please update how they buy": what to do with the note, not something the buyer said. */
export function isOrder(sentence: string): boolean {
  const s = sentence.trim().replace(/[.!?\s]+$/, ""), m = ORDER.exec(s);
  if (!m) return false;
  const rest = s.slice(m[0].length).replace(APP_WORDS, " ").trim();
  return !rest || (m[1]!.toLowerCase() === "update" && /^(?:[A-Z][\w'’&-]*\s*)+$/.test(rest));
}
/** Splits a note into sentences, with what the person asked the app to do set apart. */
const sentences = (note: string) => {
  const all = note.split(/(?<=[.!?])\s+|[;\n]+|,?\s+(?=(?:and\s+|so\s+|then\s+)?(?:please|can you|could you)\s+(?:update|log|record|save|change|add|put|mark|note|file)\b)/i).filter((s) => s.trim());
  return { news: all.filter((s) => !isOrder(s)), orders: all.filter(isOrder) };
};
/** A call note that ends by asking for the update: "Just got off with Dana ... Can you update how they buy?" */
export const endsInOrder = (note: string) => { const x = sentences(note); return x.news.length > 0 && x.orders.length > 0; };

/** Where a new point starts after "and" or a comma: a new subject with its own verb, not a list. */
const NEW_POINT = new RegExp(`(?:,\\s*(?:and|but)?|\\s+and|\\s+but)\\s+(?:also\\s+)?(?=(?:that\\s+)?(?:the |their |our |his |her )?(?:[\\w'’-]+\\s+){1,3}?(?:is|are|was|were|has|have|will|won't|can|can't|needs?|wants?|starts?|signs?|moved|went|goes|takes?|must|${TOLD})\\b)`, "i");

const TOPICS: [QuestionKey, RegExp][] = [
  ["process", /\b(how (do )?they buy|legal|procurement|security review|paperwork|redlines?|contract|msa|purchase order|p\.?o\.?|sign(s|ing)? (by|on|before|in))\b/i],
  ["decider", /\b(signs?|decides?|approv\w+|sign(s|ing)? off|decision maker|final say)\b/i],
  ["why_now", /\b(live by|go(es|ing)? live|deadline|before (the )?\w+|by (the end of |q[1-4]|january|february|march|april|may|june|july|august|september|october|november|december)|urgen\w+)\b/i],
  ["competition", /\b(compet\w+|other vendors?|also (looking|talking)|alternatives?|incumbent)\b/i],
  ["worth", /\b(budget|sav(e|es|ing|ings)|roi|worth|costs?|\$\s?\d|\d+\s?k\b)\b/i],
  ["criteria", /\b(criteria|must have|requirements?|integrat\w+|evaluat\w+|matters? (the )?most|most important|cares? (most )?about)\b/i],
  ["champion", /\b(champion|push(ing)? (for )?(this|us)|on our side|vouch\w*)\b/i],
  ["why_change", /\b(pain|problem|struggl\w+|manual(ly)?|by hand|broken|slow)\b/i],
];
/** The question a point answers, when its words make it plain. */
export const topicOf = (s: string): QuestionKey | undefined => TOPICS.find(([, re]) => re.test(s))?.[0];

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The points in a note, at most eight. A plain one-line note comes back whole. */
export function notePoints(note: string): NotePoint[] {
  const { news, orders } = sentences(note);
  const said = (news.length ? news : [note]).join("\n");
  const parts = (said.replace(OPENER, "").trim() || said).split("\n").flatMap((s) => {
    const out: string[] = [];
    let rest = s;
    for (let m = NEW_POINT.exec(rest); m; m = NEW_POINT.exec(rest)) { out.push(rest.slice(0, m.index)); rest = rest.slice(m.index + m[0].length); }
    return [...out, rest];
  });
  // "Update how they buy" says where a single point goes when its own words don't.
  const asked = orders.map(topicOf).find(Boolean);
  return parts.map((s) => s.trim().replace(/[.,\s]+$/, "").replace(/^(?:and|but|also|that)\s+/i, "")).filter((s) => s.length >= 3 && /\s/.test(s)).slice(0, 8)
    .map((s, _, all) => { const q = topicOf(s) ?? (all.length === 1 ? asked : undefined); return { ...(q ? { questionKey: q } : {}), summary: cap(s) }; });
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
