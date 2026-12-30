import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, moneyK, type ConfirmedHome, type MoneyStep } from "../api";
import { Hero } from "./Hero";
import { Skeleton } from "./ui";

/** A ring that fills to a percentage, with anything in the middle. */
export function Ring({ pct, size = 78, stroke = 8, track, color, label, children }: { pct: number; size?: number; stroke?: number; track: string; color: string; label: string; children: ReactNode }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  return (
    <div className="t-ring" style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        {pct > 0 && <circle className="ring" cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${(Math.min(pct, 100) / 100) * c} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />}
      </svg>
      <div>{children}</div>
    </div>
  );
}

/** The top of Today: Confirmed Revenue, and the quarter as one bar. */
export function TopNumbers({ scope, won, proven, called, quota }: { scope: "mine" | "team"; won: number; /** Won plus what the buyer backs. */ proven: number; /** Won plus Commit. */ called: number; quota: number }) {
  const q = useQuery({ queryKey: ["confirmed-revenue", scope], queryFn: () => api<ConfirmedHome>(`/home/confirmed?scope=${scope}`), refetchOnMount: "always" });
  const c = q.data, of = Math.max(quota, called, proven, 1), w = (n: number) => `${(Math.max(0, n) / of) * 100}%`, gap = Math.max(0, called - proven);
  return (
    <div className="t-top">
      {c ? (
        <section className="t-conf" aria-label="Confirmed Revenue">
          <Ring pct={c.pct} track="#1e4976" color="var(--lime)" label={`${c.pct}% of ${moneyK(c.open)} open`}><b style={{ fontSize: 16 }}>{c.pct}%</b></Ring>
          <div style={{ minWidth: 0 }}>
            <div className="hero-sub" title="Open deals where the buyer told you the problem, what it's worth and who signs">Confirmed Revenue</div>
            <div className="t-num">{moneyK(c.confirmed)}</div>
            <div className="hero-sub">{c.change ? <b style={{ color: c.change > 0 ? "#c6de80" : "#fca5a5" }}>{c.change > 0 ? "+" : "\u2212"}{moneyK(Math.abs(c.change))} this week</b> : `of ${moneyK(c.open)} open`}</div>
          </div>
        </section>
      ) : <Skeleton height={118} />}
      <section className="t-quota" aria-label="Quota">
        <div className="stack" aria-hidden="true"><i style={{ width: w(won), background: "#14b8a6" }} /><i style={{ width: w(proven - won), background: "#5b8c14" }} /><i className="gap" style={{ width: w(gap) }} /></div>
        <div className="key">
          <span><i style={{ background: "#14b8a6" }} /><b>{moneyK(won)}</b> won</span>
          <span><i style={{ background: "#5b8c14" }} /><b>{moneyK(Math.max(0, proven - won))}</b> proven</span>
          <span><i style={{ background: "#f59e0b" }} /><b>{moneyK(gap)}</b> called, not proven</span>
          <span className="q">{quota ? <>Quota <b>{moneyK(quota)}</b></> : "No quota set"}</span>
        </div>
      </section>
    </div>
  );
}

/** How many of today's moves are done. */
export function DoneSteps({ done, of }: { done: number; of: number }) {
  if (!of) return null;
  return <div className="t-steps" role="img" aria-label={`${done} of ${of} moves done`}><span className="note">{done} of {of} done</span>{Array.from({ length: of }, (_, i) => <i key={i} className={i < done ? "on" : undefined} />)}</div>;
}

export interface MoneyBar { key: string; name: string; amount: number; count: number; /** "3 deals", or whatever is counted. */ of: string; /** Money to worry about. */ risk?: boolean; list?: { id: string; name: string; amount: number; to: string }[] }

/** The top of Today for everyone: all the open money, and where it is. The taller the bar, the more is there. Click one to see what's in it. */
export function AllMoney({ eyebrow, title, bars, label, children }: { eyebrow: string; title: string; bars: MoneyBar[]; label: string; children?: ReactNode }) {
  const [open, setOpen] = useState<string | null>(null);
  const max = Math.max(...bars.map((b) => b.amount), 1), at = bars.find((b) => b.key === open && b.list?.length);
  return (
    <Hero label={label} eyebrow={eyebrow} title={title}>
      {bars.some((b) => b.count) && <div className="mbars" style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }}>
        {bars.map((b) => {
          const inside = <><span className="col" aria-hidden="true"><i className={b.count && b.risk ? "risk" : b.count && b.amount === max ? "most" : undefined} style={{ ["--h" as string]: b.count ? Math.max(0.1, b.amount / max) : 0.03 }} /></span><b>{b.count ? moneyK(b.amount) : "\u2013"}</b><span>{b.name}</span><em>{b.count ? b.of : ""}</em></>;
          return b.list ? <button key={b.key} disabled={!b.count} aria-expanded={b.count ? open === b.key : undefined} onClick={() => setOpen(open === b.key ? null : b.key)}>{inside}</button> : <div key={b.key}>{inside}</div>;
        })}
      </div>}
      {at && <div className="mlist">{at.list!.map((d) => <Link key={d.id} to={d.to}><b>{d.name}</b> {moneyK(d.amount)}</Link>)}{at.count > at.list!.length && <span className="sub">and {at.count - at.list!.length} more</span>}</div>}
      {children}
    </Hero>
  );
}

/** Open deals by our stage, or by the question their buyers may be on. */
export const dealBars = (steps: MoneyStep[]): MoneyBar[] => steps.map((s) => ({ key: `${s.gate}${s.name}`, name: s.name, amount: s.amount, count: s.count, of: `${s.count} deal${s.count === 1 ? "" : "s"}`, list: s.deals.map((d) => ({ ...d, to: `/deals/${d.id}` })) }));
/** Where the two sides disagree, as one line in the navy top. */
export function Clash({ count, amount }: { count: number; amount: number }) {
  return count ? <div className="clash" role="note"><strong>The two sides disagree on {count} deal{count === 1 ? "" : "s"}, {moneyK(amount)}.</strong><a href="#apart" onClick={(e) => { e.preventDefault(); document.getElementById("apart")?.scrollIntoView({ behavior: "smooth", block: "center" }); }}>See which</a></div> : null;
}
