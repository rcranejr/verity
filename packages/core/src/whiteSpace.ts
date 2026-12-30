/**
 * White space from what we sell. A profile lists products, and each product lists the signals that make an account a fit.
 * Research finds the signals; the scoring here is plain arithmetic, so changing a product changes every account's white
 * space the same way, and every score can be explained by the sentences behind it.
 */
export interface FitSignal { id: string; text: string; weight: number }
export interface SellProduct {
  key: string; name: string; about: string; signals: FitSignal[]; misfits: string[]; buyers: string[]; questions: string[];
  proof: { text: string; url: string | null }[]; includedIn: string[]; typicalDeal: number | null; active: boolean;
}
export interface SellProfile { name: string; pitch: string; proofStep: string; useCases: string[]; products: SellProduct[] }

export type Fit = "strong" | "possible" | "weak" | "unknown";
export type SpaceStatus = "owned" | "in_pipeline" | "open" | "not_fit" | "unknown";
/** A sentence from the research (or a call) that shows a signal, with where it came from. */
export interface FitReason { signalId: string; quote: string; url: string | null; title: string | null }
export type Misfit = Omit<FitReason, "signalId">;

const STRONG_POINTS = 4;

/** Strong needs two different signals, from two different sentences, and 4 points. Anything less is only possible. Something that rules it out wins over both. */
export function scoreFit(product: Pick<SellProduct, "signals">, reasons: FitReason[], misfit: Misfit | null): { fit: Fit; points: number; found: number; of: number } {
  const hit = new Set(reasons.map((r) => r.signalId));
  const matched = product.signals.filter((s) => hit.has(s.id));
  const points = matched.reduce((a, s) => a + s.weight, 0);
  const quotes = new Set(reasons.filter((r) => matched.some((s) => s.id === r.signalId)).map((r) => plain(r.quote))).size;
  const fit: Fit = misfit ? "weak" : matched.length >= 2 && quotes >= 2 && points >= STRONG_POINTS ? "strong" : matched.length ? "possible" : "unknown";
  return { fit, points, found: matched.length, of: product.signals.length };
}

/** The status and size of a cell nobody has set by hand. A size is only ever the typical deal the company entered. */
export function settle(product: Pick<SellProduct, "signals" | "typicalDeal" | "active">, reasons: FitReason[], misfit: Misfit | null, coveredByBundle: boolean): { status: SpaceStatus; amount: number } {
  if (!product.active) return { status: "unknown", amount: 0 };
  const { fit } = scoreFit(product, reasons, misfit);
  if (fit === "weak") return { status: "not_fit", amount: 0 };
  if (fit === "unknown") return { status: "unknown", amount: 0 };
  return { status: "open", amount: coveredByBundle ? 0 : product.typicalDeal ?? 0 };
}

const plain = (s: string) => s.toLowerCase().replace(/\[\d+\]/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Whether a quote really appears in a text, ignoring case, punctuation and [n] marks. Very short quotes prove nothing. */
export function quotedIn(quote: string, text: string): boolean {
  const q = plain(quote);
  return q.split(" ").length >= 4 && ` ${plain(text)} `.includes(` ${q} `);
}

export interface ResearchPart { focus: string; notes: string; sources: { n: number; url: string; title: string }[] }

/** One brief from several research passes: each pass numbers its own sources, so they're renumbered here, one number per URL. */
export function combineResearch(parts: ResearchPart[]): { notes: string; sources: ResearchPart["sources"] } {
  const sources: ResearchPart["sources"] = [];
  const notes = parts.map((p) => {
    const to = new Map(p.sources.map((s) => {
      let have = sources.find((x) => x.url === s.url);
      if (!have) { have = { n: sources.length + 1, url: s.url, title: s.title }; sources.push(have); }
      return [s.n, have.n];
    }));
    return `## ${p.focus}\n${p.notes.replace(/\[(\d+)\]/g, (_m, n: string) => (to.has(Number(n)) ? `[${to.get(Number(n))}]` : ""))}`;
  }).join("\n\n");
  return { notes, sources };
}

/** A readable stand-in for a company's name until research finds the real one: siemens-energy.com becomes Siemens Energy. */
export function nameFromDomain(domain: string): string {
  const parts = domain.split(".");
  const label = parts.length > 2 && parts[parts.length - 2]!.length <= 3 && parts[parts.length - 1]!.length === 2 ? parts[parts.length - 3]! : parts[parts.length - 2] ?? domain;
  return label.split("-").filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
}

/** Winning a new client and growing one you have are different jobs. */
export type Motion = "win" | "expand";
/** Won before, already owns something, or is on the customer list: expand. Otherwise win. */
export function inferMotion(i: { wonDeals: number; owned: number; isCustomer: boolean }): Motion {
  return i.wonDeals > 0 || i.owned > 0 || i.isCustomer ? "expand" : "win";
}
