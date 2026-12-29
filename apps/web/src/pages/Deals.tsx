import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, moneyK, type DealsHome } from "../api";
import { ConfirmedRevenue } from "../components/ConfirmedRevenue";
import { useSide } from "../components/Side";
import { Skeleton } from "../components/ui";
import { BUYER_PATH } from "@verity/core";

type View = "date" | "board" | "map" | "list";
type Deal = DealsHome["deals"][number];
const CAT: Record<string, [string, string, string]> = { commit: ["Commit", "#EEF3F9", "#0F2A4A"], best_case: ["Best case", "#FEF3C7", "#92400E"], pipeline: ["Pipeline", "#F1F5F9", "#64748B"], omit: ["Omit", "#F1F5F9", "#94A3B8"] };
const truthColor = (t: number) => (t >= 65 ? "#0D9488" : t >= 40 ? "#0F2A4A" : "#D97706");
const TONE = { green: "#afce53", accent: "#7FA1C9", red: "#F87171" };

function CopyAsk({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return <button className="btn" style={{ alignSelf: "flex-start", fontSize: 13, padding: "6px 10px" }} onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); } catch { setDone(false); } }}>{done ? "Copied" : "Copy the question"}</button>;
}

export function Deals() {
  const nav = useNavigate(), theirs = useSide() === "buyer";
  const [scope, setScope] = useState<DealsHome["scope"] | null>(null);
  const [view, setView] = useState<View>("date");
  const q = useQuery({ queryKey: ["deals-home", scope], queryFn: () => api<DealsHome>(`/home/deals${scope ? `?scope=${scope}` : ""}`) });
  if (q.isLoading) return <><Skeleton height={120} /><Skeleton height={420} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const h = q.data;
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
        <h1>{landing(h)}</h1><div className="note">{moneyK(h.total)} open across {h.deals.length} deal{h.deals.length === 1 ? "" : "s"}</div>
      </div>
        <div className="seg" role="tablist" aria-label="Which deals">{([["mine", "My deals"], ["quarter", "Closing this quarter"], ...(h.isLead ? [["team", "My team"]] : [])] as [DealsHome["scope"], string][]).map(([k, l]) => <button key={k} role="tab" aria-selected={h.scope === k} onClick={() => setScope(k)}>{l}</button>)}</div>
      </div>

        <section className="card" style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="card-head" style={{ marginBottom: 0 }}>
            <h2>{theirs ? "What buyers may be asking themselves" : view === "date" ? "By signing date" : view === "board" ? "By stage" : view === "map" ? "Evidence map" : "All deals"}<span className="note" style={{ fontWeight: 400, marginLeft: 8 }}>{theirs ? "" : view === "board" ? "color is proof, height is size" : view === "map" ? "what the buyer backs, by close date" : ""}</span></h2>
            {!theirs && <div className="seg" role="tablist" aria-label="View">{([["date", "By date"], ["board", "By stage"], ["map", "Evidence map"], ["list", "List"]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}>{l}</button>)}</div>}
          </div>
          {h.deals.length === 0 ? <div className="empty">No open deals here.</div> : theirs ? (
            <BuyerBoard h={h} />
          ) : view === "date" ? <DateBoard h={h} /> : view === "board" ? (
            <div style={{ display: "grid", gridTemplateColumns: `repeat(${h.stages.length}, minmax(132px, 1fr))`, gap: 8, overflowX: "auto" }}>
              {h.stages.map((s) => {
                const ds = h.deals.filter((d) => d.stage === s.key);
                return (
                  <div key={s.key} style={{ background: "#f8fafc", borderRadius: 12, padding: 10, display: "flex", flexDirection: "column", gap: 8, minHeight: 280 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}><b style={{ fontSize: 13 }}>{s.label}</b><span className="note" style={{ fontSize: 12 }}>{moneyK(ds.reduce((a, d) => a + d.amount, 0))}</span></div>
                    {ds.map((d) => (
                      <Link key={d.id} to={`/deals/${d.id}`} style={{ display: "block", color: "inherit", textDecoration: "none", background: "#fff", border: "1px solid var(--line)", borderLeft: `5px solid ${truthColor(d.truth)}`, borderRadius: 12, padding: `${8 + Math.round((d.amount / maxAmt) * 18)}px 12px` }}>
                        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "2px 6px" }}><b style={{ fontSize: 13 }}>{d.name}</b><span style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 14 }}>{moneyK(d.amount)}</span></div>
                        <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 6, flexWrap: "wrap" }}>
                          <span className="pill" style={{ background: CAT[d.call]![1], color: CAT[d.call]![2], fontSize: 11, padding: "2px 8px" }}>{CAT[d.call]![0]}</span>
                          <span className="note" style={{ fontSize: 11 }}>proof {d.truth}%{d.closeLabel ? ` · ${d.closeLabel}` : ""}</span>
                        </div>
                        {badges(d).slice(0, 2).map((b) => <div key={b.t} style={{ fontSize: 11, fontWeight: 700, color: b.c, marginTop: 5 }}>{b.t}</div>)}
                        {d.apart && <div style={{ fontSize: 11, lineHeight: 1.4, color: "var(--amber)", marginTop: 5 }} title={d.apart.line}>Buyer: &ldquo;{d.apart.question}&rdquo;</div>}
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

        <Passed h={h} />
        <ConfirmedRevenue scope={h.scope === "team" ? "team" : "mine"}>
          <div style={{ fontSize: 13, color: "#94a3b8" }}>{h.counts.moved} moved forward this week, {h.counts.slipping} could slip this quarter, {h.counts.stuck} stuck for 30 days or more.</div>
        </ConfirmedRevenue>

        {h.pattern && (
          <div className="tile accent" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <span className="pill" style={{ background: "var(--accent)", color: "#fff" }}>Pattern</span>
            <span style={{ flex: "1 1 360px", fontSize: 14, lineHeight: 1.45 }}>{h.pattern.text}<span className="note" style={{ display: "block", marginTop: 4 }}>Ask: "{h.pattern.ask}"</span></span>
            <CopyAsk text={h.pattern.ask} />
          </div>
        )}
        <div className="cotwo dealside">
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
        </div>
    </>
  );
}

const month = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "long" });
const sum = (ds: Deal[]) => ds.reduce((a, d) => a + d.amount, 0);
/** When each deal is due: what's already late, this week, then month by month. */
function byDate(deals: Deal[]): { key: string; label: string; deals: Deal[]; late?: boolean }[] {
  const sorted = [...deals].sort((a, b) => (a.closeDate ?? "9").localeCompare(b.closeDate ?? "9")), out: { key: string; label: string; deals: Deal[]; late?: boolean }[] = [];
  for (const d of sorted) {
    const n = d.daysToClose, key = !d.closeDate ? "none" : n! < 0 ? "late" : n! <= 7 ? "week" : d.closeDate.slice(0, 7), label = key === "none" ? "No date" : key === "late" ? "Date has passed" : key === "week" ? "This week" : month(d.closeDate!);
    const col = out.find((c) => c.key === key);
    if (col) col.deals.push(d); else out.push({ key, label, deals: [d], ...(key === "late" ? { late: true } : {}) });
  }
  return out;
}
/** When the money lands, in one sentence. */
function landing(h: DealsHome): string {
  if (!h.deals.length) return "No open deals here";
  const top = byDate(h.deals).filter((c) => !["none", "late"].includes(c.key)).sort((a, b) => sum(b.deals) - sum(a.deals))[0], whose = h.scope === "team" ? "the team\u2019s" : "your";
  if (!top) return `None of ${whose} ${moneyK(h.total)} has a date ahead of it`;
  const when = top.key === "week" ? "this week" : `in ${top.label}`;
  return sum(top.deals) === h.total ? `All of ${whose} ${moneyK(h.total)} is due ${when}` : `${moneyK(sum(top.deals))} of ${whose} ${moneyK(h.total)} is due ${when}`;
}

function DateBoard({ h }: { h: DealsHome }) {
  return (
    <div className="dates">{byDate(h.deals).map((c) => (
      <section key={c.key} className={c.late ? "late" : undefined} style={{ flexGrow: Math.min(3, Math.ceil(c.deals.length / 3)) }} aria-label={c.label}>
        <div className="hd"><h3>{c.label}</h3><b>{moneyK(sum(c.deals))}</b></div>
        <div className="in">{c.deals.map((d) => { const at = BUYER_PATH.findIndex((s) => s.key === d.buyer.step); return (
          <Link key={d.id} to={`/deals/${d.id}`}>
            <b>{d.name}</b><span className="top"><span>{moneyK(d.amount)}</span><span>{d.closeLabel ?? ""}</span></span>
            <span className="seven" aria-hidden="true">{BUYER_PATH.slice(0, 6).map((s, i) => <i key={s.key} className={d.buyer.changed ? (i === at ? "warn" : undefined) : i < at ? "past" : i === at ? "now" : undefined} />)}</span>
            <span className="note">They&rsquo;re asking: {d.buyer.question}</span>{d.stuck && <span className="stuck">Stuck {d.daysInStage} days</span>}{h.scope === "team" && !d.mine && <span className="note">{d.owner}</span>}
          </Link>); })}</div>
      </section>))}</div>
  );
}

/** Dates that came and went. Each one needs a new date from the buyer. */
function Passed({ h }: { h: DealsHome }) {
  const late = h.deals.filter((d) => d.daysToClose !== null && d.daysToClose < 0).sort((a, b) => b.amount - a.amount), mine = late.filter((d) => d.mine).slice(0, 4);
  if (!late.length) return null;
  const names = late.slice(0, 3).map((d) => d.name).join(late.length === 2 ? " and " : ", ") + (late.length > 3 ? ` and ${late.length - 3} more` : "");
  return (
    <section className="card passed">
      <div><h2>{late.length === 1 ? "One date has" : `${late.length} dates have`} already passed: {names}</h2><p>Ask {late.length === 1 ? "them" : "each of them"}: &ldquo;What has to happen before you can sign?&rdquo;</p></div>
      <div className="g-btns">{mine.map((d, i) => <Link key={d.id} className={`btn${i ? "" : " light"}`} to={`/deals/${d.id}?write=date`}>Write to {d.name}</Link>)}</div>
    </section>
  );
}

/** Deals by the question each buyer is on, in the order buyers ask them. */
function BuyerBoard({ h }: { h: DealsHome }) {
  const [open, setOpen] = useState<string[]>([]);
  return (
    <div className="bboard">
      {BUYER_PATH.filter((s) => s.proof.length || h.deals.some((d) => d.buyer.step === s.key)).map((s) => {
        const ds = h.deals.filter((d) => d.buyer.step === s.key).sort((a, b) => b.amount - a.amount), all = open.includes(s.key);
        return (
          <section key={s.key} aria-label={s.question} className={ds.length ? undefined : "none"}>
            <div className="qhead"><h3>&ldquo;{s.question}&rdquo;</h3><div className="note">{ds.length ? `${ds.length} deal${ds.length === 1 ? "" : "s"}, ${moneyK(ds.reduce((a, d) => a + d.amount, 0))}` : "Nobody right now"}</div>
              {ds.length > 0 && <div className="note" style={{ color: "var(--ink-2)" }}>{s.help}</div>}</div>
            {ds.length > 0 && <div className="qdeals">
              {(all ? ds : ds.slice(0, 6)).map((d) => (
                <Link key={d.id} to={`/deals/${d.id}`}>
                  <span className="top"><b>{d.name}</b><b>{moneyK(d.amount)}</b></span>
                  {d.buyer.who && <span>{d.buyer.who.name}{d.buyer.changed ? " may be back here" : ""}</span>}
                  {d.buyer.matters && <span className="note">{d.buyer.matters.confirmed ? "Matters most" : "You heard"}: {d.buyer.matters.text}</span>}
                  {d.apart && <span style={{ color: "var(--amber)", fontSize: 13 }}>{d.apart.ours}</span>}
                  <span className="note">{h.scope === "team" && !d.mine ? `${d.owner}, ` : ""}{d.closeLabel ? `closes ${d.closeLabel}` : "no close date"}</span>
                </Link>
              ))}
              {ds.length > 6 && <button className="btn link" onClick={() => setOpen(all ? open.filter((k) => k !== s.key) : [...open, s.key])}>{all ? "Show fewer" : `Show ${ds.length - 6} more`}</button>}
            </div>}
          </section>
        );
      })}
    </div>
  );
}
