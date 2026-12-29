import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { Side } from "@verity/core";
import { api, moneyK, type ConfirmedHome } from "../api";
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

type Step = { gate: number; name: string; count: number; amount: number; medianDays: number | null; deals: { id: string; name: string; amount: number }[] };

/** Open money at each of our stages, or at each question buyers are working through. The bigger the bubble, the more is waiting there. */
export function MoneyPath({ steps, side }: { steps: Step[]; side: Side }) {
  const [open, setOpen] = useState<number | null>(null);
  const max = Math.max(...steps.map((s) => s.amount), 1), at = steps.find((s) => s.gate === open && s.count);
  if (!steps.some((s) => s.count)) return null;
  return (
    <section className="card">
      <div className="card-head"><h2>{side === "ours" ? "Open money by stage" : "What buyers may be asking themselves"}</h2><span className="note">{side === "ours" ? "Click a stage to see its deals" : "Open money at each question. Click one to see its deals"}</span></div>
      <div className="t-path" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((s) => {
          const size = s.count ? Math.max(40, Math.round(Math.sqrt(s.amount / max) * 118)) : 16;
          return (
            <button key={s.gate} disabled={!s.count} aria-expanded={s.count ? open === s.gate : undefined} onClick={() => setOpen(open === s.gate ? null : s.gate)}
              aria-label={s.count ? `${s.name}: ${s.count} deal${s.count === 1 ? "" : "s"}, ${moneyK(s.amount)}` : `${s.name}: no deals`}>
              <span className="spot"><span className={`bub${!s.count ? " none" : s.amount === max ? " most" : ""}`} style={{ ["--b" as string]: size, fontSize: size > 90 ? 21 : size > 60 ? 14 : 11 }}>{s.count > 0 && moneyK(s.amount)}</span></span>
              <span className="who"><b>{s.name}</b>{s.count > 0 && <span className="note">{s.count} deal{s.count === 1 ? "" : "s"}{s.medianDays !== null ? `, ${s.medianDays} days` : ""}</span>}</span>
            </button>
          );
        })}
      </div>
      {at && <div className="t-deals">{at.deals.map((d) => <Link key={d.id} to={`/deals/${d.id}`}><b>{d.name}</b> {moneyK(d.amount)}</Link>)}{at.count > at.deals.length && <span className="note">and {at.count - at.deals.length} more</span>}</div>}
    </section>
  );
}
