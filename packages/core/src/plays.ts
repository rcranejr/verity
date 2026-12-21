/**
 * Plays from signals: a signal at an account becomes a play the rep can run in two minutes: who to contact, why now,
 * and a first touch with two follow-ups. Rules first, so the play works without AI; Claude can rewrite the draft using
 * only these facts.
 */

export interface PlayPerson { name: string; title: string | null; email: string | null; role?: string | null }

export interface PlayInput {
  account: string;
  repName: string;
  signal: { headline: string; detail: string | null; source: string; at: string; person: PlayPerson | null; opener?: string | null } | null;
  trigger: { term: string; text: string } | null;      // the vertical's trigger this signal matches
  play: { product: string; opener: string } | null;     // the vertical's play for that trigger
  usualBuyer: { term: string; text: string } | null;    // the vertical's role trait for who usually buys
  measure: { term: string; text: string } | null;       // what companies like this measure
  proof: { term: string; text: string } | null;         // proof that lands in this vertical
  stakeholders: PlayPerson[];                           // from the account plan
  room: { unit: string; product: string; amount: number } | null;   // white space
}

export interface Contact extends PlayPerson { why: string }

const first = (n: string) => n.split(" ")[0] ?? n;
const k = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M` : `$${Math.round(n / 1000)}K`);
const lower = (s: string) => (s ? s[0]!.toLowerCase() + s.slice(1) : s).replace(/\.$/, "");
const sentence = (s: string) => { const t = s.trim(); return t ? `${t[0]!.toUpperCase()}${t.slice(1)}${/[.?!]$/.test(t) ? "" : "."}` : t; };
const short = (s: string) => (s.length > 70 ? `${s.slice(0, 67)}...` : s).replace(/\.$/, "");

/** Who to contact: the person in the signal, else a known stakeholder in the role this vertical usually buys through, else the champion. */
export function pickContact(i: PlayInput): Contact | null {
  const s = i.signal?.person;
  if (s?.name) return { ...s, why: `Named in the signal${s.title ? ` (${s.title})` : ""}.` };
  if (i.usualBuyer) {
    const words = i.usualBuyer.term.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
    const hit = i.stakeholders.find((p) => p.title && words.some((w) => p.title!.toLowerCase().includes(w)));
    if (hit) return { ...hit, why: `${i.usualBuyer.term} is who usually buys at companies like ${i.account}.` };
  }
  const champ = i.stakeholders.find((p) => p.role === "champion") ?? i.stakeholders.find((p) => p.role === "economic_buyer");
  if (champ) return { ...champ, why: `Your ${champ.role === "champion" ? "champion" : "economic buyer"} on the account plan.` };
  return null;
}

/** Why now, as short facts the rep can say out loud. */
export function whyNow(i: PlayInput): string[] {
  const out: string[] = [];
  if (i.signal) out.push(i.signal.headline);
  if (i.trigger) out.push(`For companies like this, ${i.trigger.term.toLowerCase()} usually means: ${i.trigger.text.replace(/\.$/, "")}.`);
  if (i.measure) out.push(`They measure ${i.measure.term.toLowerCase()}: ${i.measure.text.replace(/\.$/, "")}.`);
  if (i.room) out.push(`${i.room.unit} doesn\u2019t use ${i.room.product} yet: about ${k(i.room.amount)} of room.`);
  return out.slice(0, 4);
}

/** The first touch and two follow-ups, from the facts only. */
export function playDraft(i: PlayInput, contact: Contact | null) {
  const hi = contact ? `${first(contact.name)},` : "Hi,";
  const opener = i.play?.opener ?? (i.signal?.opener ? i.signal.opener : i.signal ? `I saw this: ${lower(i.signal.headline)}` : `I\u2019ve been looking at how ${i.account} is growing.`);
  const product = i.play?.product ?? i.room?.product ?? null;
  const measure = i.measure ? ` Teams in your position usually look at ${i.measure.term.toLowerCase()} first.` : "";
  const proof = i.proof ? ` ${sentence(i.proof.text)}` : "";
  const subject = i.trigger ? `${i.trigger.term} at ${i.account}` : i.signal ? short(i.signal.headline) : i.account;
  const middle = product ? `We help with exactly this through ${product}.${proof}` : proof.trim();
  const body = [hi, `${sentence(opener)}${measure}`, middle, "Worth 20 minutes next week to see if it fits?", first(i.repName)]
    .filter(Boolean).join("\n\n");
  const followUps = [
    { afterDays: 3, body: `${hi}\n\nFloating this back up. If ${i.trigger ? i.trigger.term.toLowerCase() : "this"} is on your list this quarter, I can share how others handled it in 20 minutes.\n\n${first(i.repName)}` },
    { afterDays: 7, body: `${hi}\n\nLast note from me on this. If someone else owns it at ${i.account}, who should I talk to?\n\n${first(i.repName)}` },
  ];
  return { subject: subject.slice(0, 120), body, followUps };
}
