import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, dateLabel, moneyK } from "../api";
import { Skeleton } from "../components/ui";

type Band = "thriving" | "steady" | "watch" | "risk";
type Part = { key: string; name: string; score: number; value: string; evidence: string };
type Gate = { key: string; text: string; state: "yes" | "part" | "no"; evidence: string };
type Move = { key: string; kind: string; tone: "risk" | "watch" | "grow" | "info"; title: string; why: string; stake: number; cta: string; action: string; expansionId?: string; customerId: string; customer: string };
type Cust = {
  id: string; name: string; arr: number; renewalDate: string | null; daysToRenewal: number | null; csm: string | null; ae: string | null; stage: string; expansionOwner: string;
  pulse: number; band: Band; parts: Part[]; gates: Gate[]; promises: { text: string; today: string | null; status: string; source: string }[];
  expansion: { id: string; title: string; value: number }[]; signals: { headline: string; at: string; kind: string }[]; moves: Move[];
};
type Bench = {
  me: { name: string; role: string }; csms: { id: string; name: string }[]; viewing: string | null; canPick: boolean;
  book: { arr: number; customers: number; bands: { band: Band; arr: number; n: number }[]; renewing90: { arr: number; n: number; atRisk: number }; expansion: number; expansionCustomers: number; nrrCall: number | null; nrrEvidence: number | null };
  moves: Move[]; customers: Cust[]; signals: { headline: string; at: string; kind: string; customer: string; customerId: string }[]; headline: string;
};

const BAND: Record<Band, { label: string; color: string; bg: string }> = {
  thriving: { label: "Thriving", color: "#0f766e", bg: "#ccfbf1" }, steady: { label: "Steady", color: "#0f2a4a", bg: "#eef3f9" },
  watch: { label: "Watch", color: "#b45309", bg: "#fef3c7" }, risk: { label: "At risk", color: "#b91c1c", bg: "#fee2e2" },
};
const WEIGHT: Record<string, number> = { value: 25, sponsor: 20, usage: 20, sentiment: 15, support: 10, outside: 10 };
const TONE: Record<Move["tone"], string> = { risk: "#b91c1c", watch: "#b45309", info: "#0f2a4a", grow: "#0f766e" };
const STAGES: [string, string][] = [["not_started", "Not started"], ["discussed", "Discussed"], ["terms_agreed", "Terms agreed"], ["sent", "Sent"], ["signed", "Signed"]];
const DOT: Record<Gate["state"], string> = { yes: "#0f766e", part: "#b45309", no: "#cbd5e1" };
const ASK: Record<string, (c: Cust) => string> = {
  ask_sponsor: (c) => `Who on your side owns ${c.name}'s results with us now, and could we get 30 minutes before we plan the renewal?`,
  ask_outside: () => `I saw the news. How does it change your plans for the next two quarters, and is there anything we should change on our side?`,
};

/** The CSM's home: the pulse of every customer, what needs them this week, renewals and the signals behind it all. */
export function CSMWorkbench() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const csm = params.get("csm") ?? "";
  const q = useQuery({ queryKey: ["csm", csm], queryFn: () => api<Bench>(`/csm/workbench${csm ? `?csm=${encodeURIComponent(csm)}` : ""}`) });
  const [open, setOpen] = useState<string | null>(params.get("focus"));
  const [asking, setAsking] = useState<{ move: Move; text: string } | null>(null);
  const [done, setDone] = useState<Record<string, string>>({});
  const refresh = () => qc.invalidateQueries({ queryKey: ["csm"] });
  const stage = useMutation({ mutationFn: ({ id, stage }: { id: string; stage: string }) => api(`/customers/${id}/renewal-stage`, { method: "POST", body: JSON.stringify({ stage }) }), onSuccess: refresh });
  const ask = useMutation({
    mutationFn: ({ move, text }: { move: Move; text: string }) => api(`/accounts/${move.customerId}/asks`, { method: "POST", body: JSON.stringify({ moveKey: `csm:${move.key}`, personName: null, channel: "email", askText: text, subject: move.cta }) }),
    onSuccess: (_d, v) => { setDone((x) => ({ ...x, [`${v.move.customerId}:${v.move.key}`]: "Ask logged. Send it from your mailbox." })); setAsking(null); refresh(); },
  });
  const exp = useMutation({
    mutationFn: ({ move }: { move: Move }) => api(`/customers/${move.customerId}/expansion/${move.expansionId}`, { method: "POST", body: JSON.stringify({ action: move.action === "hand" ? "hand" : "draft" }) }),
    onSuccess: (_d, v) => { setDone((x) => ({ ...x, [`${v.move.customerId}:${v.move.key}`]: v.move.action === "hand" ? "Handed to the rep." : "Expansion deal drafted." })); refresh(); },
  });
  if (q.isLoading) return <><Skeleton height={140} /><Skeleton height={420} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const w = q.data;
  const byId = (id: string) => w.customers.find((c) => c.id === id)!;
  const sel = w.customers.find((c) => c.id === open) ?? w.customers.find((c) => c.band === "risk") ?? w.customers[0];
  const renewals = w.customers.filter((c) => c.daysToRenewal !== null && c.daysToRenewal <= 120).sort((a, b) => (a.daysToRenewal ?? 0) - (b.daysToRenewal ?? 0));
  const act = (m: Move) => {
    const c = byId(m.customerId);
    if (m.action === "open") { setOpen(c.id); document.getElementById("customer")?.scrollIntoView({ behavior: "smooth" }); return; }
    if (m.action === "advance") { const i = STAGES.findIndex(([k]) => k === c.stage); stage.mutate({ id: c.id, stage: STAGES[Math.min(i + 1, STAGES.length - 1)]![0] }); return; }
    if (m.action === "hand" || m.action === "draft") { exp.mutate({ move: m }); return; }
    setAsking({ move: m, text: (ASK[m.action] ?? ASK.ask_outside!)(c) });
  };
  const viewing = w.csms.find((c) => c.id === w.viewing);
  return (
    <>
      {w.canPick && w.csms.length > 0 && (
        <div className="seg" role="tablist" aria-label="Whose book" style={{ alignSelf: "flex-start", flexWrap: "wrap" }}>
          <button role="tab" aria-selected={!w.viewing} onClick={() => setParams({})}>All customers</button>
          {w.csms.map((x) => <button key={x.id} role="tab" aria-selected={w.viewing === x.id} onClick={() => setParams({ csm: x.id })}>{x.name}</button>)}
        </div>
      )}
      <div className="hero" style={{ flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch", gap: 18 }}>
        <div>
          <div className="hero-sub">{w.me.role === "csm" ? `CSM Workbench · ${w.me.name}` : viewing ? `${viewing.name}’s book` : "Every customer"}</div>
          <div style={{ fontFamily: "var(--display)", fontSize: 26, fontWeight: 600, marginTop: 4 }}>{w.headline}</div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 14 }}>
          <Stat k="Book" v={moneyK(w.book.arr)} s={`ARR across ${w.book.customers} customers`} />
          <Stat k="Renewing in 90 days" v={moneyK(w.book.renewing90.arr)} s={`${w.book.renewing90.n} customers${w.book.renewing90.atRisk ? `, ${w.book.renewing90.atRisk} on watch or at risk` : ""}`} />
          <Stat k="Expansion seen" v={moneyK(w.book.expansion)} s={`at ${w.book.expansionCustomers} customer${w.book.expansionCustomers === 1 ? "" : "s"}`} />
          <Stat k="Net retention" v={w.book.nrrEvidence === null ? "—" : `${w.book.nrrEvidence}%`} s={w.book.nrrCall === null ? "" : `the evidence backs · your call ${w.book.nrrCall}%`}
            title="Evidence view: ARR, less promises at risk, less half of at-risk customers renewing within a year, plus half of the expansion at thriving customers." />
        </div>
        <div>
          <div style={{ display: "flex", height: 12, borderRadius: 6, overflow: "hidden", background: "#1e4976" }} aria-label="ARR by pulse">
            {w.book.bands.filter((b) => b.arr > 0).map((b) => <div key={b.band} title={`${BAND[b.band].label}: ${moneyK(b.arr)}`} style={{ width: `${(b.arr / Math.max(1, w.book.arr)) * 100}%`, background: BAND[b.band].color }} />)}
          </div>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginTop: 8 }}>
            {w.book.bands.map((b) => <span key={b.band} className="hero-sub"><span style={{ display: "inline-block", width: 9, height: 9, borderRadius: 3, background: BAND[b.band].color, marginRight: 6 }} />{BAND[b.band].label} {moneyK(b.arr)} ({b.n})</span>)}
          </div>
        </div>
      </div>

      <div className="row">
        <div className="col" style={{ flex: "2 1 520px" }}>
          <div className="card">
            <div className="card-head"><div><div className="lbl">Needs you this week</div><div className="note">Worst first. Each one says what’s at stake and gives you one thing to do.</div></div></div>
            {w.moves.length === 0 && <div className="empty">Nothing needs you this week.</div>}
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {w.moves.map((m) => {
                const k = `${m.customerId}:${m.key}`;
                return (
                  <div key={k} className="tile" style={{ borderLeft: `4px solid ${TONE[m.tone]}`, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                      <span className="lbl" style={{ color: TONE[m.tone] }}>{m.kind}</span>
                      <span className="note" style={{ fontWeight: 600 }}>{moneyK(m.stake)} {m.tone === "grow" ? "to add" : "ARR"}</span>
                    </div>
                    <div style={{ fontWeight: 600, fontSize: 15 }}>{m.title}</div>
                    <div className="note">{m.why}</div>
                    {asking && `${asking.move.customerId}:${asking.move.key}` === k ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <textarea rows={3} value={asking.text} onChange={(e) => setAsking({ ...asking, text: e.target.value })} aria-label="What to ask" style={{ font: "inherit", padding: 10, borderRadius: 9, border: "1px solid var(--line)" }} />
                        <div style={{ display: "flex", gap: 8 }}>
                          <button className="btn primary" disabled={ask.isPending} onClick={() => ask.mutate(asking)}>Log the ask</button>
                          <button className="btn" onClick={() => setAsking(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : done[k] ? <div className="success">{done[k]}</div> : (
                      <div><button className="btn primary" disabled={stage.isPending || exp.isPending} onClick={() => act(m)}>{m.cta}</button></div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {sel && (
            <div className="card" id="customer">
              <div className="card-head">
                <div>
                  <div className="lbl">Customer</div>
                  <div style={{ fontFamily: "var(--display)", fontSize: 22, fontWeight: 600 }}>{sel.name}</div>
                  <div className="note">{moneyK(sel.arr)} ARR{sel.daysToRenewal !== null ? ` · renews ${dateLabel(sel.renewalDate)} (${sel.daysToRenewal} days)` : ""}{sel.ae ? ` · AE ${sel.ae}` : ""}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontFamily: "var(--display)", fontSize: 30, fontWeight: 700, color: BAND[sel.band].color }}>{sel.pulse}</div>
                  <span className="pill" style={{ background: BAND[sel.band].bg, color: BAND[sel.band].color }}>{BAND[sel.band].label}</span>
                </div>
              </div>
              <div className="seg" role="tablist" aria-label="Customer" style={{ flexWrap: "wrap", marginBottom: 14 }}>
                {w.customers.map((c) => <button key={c.id} role="tab" aria-selected={c.id === sel.id} onClick={() => setOpen(c.id)}>{c.name}</button>)}
              </div>
              <div className="lbl" style={{ marginBottom: 6 }}>What the pulse is made of</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 18 }}>
                {sel.parts.map((p) => (
                  <div key={p.key} style={{ display: "grid", gridTemplateColumns: "150px 1fr 44px", gap: 10, alignItems: "center", fontSize: 13 }}>
                    <span><b>{p.name}</b> <span className="note">{WEIGHT[p.key]}%</span></span>
                    <div><div className="bar"><div style={{ width: `${p.score}%`, background: p.score >= 70 ? "#0f766e" : p.score >= 45 ? "#b45309" : "#b91c1c" }} /></div><div className="note" style={{ marginTop: 3 }}>{p.value} · {p.evidence}</div></div>
                    <span style={{ fontWeight: 700, textAlign: "right" }}>{p.score}</span>
                  </div>
                ))}
              </div>
              <div className="row" style={{ gap: 16 }}>
                <div style={{ flex: "1 1 260px" }}>
                  <div className="lbl" style={{ marginBottom: 6 }}>Promises we made</div>
                  {sel.promises.length === 0 && <div className="note">No promises recorded from the sale.</div>}
                  {sel.promises.map((p, i) => (
                    <div key={i} style={{ padding: "8px 0", borderBottom: "1px solid var(--line)", fontSize: 13 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><b>{p.text}</b>
                        <span className="pill" style={{ background: p.status === "proven" || p.status === "delivered" ? "#ccfbf1" : p.status === "at_risk" ? "#fee2e2" : "#f1f5f9", color: p.status === "proven" || p.status === "delivered" ? "#0f766e" : p.status === "at_risk" ? "#b91c1c" : "#64748b" }}>{p.status === "at_risk" ? "At risk" : p.status.charAt(0).toUpperCase() + p.status.slice(1)}</span></div>
                      <div className="note">{p.today ?? "Not measured yet"} · from the {p.source.toLowerCase()}</div>
                    </div>
                  ))}
                </div>
                <div style={{ flex: "1 1 240px" }}>
                  <div className="lbl" style={{ marginBottom: 6 }}>Ready to renew?</div>
                  {sel.gates.map((g) => (
                    <div key={g.key} style={{ display: "flex", gap: 10, padding: "7px 0", fontSize: 13 }}>
                      <span style={{ width: 10, height: 10, borderRadius: 5, background: DOT[g.state], marginTop: 4, flexShrink: 0 }} />
                      <div><b>{g.text}</b><div className="note">{g.evidence}</div></div>
                    </div>
                  ))}
                  <div className="lbl" style={{ margin: "12px 0 6px" }}>Renewal stage</div>
                  <div className="seg" style={{ flexWrap: "wrap" }}>
                    {STAGES.map(([k, l]) => <button key={k} aria-selected={sel.stage === k} disabled={stage.isPending} onClick={() => stage.mutate({ id: sel.id, stage: k })}>{l}</button>)}
                  </div>
                </div>
              </div>
              <div style={{ marginTop: 14 }}><Link to={`/customers/${sel.id}`} className="linkish">Open the full customer page</Link></div>
            </div>
          )}
        </div>

        <div className="col" style={{ flex: "1 1 300px" }}>
          <div className="card">
            <div className="lbl" style={{ marginBottom: 4 }}>Pulse vs. renewal</div>
            <div className="note" style={{ marginBottom: 8 }}>Low and to the left is where to spend this week.</div>
            <PulseMap customers={w.customers} onPick={(id) => setOpen(id)} />
          </div>
          <div className="card">
            <div className="lbl" style={{ marginBottom: 8 }}>Renewals in the next 120 days</div>
            {renewals.length === 0 && <div className="note">None.</div>}
            {renewals.map((c) => {
              const ready = c.gates.filter((g) => g.state === "yes").length;
              return (
                <button key={c.id} className="linkish" onClick={() => setOpen(c.id)} style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 4, width: "100%", textAlign: "left", padding: "9px 0", borderBottom: "1px solid var(--line)", color: "inherit" }}>
                  <span style={{ fontWeight: 600 }}>{c.name}</span><span style={{ fontWeight: 600 }}>{moneyK(c.arr)}</span>
                  <span className="note">{c.daysToRenewal} days · {STAGES.find(([k]) => k === c.stage)?.[1]}</span>
                  <span className="note" style={{ color: BAND[c.band].color }}>{ready} of {c.gates.length} ready</span>
                </button>
              );
            })}
          </div>
          <div className="card">
            <div className="lbl" style={{ marginBottom: 8 }}>Signals</div>
            {w.signals.length === 0 && <div className="note">Nothing new.</div>}
            {w.signals.map((s, i) => (
              <div key={i} style={{ padding: "8px 0", borderBottom: "1px solid var(--line)", fontSize: 13 }}>
                <div style={{ fontWeight: 600, color: s.kind === "risk" || s.kind === "person_move" ? "#b45309" : s.kind === "trigger" ? "#0f766e" : undefined }}>{s.headline}</div>
                <div className="note">{s.customer} · {dateLabel(s.at)}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

function Stat({ k, v, s, title }: { k: string; v: string; s: string; title?: string }) {
  return <div title={title}><div className="hero-sub">{k}</div><div style={{ fontFamily: "var(--display)", fontSize: 26, fontWeight: 700 }}>{v}</div><div className="hero-sub">{s}</div></div>;
}

/** Every customer placed by days to renewal (x) and pulse (y); bubble size is ARR. */
function PulseMap({ customers, onPick }: { customers: Cust[]; onPick: (id: string) => void }) {
  const W = 300, H = 220, pad = 28;
  const pts = customers.filter((c) => c.daysToRenewal !== null);
  const maxD = Math.max(180, ...pts.map((c) => c.daysToRenewal ?? 0));
  const maxA = Math.max(1, ...pts.map((c) => c.arr));
  const x = (d: number) => pad + 10 + (Math.min(d, maxD) / maxD) * (W - pad - 30);
  const y = (p: number) => H - pad - (p / 100) * (H - pad - 8);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Customers by pulse and days to renewal">
      <rect x={pad} y={y(45)} width={x(90) - pad} height={y(0) - y(45)} fill="#fee2e2" />
      <line x1={pad} y1={y(0)} x2={W - 8} y2={y(0)} stroke="#cbd5e1" />
      <line x1={pad} y1={8} x2={pad} y2={y(0)} stroke="#cbd5e1" />
      <text x={pad} y={H - 8} fontSize="10" fill="#94a3b8">today</text>
      <text x={W - 8} y={H - 8} fontSize="10" fill="#94a3b8" textAnchor="end">{maxD} days</text>
      <text x={4} y={y(100) + 4} fontSize="10" fill="#94a3b8">100</text>
      <text x={10} y={y(0)} fontSize="10" fill="#94a3b8">0</text>
      {pts.map((c) => (
        <g key={c.id} onClick={() => onPick(c.id)} style={{ cursor: "pointer" }}>
          <circle cx={x(c.daysToRenewal!)} cy={y(c.pulse)} r={4 + Math.sqrt(c.arr / maxA) * 9} fill={BAND[c.band].color} fillOpacity={0.8}><title>{`${c.name}: pulse ${c.pulse}, ${c.daysToRenewal} days, ${moneyK(c.arr)}`}</title></circle>
          <text x={x(c.daysToRenewal!) + (x(c.daysToRenewal!) > W - 80 ? -10 : 10)} textAnchor={x(c.daysToRenewal!) > W - 80 ? "end" : "start"} y={y(c.pulse) + 3} fontSize="10" fill="#0a1d33" stroke="#fff" strokeWidth={3} paintOrder="stroke">{c.name.split(" ")[0]}</text>
        </g>
      ))}
    </svg>
  );
}
