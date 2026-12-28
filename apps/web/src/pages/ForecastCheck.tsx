import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { questionLabel, type CheckGroup, type ForecastCheck as Check, type WinPattern } from "@verity/core";
import { api, moneyK } from "../api";
import { ForecastTabs } from "../components/ForecastTabs";
import { Skeleton } from "../components/ui";

type Data = Check & { quarter: { fiscalYear: number; quarter: number }; read: { calls: number; emails: number; day: number }; wins: { ready: boolean; closed: number; needed: number; patterns: WinPattern[] } };
const GROUPS: { key: CheckGroup; label: string; note: string; color: string }[] = [
  { key: "confirmed", label: "Confirmed", note: "The buyer said what the problem is, what it\u2019s worth and who signs", color: "#afce53" },
  { key: "some", label: "Partly confirmed", note: "The buyer confirmed something, but not all three", color: "#4f8fd0" },
  { key: "none", label: "Nothing from the buyer", note: "Only the seller\u2019s word", color: "#f59e0b" },
];
const CATEGORY: Record<string, string> = { commit: "Commit", best_case: "Best case" };

/** One question about this quarter's forecast: how much of it has a buyer confirmed? Made to be shown to someone, on screen or on paper. */
export function ForecastCheck() {
  const q = useQuery({ queryKey: ["forecast-check"], queryFn: () => api<Data>("/forecast-check") });
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  if (!q.data) return <><Skeleton height={160} /><Skeleton height={320} /></>;
  const d = q.data, any = d.total ? d.groups.confirmed.pct + d.groups.some.pct : 0, read = d.read;
  return (
    <>
      <div className="page-head">
        <div><div className="crumb">FY{d.quarter.fiscalYear} Q{d.quarter.quarter} · Commit and best case, still open</div><h1>Forecast check</h1></div>
        <div className="no-print" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}><ForecastTabs /><button className="btn" onClick={() => window.print()}>Print</button></div>
      </div>

      {d.deals === 0 ? <div className="card empty">No open deals are in commit or best case this quarter. Connect your CRM, or put deals in a forecast category, and the check fills in.</div> : <>
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.3 }}>{moneyK(d.total)} is in the forecast. Buyers have confirmed something on {any}% of it.</div>
          <div className="checkbar" role="img" aria-label={GROUPS.map((g) => `${g.label} ${d.groups[g.key].pct}%`).join(", ")}>
            {GROUPS.map((g) => d.groups[g.key].amount > 0 && <div key={g.key} style={{ flex: d.groups[g.key].amount, background: g.color }} />)}
          </div>
          <div className="grid3">
            {GROUPS.map((g) => (
              <div key={g.key} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 600 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: g.color }} />{g.label}</div>
                <div style={{ fontSize: 24, fontWeight: 600 }}>{moneyK(d.groups[g.key].amount)}</div>
                <div className="note">{d.groups[g.key].deals} {d.groups[g.key].deals === 1 ? "deal" : "deals"}. {g.note}.</div>
              </div>
            ))}
          </div>
          <div className="note" style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
            Based on {read.calls} {read.calls === 1 ? "call" : "calls"} and {read.emails} {read.emails === 1 ? "email" : "emails"} on these deals, plus answers buyers sent directly. It can only count what Selverity can see.
            {read.day < 7 && ` ${read.day ? `This is day ${read.day} of the first week.` : "No calls or emails have arrived yet."} Connect calendars, email and calls, and give it a full week before you use the number.`}
          </div>
        </section>

        <section className="card">
          <div className="card-head"><h2>Deal by deal</h2><span className="note">Biggest first</span></div>
          {d.list.map((x) => { const g = GROUPS.find((y) => y.key === x.group)!; return (
            <div key={x.id} className="paper">
              <div style={{ flex: "1 1 240px", minWidth: 0 }}><Link to={`/deals/${x.id}`} style={{ fontWeight: 600 }}>{x.name}</Link><div className="note">{x.owner} · {CATEGORY[x.category] ?? x.category}</div></div>
              <div style={{ fontWeight: 600, minWidth: 70, textAlign: "right" }}>{moneyK(x.amount)}</div>
              <div style={{ flex: "0 0 200px", display: "flex", alignItems: "center", gap: 8, fontSize: 14 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: g.color, flex: "none" }} />{x.confirmed ? `${x.confirmed} of 8 confirmed` : g.label}</div>
            </div>
          ); })}
        </section>
      </>}

      <section className="card no-print">
        <h2>What predicts a win here</h2>
        {!d.wins.ready ? <div className="note" style={{ marginTop: 6 }}>Selverity has recorded {d.wins.closed} closed {d.wins.closed === 1 ? "deal" : "deals"} so far. After {d.wins.needed}, with at least five won and five lost, this shows which buyer confirmations go with winning.</div>
          : d.wins.patterns.length === 0 ? <div className="note" style={{ marginTop: 6 }}>Across {d.wins.closed} closed deals, no single confirmation goes with winning more often yet.</div>
          : d.wins.patterns.slice(0, 3).map((p) => <div key={p.key} style={{ fontSize: 15, marginTop: 8 }}>With &ldquo;{questionLabel(p.key)}&rdquo; confirmed, you won <b>{p.withRate}%</b> of {p.withDeals} deals. Without it, {p.withoutRate}% of {p.withoutDeals}.</div>)}
      </section>
    </>
  );
}
