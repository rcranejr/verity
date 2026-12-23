/**
 * Capture: matching calendar events, emails and recordings to the right account and deal, by the buyer's email
 * domain. Rules, no AI: a match has to be explainable ("dana@ridgeline.com is at Ridgeline").
 */

/** Personal mail providers never identify a company. */
export const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com", "me.com", "mac.com",
  "aol.com", "proton.me", "protonmail.com", "gmx.com", "zoho.com", "yandex.com", "fastmail.com",
]);

export function domainOfEmail(email: string): string | null {
  const m = /@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(email.trim());
  return m ? m[1]!.toLowerCase().replace(/^www\./, "") : null;
}

/** "https://www.ridgeline.com/about" -> "ridgeline.com" */
export function domainOfWebsite(website: string | null | undefined): string | null {
  if (!website) return null;
  const s = website.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "");
  const host = s.split(/[/?#:]/)[0] ?? "";
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) ? host : null;
}

/** A domain matches an account when it is the account's domain or a subdomain of it (eu.ridgeline.com). */
const covers = (accountDomain: string, d: string) => d === accountDomain || d.endsWith(`.${accountDomain}`);

/**
 * Whether an address can stand for the buyer: their work address, never one of ours or a personal mailbox, because
 * an answer from it counts as the buyer's own words. Returns what's wrong, or null.
 */
export function buyerEmailProblem(email: string, ourDomains: string[], accountDomain: string | null): string | null {
  const d = domainOfEmail(email);
  if (!d) return "That isn't an email address.";
  if (ourDomains.some((o) => covers(o.toLowerCase(), d))) return "That's an address at your own company. Use the buyer's.";
  if (FREE_MAIL.has(d)) return "Use their work address. A personal mailbox can't show who answered.";
  if (accountDomain && !covers(accountDomain, d)) return `This account's website is ${accountDomain}. Use an address there, or ask a manager to correct the website on the account.`;
  return null;
}

/**
 * Whether a website can be an account's. It decides whose email counts as the buyer's, so it can't be ours, a personal
 * mail provider, or an ending that many companies share. Returns what's wrong, or null.
 */
export function websiteProblem(website: string, ourDomains: string[]): string | null {
  const d = domainOfWebsite(website);
  if (!d) return "Enter a website, like ridgeline.com.";
  if (/^(com?|org|net|gov|ac|edu)\.[a-z]{2}$/.test(d)) return "Enter the company's whole website, like ridgeline.co.uk.";
  if (ourDomains.some((o) => covers(o.toLowerCase(), d) || covers(d, o.toLowerCase()))) return "That's your own company's domain. Use the buyer's.";
  if (FREE_MAIL.has(d)) return "That's a personal mail provider, so anyone could answer as the buyer. Use the company's own website.";
  return null;
}

export interface MatchAccount { id: string; domain: string | null }

/**
 * The buyer side of a conversation: the people whose domain isn't ours and isn't personal mail,
 * and the account they belong to. The account with the most participants wins; ties go to the first listed.
 */
export function matchConversation(emails: string[], ourDomains: string[], accounts: MatchAccount[]) {
  const ours = ourDomains.map((d) => d.toLowerCase());
  const external = [...new Set(emails.map((e) => e.trim().toLowerCase()))].filter((e) => {
    const d = domainOfEmail(e);
    return d && !ours.some((o) => covers(o, d));
  });
  const companies = external.filter((e) => !FREE_MAIL.has(domainOfEmail(e)!));
  const counts = new Map<string, number>();
  for (const e of companies) {
    const d = domainOfEmail(e)!;
    const a = accounts.find((x) => x.domain && covers(x.domain, d));
    if (a) counts.set(a.id, (counts.get(a.id) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return { external, buyers: best ? companies.filter((e) => { const a = accounts.find((x) => x.id === best[0])!; return covers(a.domain!, domainOfEmail(e)!); }) : [], accountId: best?.[0] ?? null };
}

/** Which open deal at the account a conversation belongs to: the user's own, else the nearest close date. */
export function pickDeal<T extends { id: string; ownerId: string; isClosed: boolean; closeDate: string | null }>(deals: T[], userId: string): T | null {
  const open = deals.filter((d) => !d.isClosed);
  const byClose = (a: T, b: T) => (a.closeDate ?? "9999").localeCompare(b.closeDate ?? "9999");
  return open.filter((d) => d.ownerId === userId).sort(byClose)[0] ?? open.sort(byClose)[0] ?? null;
}

/**
 * The buyer's own words in an email, as lines for evidence extraction: the quoted thread below
 * ("On Tue, Dana wrote:", "> ...", "From: ...") and signatures are dropped, so only what this sender wrote counts.
 */
export function emailLines(text: string, maxChars = 6000): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const l = raw.trim();
    if (/^(on .+wrote:|from: |-----original message-----|________________)/i.test(l)) break;
    if (/^--\s*$/.test(l)) break;
    if (!l || l.startsWith(">")) continue;
    out.push(l);
  }
  // Join wrapped lines into paragraphs of a sensible length.
  const paras: string[] = [];
  let cur = "";
  for (const l of out) {
    if ((cur + " " + l).length > 400) { if (cur) paras.push(cur); cur = l; } else cur = cur ? `${cur} ${l}` : l;
    if (/[.?!]$/.test(l) && cur.length > 120) { paras.push(cur); cur = ""; }
  }
  if (cur) paras.push(cur);
  let total = 0;
  return paras.filter((p) => (total += p.length) <= maxChars);
}
