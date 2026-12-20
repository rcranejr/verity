import { useState, type CSSProperties, type ReactNode } from "react";
import type { ProposalFacts, ResolvedSection } from "@verity/core";

export interface Brand { companyName: string; logo: string | null; mainColor: string; headingFont: "space_grotesk" | "fraunces" | "plex"; coverStyle: "dark" | "brand" | "light"; footer: string | null }
type Seg = { text: string; kind?: "said" | "ours" | "plain"; source?: string };
type Kind = "said" | "ours" | "plain" | undefined;

const FONTS = { space_grotesk: "'Space Grotesk', sans-serif", fraunces: "'Fraunces', serif", plex: "'IBM Plex Sans', sans-serif" };
const HEADINGS: Record<string, string> = {
  waiting: "What waiting costs", today_after: "Today, and after", solution: "What changes", value: "The value", why_now: "Why now", roi: "How the value adds up",
  why_us: "Why us", pricing: "Your investment", plan: "Plan and next steps", next: "Next step",
};
export const m = (n: number) => (Math.abs(n) >= 1_000_000 ? `$${(Math.round(n / 10_000) / 100).toString()}M` : `$${Math.round(n / 1000)}K`);
const firstNum = /^(\$?[\d.,]+\s?(?:%|K|M|hrs?|hours|x|×)?)(\s.*)$/i;

/** The proposal as pages: the one-pager on a single letter page, or the full proposal page by page, in the company's brand. */
export function ProposalPages({ brand, format, facts, sections, segs, highlight, buyer, selected, onSelect }: {
  brand: Brand; format: "one" | "full"; facts: ProposalFacts; sections: ResolvedSection[]; segs: Record<string, Seg[]>;
  highlight: boolean; buyer?: string; selected?: string | null; onSelect?: (key: string) => void;
}) {
  const [conservative, setConservative] = useState(false);
  const vars = { "--b": brand.mainColor, "--hf": FONTS[brand.headingFont] } as CSSProperties;
  const hl = (k: Kind) => (highlight && k === "said" ? "said" : highlight && k === "ours" ? "ours" : undefined);
  const shown = sections.filter((s) => !s.hidden);
  const footer = (brand.footer ?? "").replace("{buyer}", buyer ?? facts.accountName);
  const Logo = ({ light }: { light?: boolean }) => brand.logo
    ? <img src={brand.logo} alt={brand.companyName} style={{ height: 28, maxWidth: 160, objectFit: "contain", filter: light ? "brightness(0) invert(1)" : undefined }} />
    : <span style={{ fontWeight: 700, fontSize: 14, color: light ? "#fff" : "var(--b)" }}>{brand.companyName}</span>;
  const wrap = (s: ResolvedSection, body: ReactNode) => (
    <section key={s.key} data-section={s.key} className={`psec${selected === s.key ? " sel" : ""}${onSelect ? " pick" : ""}`} onClick={onSelect ? () => onSelect(s.key) : undefined}>
      {s.key !== "next" && <h2 className="ph">{s.heading ?? (s.library ? s.library.title : HEADINGS[s.key] ?? s.name)}</h2>}
      {body}
    </section>
  );
  const prose = (s: ResolvedSection) => s.text
    ? <p className="pp">{s.text}</p>
    : <p className="pp">{(segs[s.key] ?? []).map((g, i) => <span key={i}><span className={hl(g.kind)}>{g.text}</span> </span>)}</p>;
  const big = (t: string, k?: Kind) => { const mm = t.match(firstNum); return mm ? <><b className="pn"><span className={hl(k)}>{mm[1]}</span></b><span>{mm[2]}</span></> : <span className={hl(k)}>{t}</span>; };

  const render = (s: ResolvedSection): ReactNode => {
    const f = facts;
    if (s.library) {
      if (s.library.kind === "story" && s.layout === "numbers" && s.library.stat)
        return wrap(s, <div className="pstory"><div className="pn" style={{ fontSize: 44, color: "var(--b)" }}>{s.library.stat}</div><p className="pp">{s.text ?? s.library.body}</p></div>);
      return wrap(s, <p className="pp">{s.text ?? s.library.body}</p>);
    }
    if (!SECTION_RENDERS[s.key]) return wrap(s, <p className="pp">{s.text ?? "Write this section."}</p>);
    if (s.key === "next" && !s.text && f.next) return wrap(s, <div className="pnext"><b>Next:</b> {f.next.text}{f.next.date ? ` by ${f.next.date}` : ""}.</div>);
    if (s.layout === "text") return wrap(s, s.key === "next" && s.text ? <div className="pnext"><b>Next:</b> {s.text}</div> : prose(s));
    switch (s.key) {
      case "waiting": {
        const w = f.waiting; if (!w) return wrap(s, prose(s));
        if (s.layout === "chart") {
          const max = Math.max(...w.points, 1); const pts = w.points.map((p, i) => `${10 + i * 116},${96 - (p / max) * 80}`).join(" ");
          return wrap(s, <div className="pdark"><svg viewBox="0 0 600 110" width="100%" role="img" aria-label={`Money lost climbs to ${w.byClose ? m(w.byClose) : m(max)}`}>
            <polyline points={pts} fill="none" stroke="#FCA5A5" strokeWidth="4" strokeLinecap="round" />
            <line x1={10 + w.todayIndex * 116} y1="4" x2={10 + w.todayIndex * 116} y2="106" stroke="#475569" strokeDasharray="4 4" />
            <text x={14 + w.todayIndex * 116} y="104" fill="#CBD5E1" fontSize="12">today</text>
          </svg><div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
            <div><div className="pn" style={{ fontSize: 30, color: "#FCA5A5" }}><span className={hl(w.kind)}>{m(w.weekly)}</span></div><div className="pdim">lost every week</div></div>
            {w.byClose !== null && <div><div className="pn" style={{ fontSize: 30 }}>{m(w.byClose)}</div><div className="pdim">lost by {w.closeLabel}</div></div>}
          </div></div>);
        }
        return wrap(s, <div className="pdark" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 28 }}>
          <div><div className="pk" style={{ color: "#FCA5A5" }}>Cost of waiting</div><div className="pn" style={{ fontSize: 42, color: "#FCA5A5" }}><span className={hl(w.kind)}>{m(w.weekly)}</span></div><div className="pdim">lost every week</div></div>
          {w.sinceFirstMet !== null && <div><div className="pn" style={{ fontSize: 28 }}>{m(w.sinceFirstMet)}</div><div className="pdim">lost since we first met{w.firstMet ? ` in ${w.firstMet}` : ""}</div></div>}
          {w.byClose !== null && <div><div className="pn" style={{ fontSize: 28 }}>{m(w.byClose)}</div><div className="pdim">lost by {w.closeLabel}</div></div>}
        </div>);
      }
      case "today_after":
        if (!f.today.length && !f.after.length) return wrap(s, prose(s));
        return wrap(s, <div className="pta">
          <div className="pbad"><div className="pk" style={{ color: "#B91C1C" }}>Today</div>{f.today.map((t, i) => <div key={i} className="pline">{big(t.value, t.kind)}</div>)}</div>
          <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true" style={{ alignSelf: "center" }}><path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="var(--b)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <div className="pgood"><div className="pk" style={{ color: "#0F766E" }}>After</div>{f.after.map((t, i) => <div key={i} className="pline">{big(t.value, t.kind)}</div>)}</div>
        </div>);
      case "solution":
        if (!f.solution.length) return wrap(s, prose(s));
        if (s.layout === "quote") return wrap(s, <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>{f.solution.map((x, i) => (
          <div key={i} className="prow">{x.words ? <div className="pq"><span className={hl("said")}>"{x.words}"</span><div className="pdim2">{x.who}</div></div> : <div />}
            <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="var(--b)" strokeWidth="2.5" strokeLinecap="round" /></svg>
            <div className="psoft"><b>{x.capability}</b></div></div>))}</div>);
        return wrap(s, <div className="ptiles">{f.solution.map((x, i) => (
          <div key={i} className="ptile"><span className="pdot" aria-hidden="true" /><b>{x.capability}</b>{x.words && <span className="pdim2"><span className={hl("said")}>"{x.words}"</span></span>}</div>))}</div>);
      case "value": {
        const v = f.value; if (!v) return wrap(s, prose(s));
        if (s.layout === "quote" && v.quote) return wrap(s, <div className="pbigq"><span className={hl("said")}>"{v.quote.text}"</span><div className="pdim2">{v.quote.who}</div></div>);
        if (s.layout === "chart" && f.roi) {
          const max = Math.max(...f.roi.drivers.map((d) => d.amount), v.investment, 1);
          return wrap(s, <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>{[...f.roi.drivers.map((d) => ({ l: d.label, a: d.amount, c: d.kind === "said" ? "#0D9488" : "#F59E0B", k: d.kind as Kind })), { l: "Investment", a: v.investment, c: "#B91C1C", k: undefined as Kind }].map((d) => (
            <div key={d.l} className="pbar"><span>{d.l}</span><div><div style={{ width: `${Math.max(3, (d.a / max) * 100)}%`, background: d.c }} /></div><b className={hl(d.k)}>{m(d.a)}</b></div>))}</div>);
        }
        return wrap(s, <div className="pval">
          <div className="pbox"><svg viewBox="0 0 300 70" width="100%" preserveAspectRatio="none" role="img" aria-label={`Value ${m(v.total)} a year against an investment of ${m(v.investment)}`}>
            <rect x="0" y="4" width="300" height="26" rx="6" fill="#0D9488" /><rect x="0" y="40" width={Math.max(6, (v.investment / v.total) * 300)} height="26" rx="6" fill="var(--b)" /></svg>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}><span><b className="pn" style={{ fontSize: 20 }}><span className={hl(v.kind)}>{m(v.total)}</span></b> value a year</span><span><b className="pn" style={{ fontSize: 20 }}>{v.investmentIsInitial ? "~" : ""}{m(v.investment)}</b> investment</span></div></div>
          <div className="psoftbox">{v.paybackMonths !== null && <div><div className="pn" style={{ fontSize: 30, color: "var(--b)" }}>{v.paybackMonths}</div><div className="pdim2">months to pay back</div></div>}
            {v.yearOneMultiple !== null && <div><div className="pn" style={{ fontSize: 30, color: "var(--b)" }}>{v.yearOneMultiple}×</div><div className="pdim2">return in year one</div></div>}
            {v.investmentIsInitial && <div style={{ gridColumn: "1 / -1" }} className="pdim2">Investment from about <b>{m(v.investment)} a year</b>. Final pricing in the full proposal.</div>}</div>
        </div>);
      }
      case "why_now": {
        const w = f.whyNow; if (!w) return wrap(s, prose(s));
        if (s.layout === "numbers") return wrap(s, <div className="p3">{w.weekly !== null && <div className="pbad"><div className="pn" style={{ fontSize: 28, color: "#B91C1C" }}>{m(w.weekly)}</div><div>lost every week</div></div>}
          {w.sinceFirstMet !== null && <div className="pbad"><div className="pn" style={{ fontSize: 28, color: "#B91C1C" }}>{m(w.sinceFirstMet)}</div><div>lost since we first met</div></div>}
          {w.byClose !== null && <div className="pbad"><div className="pn" style={{ fontSize: 28, color: "#B91C1C" }}>{m(w.byClose)}</div><div>lost by the go-ahead date</div></div>}</div>);
        const n = w.events.length; const x = (i: number) => 80 + (i * 540) / Math.max(1, n - 1); const ti = w.events.findIndex((e) => e.when === "today");
        return wrap(s, <><svg viewBox="0 0 700 120" width="100%" role="img" aria-label={`Timeline: ${w.events.map((e) => `${e.label} ${e.date}`).join(", ")}`}>
          <line x1="80" y1="56" x2="620" y2="56" stroke="#CBD5E1" strokeWidth="4" strokeLinecap="round" /><line x1="80" y1="56" x2={x(ti)} y2="56" stroke="var(--b)" strokeWidth="4" strokeLinecap="round" />
          {w.events.map((e, i) => <g key={i}><circle cx={x(i)} cy="56" r={e.when === "today" ? 10 : 8} fill={e.when === "today" ? "#fff" : e.when === "past" ? "var(--b)" : i === n - 1 ? "#B91C1C" : "#D97706"} stroke={e.when === "today" ? "var(--b)" : "none"} strokeWidth="4" />
            <text x={x(i)} y="32" textAnchor="middle" fontSize="13" fontWeight="700" fill="#0A1D33">{e.date}</text>
            <text x={x(i)} y="88" textAnchor="middle" fontSize="11.5" fill="#64748B">{e.label.length > 22 ? `${e.label.slice(0, 21)}…` : e.label}</text></g>)}
        </svg>{w.weekly !== null && <div className="p3"><div className="pbad"><div className="pn" style={{ fontSize: 26, color: "#B91C1C" }}>{m(w.weekly)}</div><div>lost every week</div></div>
          {w.sinceFirstMet !== null && <div className="pbad"><div className="pn" style={{ fontSize: 26, color: "#B91C1C" }}>{m(w.sinceFirstMet)}</div><div>lost since we first met</div></div>}
          {w.byClose !== null && <div className="pbad"><div className="pn" style={{ fontSize: 26, color: "#B91C1C" }}>{m(w.byClose)}</div><div>lost by the go-ahead date</div></div>}</div>}</>);
      }
      case "roi": {
        const r = f.roi; if (!r) return wrap(s, prose(s));
        const use = r.drivers.filter((d) => !conservative || d.kind === "said");
        const total = use.reduce((a, d) => a + d.amount, 0); const net = total - r.investment;
        const scale = 160 / Math.max(total, r.investment, 1); let acc = 0;
        const bars = [...use.map((d) => { const y = 180 - (acc + d.amount) * scale; acc += d.amount; return { l: d.label, v: m(d.amount), y, h: d.amount * scale, c: d.kind === "said" ? "#0D9488" : "#F59E0B" }; }),
          { l: "Investment", v: `−${m(r.investment)}`, y: 180 - total * scale, h: r.investment * scale, c: "#B91C1C" }, { l: "Net a year", v: m(net), y: 180 - Math.max(net, 0) * scale, h: Math.max(net, 0) * scale, c: "var(--b)" }];
        const w = 600 / bars.length;
        const roi3 = conservative ? r.confirmedOnly.roi3 : r.roi3; const pb = conservative ? r.confirmedOnly.paybackMonths : r.paybackMonths;
        return wrap(s, <>
          {r.drivers.some((d) => d.kind !== "said") && <div className="pseg no-print">{[["With our estimates", false], ["Confirmed by you only", true]].map(([l, c]) => <button key={String(l)} aria-pressed={conservative === c} onClick={(e) => { e.stopPropagation(); setConservative(c as boolean); }}>{l as string}</button>)}</div>}
          <svg viewBox="0 0 620 210" width="100%" role="img" aria-label={`Value adds up to ${m(total)} a year, less ${m(r.investment)} investment, ${m(net)} net`}>
            {bars.map((b, i) => <g key={b.l}><rect x={10 + i * w} y={b.y} width={w - 22} height={Math.max(2, b.h)} rx="6" fill={b.c} />
              <text x={10 + i * w + (w - 22) / 2} y={b.y - 8} textAnchor="middle" fontSize="14" fontWeight="700" fill="#0A1D33">{b.v}</text>
              <text x={10 + i * w + (w - 22) / 2} y="204" textAnchor="middle" fontSize="11" fill="#64748B">{b.l.length > 18 ? `${b.l.slice(0, 17)}…` : b.l}</text></g>)}
          </svg>
          <div>{r.drivers.map((d) => <div key={d.label} className="pdrv"><b>{d.label}</b><span className="pdim2">{d.kind === "said" ? "Agreed with your team" : "Our estimate"}</span><b className={hl(d.kind)}>{m(d.amount)}</b></div>)}</div>
          <div className="p3">{roi3 !== null && <div className="psoft"><div className="pn" style={{ fontSize: 26, color: "var(--b)" }}>{roi3}%</div><div>3-year ROI</div></div>}
            {pb !== null && <div className="psoft"><div className="pn" style={{ fontSize: 26, color: "var(--b)" }}>{pb} mo</div><div>payback</div></div>}
            <div className="psoft"><div className="pn" style={{ fontSize: 26, color: "var(--b)" }}>{m(conservative ? r.confirmedOnly.net * 3 : r.net3)}</div><div>net over 3 years</div></div></div>
        </>);
      }
      case "why_us": {
        const w = f.whyUs; if (!w) return wrap(s, prose(s));
        return wrap(s, <table className="ptab"><thead><tr><th /><th style={{ color: "var(--b)" }}>With us</th><th>Keep doing it today</th></tr></thead>
          <tbody>{w.rows.map((r) => <tr key={r.label}><th scope="row">{r.label}</th><td className="pus">{r.us}</td><td className="pno">{r.today}</td></tr>)}</tbody></table>);
      }
      case "pricing": {
        const p = f.pricing; if (!p) return wrap(s, prose(s));
        return wrap(s, <>
          <table className="ptab"><thead><tr><th>Product</th><th style={{ textAlign: "right" }}>Qty</th><th style={{ textAlign: "right" }}>{"A year"}</th></tr></thead>
            <tbody>{p.lines.map((l) => <tr key={l.product}><td><b>{l.product}</b>{l.unit && <div className="pdim2">{l.unit}</div>}</td><td style={{ textAlign: "right" }}>{l.qty.toLocaleString("en-US")}</td><td style={{ textAlign: "right", fontWeight: 700 }}>${l.net.toLocaleString("en-US")}{l.recurring ? "" : " once"}</td></tr>)}
              <tr><td><b>Total a year</b></td><td /><td style={{ textAlign: "right" }} className="pn">{m(p.annual)}</td></tr></tbody></table>
          {p.years.some((y) => y.value) && <div className="p3">{p.years.map((y) => <div key={y.label} className="pbox"><div className="pk">{y.label}</div><div className="pn" style={{ fontSize: 22 }}>{m(y.cost)}</div><div style={{ color: "#0F766E", fontWeight: 600, fontSize: 12 }}>returns {m(y.value)}</div></div>)}</div>}
          {p.phased && <div className="pphase"><div className="pfirst"><div className="pk" style={{ color: "var(--b)" }}>Step 1 · Prove the value</div><div className="pn" style={{ fontSize: 22 }}>{m(p.phased.price)} · {p.phased.days} days</div><div className="pdim2">{p.phased.scope ? `${p.phased.scope}. ` : ""}Credited in full to year one.</div></div>
            <div className="psecond"><div className="pk" style={{ color: "#7FA1C9" }}>Step 2 · Realize the value</div><div className="pn" style={{ fontSize: 22 }}>{m(p.phased.annual)} a year</div><div style={{ color: "#CBD5E1", fontSize: 13 }}>The full rollout, once step 1 hits the agreed results.</div></div></div>}
        </>);
      }
      case "plan": {
        const p = f.plan; if (!p) return wrap(s, prose(s));
        return wrap(s, <>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>{p.steps.map((x, i) => <div key={i} className="pstep"><b style={{ width: 70, flex: "0 0 70px" }}>{x.date ?? ""}</b><span className={hl(x.agreed ? "said" : "ours")}>{x.text}</span></div>)}</div>
          {p.ask && <div className="pask"><b>The one ask:</b> {p.ask}</div>}
        </>);
      }
      case "next": return wrap(s, f.next ? <div className="pnext"><b>Next:</b> {f.next.text}{f.next.date ? ` by ${f.next.date}` : ""}.</div> : prose(s));
    }
    return wrap(s, prose(s));
  };

  if (format === "one") {
    return (
      <div className="pdoc" style={vars}>
        <div className="ppage one">
          <div className="phead"><div><div className="pk" style={{ color: "var(--b)" }}>Executive summary{facts.preparedFor ? ` · for ${facts.preparedFor.split(", and")[0]}` : ""}</div><h1 className="ptitle">{facts.title}</h1></div><Logo /></div>
          {shown.map(render)}
          <div className="pfoot"><span>{footer}</span><span>{facts.dateLabel}</span></div>
        </div>
      </div>
    );
  }
  const cover = shown.find((s) => s.key === "cover");
  const rest = shown.filter((s) => s.key !== "cover");
  const coverBg = brand.coverStyle === "dark" ? "#0A1D33" : brand.coverStyle === "brand" ? "var(--b)" : "#fff";
  const light = brand.coverStyle !== "light";
  return (
    <div className="pdoc" style={vars}>
      {cover && (
        <div className={`ppage cover${selected === "cover" ? " sel" : ""}`} data-section="cover" style={{ background: coverBg, color: light ? "#fff" : "#0A1D33", cursor: onSelect ? "pointer" : undefined }} onClick={onSelect ? () => onSelect("cover") : undefined}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}><Logo light={light} /><span style={{ fontSize: 13, opacity: .75 }}>{facts.dateLabel}</span></div>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}><div className="pk" style={{ color: light ? "#99F6E4" : "var(--b)" }}>Proposal for {facts.accountName}</div><h1 className="ptitle" style={{ fontSize: 46 }}>{cover.heading ?? facts.title}</h1></div>
          <div className="p3" style={{ borderTop: `1px solid ${light ? "rgba(255,255,255,.25)" : "#E2E8F0"}`, paddingTop: 20 }}>
            {facts.value && <div><div className="pn" style={{ fontSize: 32 }}>{m(facts.value.total)}</div><div style={{ opacity: .75, fontSize: 13 }}>value a year</div></div>}
            {facts.roi?.paybackMonths != null && <div><div className="pn" style={{ fontSize: 32 }}>{facts.roi.paybackMonths} mo</div><div style={{ opacity: .75, fontSize: 13 }}>payback</div></div>}
            {facts.waiting && <div><div className="pn" style={{ fontSize: 32, color: light ? "#FCA5A5" : "#B91C1C" }}>{m(facts.waiting.weekly)}</div><div style={{ opacity: .75, fontSize: 13 }}>lost each week of waiting</div></div>}
          </div>
          {facts.preparedFor && <div style={{ fontSize: 13, opacity: .75 }}>For {facts.preparedFor}</div>}
        </div>
      )}
      {rest.map((s, i) => (
        <div key={s.key} className="ppage">
          <div className="phead small"><span className="pk" style={{ color: "var(--b)" }}>{facts.accountName}</span><Logo /></div>
          {render(s)}
          <div className="pfoot"><span>{footer}</span><span>{i + 2}</span></div>
        </div>
      ))}
    </div>
  );
}
const SECTION_RENDERS: Record<string, true> = { waiting: true, today_after: true, solution: true, value: true, why_now: true, roi: true, why_us: true, pricing: true, plan: true, next: true, cover: true };
