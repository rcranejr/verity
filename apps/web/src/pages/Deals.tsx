import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, moneyK, type DealsHome } from "../api";
import { Skeleton } from "../components/ui";

type View = "board" | "map" | "list";
const CAT: Record<string, [string, string, string]> = { commit: ["Commit", "#EEF3F9", "#0F2A4A"], best_case: ["Best case", "#FEF3C7", "#92400E"], pipeline: ["Pipeline", "#F1F5F9", "#64748B"], omit: ["Omit", "#F1F5F9", "#94A3B8"] };
const BAR: Record<string, string> = { commit: "#2DD4BF", best_case: "#F59E0B", pipeline: "#7FA1C9" };
const truthColor = (t: number) => (t >= 65 ? "#0D9488" : t >= 40 ? "#0F2A4A" : "#D97706");
const TONE = { green: "#2DD4BF", accent: "#7FA1C9", red: "#F87171" };

function CopyAsk({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return <button className="btn" style={{ alignSelf: "flex-start", fontSize: 13, padding: "6px 10px" }} onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); } catch { setDone(false); } }}>{done ? "Copied" : "Copy the question"}</button>;
}

export function Deals() {
  const nav = useNavigate();
  const [scope, setScope] = useState<DealsHome["scope"] | null>(null);
  const [view, setView] = useState<View>("board");
  const q = useQuery({ queryKey: ["deals-home", scope], queryFn: () => api<DealsHome>(`/home/deals${scope ? `?scope=${scope}` : ""}`) });
  if (q.isLoading) return <><Skeleton height={120} /><Skeleton height={420} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const h = q.data;
  const max = Math.max(...h.cats.map((c) => c.call), 1);
  const maxAmt = Math.max(...h.deals.map((d) => d.amount), 1);
  // A flag on most cards says nothing, so "New" shows only while new deals are the exception.
  const newIsRare = h.deals.filter((d) => d.isNew).length <= h.deals.length / 3;
  const badges = (d: DealsHome["deals"][number]) => [
    d.stuck ? { t: `Stuck ${d.daysInStage} days`, c: "#B91C1C" } : null,
    d.isNew && newIsRare ? { t: "New this week", c: "#0F2A4A" } : null,
    d.movedThisWeek ? { t: "Moved this week", c: "#0F766E" } : null,
    d.call !== "omit" && d.call !== d.evidence && ["commit", "best_case"].includes(d.call) ? { t: `Evidence says ${CAT[d.evidence]![0]}`, c: "#92400E" } : null,
  ].filter(Boolean) as { t: string; c: string }[];

  return (
    <>
      <div className="page-head"><div>
        <div className="crumb">Deals · your pipeline</div>
        <h1>{h.headline}</h1>
      </div>
        <div className="seg" role="tablist" aria-label="Which deals">{([["mine", "My deals"], ["quarter", "Closing this quarter"], ...(h.isLead ? [["team", "My team"]] : [])] as [DealsHome["scope"], string][]).map(([k, l]) => <button key={k} role="tab" aria-selected={h.scope === k} onClick={() => setScope(k)}>{l}</button>)}</div>
      </div>

      <section className="hero">
        <div style={{ flex: "1 1 360px", display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="lbl" style={{ color: "#94a3b8" }}>{moneyK(h.total)} open · your call vs. what the buyer backs</div>
          {h.cats.map((c) => (
            <div key={c.key} style={{ display: "grid", gridTemplateColumns: "84px minmax(0, 1fr) 130px", gap: 10, alignItems: "center", fontSize: 13 }}>
              <span style={{ color: "#cbd5e1" }}>{CAT[c.key]![0]}</span>
              <div style={{ position: "relative", height: 18, background: "#1e4976", borderRadius: 6, overflow: "hidden" }}>
                <div style={{ position: "absolute", inset: "0 auto 0 0", width: `${(c.call / max) * 100}%`, background: "#2e5a8e" }} />
                <div style={{ position: "absolute", inset: "0 auto 0 0", width: `${(c.backed / max) * 100}%`, background: BAR[c.key] }} />
              </div>
              <span><b>{moneyK(c.backed)}</b> <span style={{ color: "#94a3b8" }}>of {moneyK(c.call)}</span></span>
            </div>
          ))}
          <div style={{ fontSize: 12, color: "#94a3b8" }}>Bright: backed by the buyer's words or actions. Grey: your call only.</div>
        </div>
        <div style={{ flex: "1 1 340px", display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 18 }}>
          <div><div className="big" style={{ color: "#5EEAD4" }}>{h.counts.moved}</div><div className="hero-sub">moved forward this week</div></div>
          <div><div className="big" style={{ color: "#FCA5A5" }}>{h.counts.slipping}</div><div className="hero-sub">could slip this quarter</div></div>
          <div><div className="big" style={{ color: "#FDE68A" }}>{h.counts.stuck}</div><div className="hero-sub">stuck in a stage 30+ days</div></div>
        </div>
      </section>

      {h.pattern && (
        <div className="tile accent" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span className="pill" style={{ background: "var(--accent)", color: "#fff" }}>Pattern</span>
          <span style={{ flex: "1 1 360px", fontSize: 14, lineHeight: 1.45 }}>{h.pattern.text}<span className="note" style={{ display: "block", marginTop: 4 }}>Ask: "{h.pattern.ask}"</span></span>
          <CopyAsk text={h.pattern.ask} />
        </div>
      )}

      <div className="row">
        <section className="card" style={{ flex: "999 1 600px", minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="card-head" style={{ marginBottom: 0 }}>
            <h2>{view === "board" ? "By stage" : view === "map" ? "Evidence map" : "All deals"}<span className="note" style={{ fontWeight: 400, marginLeft: 8 }}>{view === "board" ? "color is proof, height is size" : view === "map" ? "what the buyer backs, by close date" : ""}</span></h2>
            <div className="seg" role="tablist" aria-label="View">{([["board", "Board"], ["map", "Evidence map"], ["list", "List"]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}>{l}</button>)}</div>
          </div>
          {h.deals.length === 0 ? <div className="empty">No open deals here.</div> : view === "board" ? (
            <div style={{ display: "grid", gridTemplateColumns: `repeat(${h.stages.length}, minmax(160px, 1fr))`, gap: 10, overflowX: "auto" }}>
              {h.stages.map((s) => {
                const ds = h.deals.filter((d) => d.stage === s.key);
                return (
                  <div key={s.key} style={{ background: "#f8fafc", borderRadius: 12, padding: 10, display: "flex", flexDirection: "column", gap: 8, minHeight: 280 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}><b style={{ fontSize: 13 }}>{s.label}</b><span className="note" style={{ fontSize: 12 }}>{moneyK(ds.reduce((a, d) => a + d.amount, 0))}</span></div>
                    {ds.map((d) => (
                      <Link key={d.id} to={`/deals/${d.id}`} style={{ display: "block", color: "inherit", textDecoration: "none", background: "#fff", border: "1px solid var(--line)", borderLeft: `5px solid ${truthColor(d.truth)}`, borderRadius: 12, padding: `${8 + Math.round((d.amount / maxAmt) * 18)}px 12px` }}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}><b style={{ fontSize: 13 }}>{d.name}</b><span style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 14 }}>{moneyK(d.amount)}</span></div>
                        <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 6, flexWrap: "wrap" }}>
                          <span className="pill" style={{ background: CAT[d.call]![1], color: CAT[d.call]![2], fontSize: 11, padding: "2px 8px" }}>{CAT[d.call]![0]}</span>
                          <span className="note" style={{ fontSize: 11 }}>proof {d.truth}%{d.closeLabel ? ` · ${d.closeLabel}` : ""}</span>
                        </div>
                        {badges(d).slice(0, 2).map((b) => <div key={b.t} style={{ fontSize: 11, fontWeight: 700, color: b.c, marginTop: 5 }}>{b.t}</div>)}
                        {h.scope === "team" && !d.mine && <div className="note" style={{ fontSize: 11, marginTop: 4 }}>{d.owner}</div>}
                      </Link>
                    ))}
                  </div>
                );
              })}
            </div>
          ) : view === "map" ? (() => {
            const maxDays = Math.max(30, ...h.deals.map((d) => d.daysToClose ?? 0));
            return (
              <svg width="100%" viewBox="0 0 640 360" role="img" aria-label="Deals by days to close and deal proof, sized by amount">
                <rect x="50" y="10" width="570" height="150" fill="#F0FDFA" /><rect x="50" y="160" width="570" height="160" fill="#FEF2F2" />
                <text x="608" y="30" fontSize="12" fontWeight="700" fill="#0F766E" textAnchor="end">Backed by the buyer</text>
                <text x="608" y="310" fontSize="12" fontWeight="700" fill="#B91C1C" textAnchor="end">Your call only</text>
                <line x1="50" y1="160" x2="620" y2="160" stroke="#CBD5E1" strokeDasharray="4 4" />
                <text x="335" y="346" fontSize="12" fill="#64748B" textAnchor="middle">Days to close →</text>
                <text x="18" y="165" fontSize="12" fill="#64748B" textAnchor="middle" transform="rotate(-90 18 165)">Deal proof →</text>
                {h.deals.map((d) => {
                  const x = 70 + (Math.max(0, d.daysToClose ?? maxDays) / maxDays) * 530; const y = 310 - (d.truth / 100) * 290; const r = 7 + Math.sqrt(d.amount / maxAmt) * 22;
                  return <g key={d.id} style={{ cursor: "pointer" }} onClick={() => nav(`/deals/${d.id}`)} role="button" tabIndex={0} aria-label={`${d.name}: proof ${d.truth}%, ${d.daysToClose ?? "?"} days to close`} onKeyDown={(e) => { if (e.key === "Enter") nav(`/deals/${d.id}`); }}>
                    <circle cx={x} cy={y} r={r} fill={truthColor(d.truth)} fillOpacity={0.8} stroke="#fff" strokeWidth="1.5" />
                    <text x={x} y={y + r + 12} fontSize="11" fontWeight="700" textAnchor="middle" fill="#0A1D33">{d.name.split(" ")[0]}</text></g>;
                })}
              </svg>
            );
          })() : (
            <div style={{ overflowX: "auto" }}><table style={{ minWidth: 680 }}>
              <thead><tr><th>Deal</th><th>Stage</th><th>Your call</th><th>Evidence</th><th>Proof</th><th style={{ textAlign: "right" }}>Amount</th><th>Close</th></tr></thead>
              <tbody>{h.deals.map((d) => (
                <tr key={d.id} style={{ cursor: "pointer" }} onClick={() => nav(`/deals/${d.id}`)}>
                  <td><Link to={`/deals/${d.id}`} style={{ fontWeight: 600 }}>{d.name}</Link>{h.scope === "team" && <div className="note" style={{ fontSize: 12 }}>{d.owner}</div>}</td>
                  <td>{d.stageLabel}</td>
                  <td><span className="pill" style={{ background: CAT[d.call]![1], color: CAT[d.call]![2] }}>{CAT[d.call]![0]}</span></td>
                  <td><span className="pill" style={{ background: CAT[d.evidence]![1], color: CAT[d.evidence]![2] }}>{CAT[d.evidence]![0]}</span></td>
                  <td style={{ width: 130 }}><div style={{ display: "flex", gap: 6, alignItems: "center" }}><div className="bar" style={{ flex: 1 }}><div style={{ width: `${d.truth}%`, background: truthColor(d.truth) }} /></div><b style={{ fontSize: 12 }}>{d.truth}%</b></div></td>
                  <td style={{ textAlign: "right", fontWeight: 600 }}>{moneyK(d.amount)}</td>
                  <td>{d.closeLabel ?? "—"}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </section>

        <aside style={{ flex: "1 1 300px", maxWidth: 380, display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10, borderColor: "#fecaca" }}>
            <span className="lbl" style={{ color: "var(--red)" }}>Could slip</span>
            {h.slips.length === 0 ? <span className="note">Nothing at risk right now.</span> : h.slips.map((s) => (
              <div key={s.id} style={{ borderTop: "1px solid var(--line)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><Link to={`/deals/${s.id}`} style={{ fontWeight: 700, fontSize: 14 }}>{s.name}</Link><span style={{ fontFamily: "var(--display)", fontWeight: 700 }}>{moneyK(s.amount)}</span></div>
                <span style={{ fontSize: 13, lineHeight: 1.4 }}>{s.why}</span>
                <span className="note" style={{ fontSize: 12 }}>Ask: "{s.ask}"</span>
                <CopyAsk text={s.ask} />
              </div>
            ))}
          </div>
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span className="lbl">What moved this week</span>
            {h.feed.length === 0 ? <span className="note">Quiet week.</span> : h.feed.map((f, i) => (
              <Link key={i} to={`/deals/${f.dealId}`} style={{ display: "flex", gap: 10, alignItems: "flex-start", borderTop: "1px solid var(--line)", paddingTop: 8, color: "inherit", textDecoration: "none" }}>
                <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: TONE[f.tone], marginTop: 6, flex: "0 0 8px" }} />
                <span style={{ fontSize: 13, lineHeight: 1.45 }}><b>{f.deal}</b> {f.text}</span>
              </Link>
            ))}
          </div>
        </aside>
      </div>
    </>
  );
}
