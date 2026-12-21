import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, moneyK } from "../api";
import { Skeleton } from "../components/ui";

type Band = "thriving" | "steady" | "watch" | "risk";
type Data = {
  me: { name: string; role: string }; period: "q" | "next"; window: string; headline: string;
  book: { arr: number; customers: number; bands: { band: Band; arr: number; n: number }[]; nrrCall: number | null; nrrEvidence: number | null; promisesAtRisk: { arr: number; n: number } };
  renewals: { arr: number; n: number; signed: number; agreed: number; open: number; atRisk: number;
    list: { id: string; name: string; arr: number; days: number | null; stage: string; band: Band; pulse: number; csm: string | null; ready: number; gates: number }[] };
  team: { id: string; name: string; arr: number; customers: number; atRisk: number; renewing90: number; moves: number; needs: string }[];
  unassigned: { id: string; name: string; arr: number }[];
  escalations: { id: string; name: string; arr: number; pulse: number; band: Band; days: number | null; csm: string | null; reason: string; why: string }[];
  expansion: Record<"open" | "handed" | "drafted", { value: number; n: number }>;
};

const BAND: Record<Band, { label: string; color: string; bg: string }> = {
  thriving: { label: "Thriving", color: "#0f766e", bg: "#ccfbf1" }, steady: { label: "Steady", color: "#0f2a4a", bg: "#eef3f9" },
  watch: { label: "Watch", color: "#b45309", bg: "#fef3c7" }, risk: { label: "At risk", color: "#b91c1c", bg: "#fee2e2" },
};
const STAGE: Record<string, string> = { not_started: "Not started", discussed: "Discussed", terms_agreed: "Terms agreed", sent: "Sent", signed: "Signed" };
const greet = () => { const h = new Date().getHours(); return h < 12 ? "Morning" : h < 17 ? "Afternoon" : "Evening"; };

/** Today for the Chief Customer Officer: retention, renewals this quarter, escalations, and each CSM's book. */
export function CustomerToday() {
  const [period, setPeriod] = useState<"q" | "next">("q");
  const q = useQuery({ queryKey: ["home-customers", period], queryFn: () => api<Data>(`/home/customers?period=${period}`) });
  if (q.isLoading) return <><Skeleton height={160} /><Skeleton height={420} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const d = q.data;
  const r = d.renewals;
  const seg = (v: number, color: string, label: string) => v > 0 ? <div key={label} title={`${label}: ${moneyK(v)}`} style={{ width: `${(v / Math.max(1, r.arr)) * 100}%`, background: color }} /> : null;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">{greet()}, {d.me.name.split(" ")[0]} · every customer</div>
          <div className="big">{d.headline}</div>
        </div>
        <div className="seg" role="tablist" aria-label="Renewal window">
          <button role="tab" aria-selected={period === "q"} onClick={() => setPeriod("q")}>Next 90 days</button>
          <button role="tab" aria-selected={period === "next"} onClick={() => setPeriod("next")}>91–180 days</button>
        </div>
      </div>

      <div className="hero" style={{ alignItems: "stretch" }}>
        <div style={{ flex: "2 1 340px", display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="hero-sub">Renewals {d.window} · {moneyK(r.arr)} across {r.n} customer{r.n === 1 ? "" : "s"}</div>
          <div style={{ display: "flex", height: 14, borderRadius: 7, overflow: "hidden", background: "#1e4976" }}>
            {seg(r.signed, "#c6de80", "Signed")}{seg(r.agreed, "#7fa1c9", "Signed or terms agreed")}{seg(r.open, "#64748b", "In progress")}{seg(r.atRisk, "#ef4444", "At risk")}
          </div>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
            {([["Signed", r.signed, "#c6de80"], ["Terms agreed or sent", r.agreed, "#7fa1c9"], ["In progress", r.open, "#64748b"], ["At risk", r.atRisk, "#ef4444"]] as const).map(([l, v, c]) => (
              <span key={l} className="hero-sub"><span style={{ display: "inline-block", width: 9, height: 9, borderRadius: 3, background: c, marginRight: 6 }} />{l} <b style={{ color: "#fff" }}>{moneyK(v)}</b></span>
            ))}
          </div>
        </div>
        <div className="streak" style={{ flex: "1 1 200px" }}>
          <div className="hero-sub">Net retention</div>
          <div style={{ fontFamily: "var(--display)", fontSize: 30, fontWeight: 700 }}>{d.book.nrrEvidence ?? "—"}{d.book.nrrEvidence !== null ? "%" : ""}</div>
          <div className="hero-sub">what the evidence backs · the CSMs call {d.book.nrrCall ?? "—"}%</div>
          <div className="hero-sub">{moneyK(d.book.arr)} ARR across {d.book.customers} customers</div>
        </div>
      </div>

      <div className="row">
        <div className="col" style={{ flex: "2 1 520px" }}>
          <div className="card">
            <div className="lbl">Escalations</div>
            <div className="note" style={{ marginBottom: 10 }}>The biggest customers in trouble, with why and who owns them.</div>
            {d.escalations.length === 0 && <div className="empty">No customers in trouble.</div>}
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {d.escalations.map((e) => (
                <div key={e.id} className="tile" style={{ borderLeft: `4px solid ${BAND[e.band].color}`, display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <span><b>{e.name}</b> <span className="pill" style={{ background: BAND[e.band].bg, color: BAND[e.band].color, marginLeft: 6 }}>Pulse {e.pulse}</span></span>
                    <span className="note" style={{ fontWeight: 600 }}>{moneyK(e.arr)} ARR{e.days !== null ? ` · renews in ${e.days} days` : ""}</span>
                  </div>
                  <div style={{ fontWeight: 600 }}>{e.reason}</div>
                  {e.why && <div className="note">{e.why}</div>}
                  <div className="note">CSM: {e.csm ?? "nobody assigned"} · <Link to={`/csm?focus=${e.id}`} className="linkish">Open in the CSM Workbench</Link></div>
                </div>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="lbl" style={{ marginBottom: 8 }}>Renewals {d.window}</div>
            {r.list.length === 0 && <div className="note">None.</div>}
            {r.list.length > 0 && (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
                <thead><tr style={{ textAlign: "left" }}><th>Customer</th><th>ARR</th><th>Renews</th><th>Stage</th><th>Ready</th><th>Pulse</th></tr></thead>
                <tbody>
                  {r.list.map((c) => (
                    <tr key={c.id} style={{ borderTop: "1px solid var(--line)" }}>
                      <td style={{ padding: "9px 0" }}><Link to={`/customers/${c.id}`} style={{ fontWeight: 600, color: "inherit" }}>{c.name}</Link><div className="note">{c.csm ?? "No CSM"}</div></td>
                      <td>{moneyK(c.arr)}</td>
                      <td>{c.days !== null ? `${c.days} days` : "—"}</td>
                      <td>{STAGE[c.stage] ?? c.stage}</td>
                      <td>{c.ready} of {c.gates}</td>
                      <td><span className="pill" style={{ background: BAND[c.band].bg, color: BAND[c.band].color }}>{c.pulse}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card">
            <div className="lbl" style={{ marginBottom: 8 }}>Customer success team</div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
              <thead><tr style={{ textAlign: "left" }}><th>CSM</th><th>Book</th><th>At risk or watch</th><th>Renewing in 90 days</th><th>Open moves</th><th>Needs</th></tr></thead>
              <tbody>
                {d.team.map((t) => (
                  <tr key={t.id} style={{ borderTop: "1px solid var(--line)" }}>
                    <td style={{ padding: "9px 0" }}><Link to={`/csm?csm=${t.id}`} style={{ fontWeight: 600, color: "inherit" }}>{t.name}</Link><div className="note">{t.customers} customers</div></td>
                    <td>{moneyK(t.arr)}</td>
                    <td style={{ color: t.atRisk ? "#b91c1c" : undefined, fontWeight: 600 }}>{t.atRisk}</td>
                    <td>{t.renewing90}</td>
                    <td>{t.moves}</td>
                    <td className="note">{t.needs}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {d.unassigned.length > 0 && <div className="note" style={{ marginTop: 10 }}>No CSM yet: {d.unassigned.map((u) => `${u.name} (${moneyK(u.arr)})`).join(", ")}.</div>}
          </div>
        </div>

        <div className="col" style={{ flex: "1 1 280px" }}>
          <div className="card">
            <div className="lbl" style={{ marginBottom: 8 }}>Book by pulse</div>
            {d.book.bands.map((b) => (
              <div key={b.band} style={{ display: "grid", gridTemplateColumns: "80px 1fr 90px", gap: 8, alignItems: "center", fontSize: 13, padding: "5px 0" }}>
                <span style={{ color: BAND[b.band].color, fontWeight: 600 }}>{BAND[b.band].label}</span>
                <div className="bar"><div style={{ width: `${(b.arr / Math.max(1, d.book.arr)) * 100}%`, background: BAND[b.band].color }} /></div>
                <span className="note" style={{ textAlign: "right" }}>{moneyK(b.arr)} ({b.n})</span>
              </div>
            ))}
          </div>
          <div className="card">
            <div className="lbl" style={{ marginBottom: 8 }}>Value we promised</div>
            <div style={{ fontFamily: "var(--display)", fontSize: 24, fontWeight: 700 }}>{d.book.promisesAtRisk.n}</div>
            <div className="note">promise{d.book.promisesAtRisk.n === 1 ? "" : "s"} from the sale at risk, {moneyK(d.book.promisesAtRisk.arr)} ARR riding on them.</div>
          </div>
          <div className="card">
            <div className="lbl" style={{ marginBottom: 8 }}>Expansion</div>
            <Line k="Spotted, not acted on" v={`${moneyK(d.expansion.open.value)} (${d.expansion.open.n})`} />
            <Line k="Handed to reps" v={`${moneyK(d.expansion.handed.value)} (${d.expansion.handed.n})`} />
            <Line k="Drafted as deals" v={`${moneyK(d.expansion.drafted.value)} (${d.expansion.drafted.n})`} />
          </div>
          <div className="card">
            <div className="lbl" style={{ marginBottom: 6 }}>Go deeper</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <Link to="/csm" className="linkish">CSM Workbench</Link>
              <Link to="/customers" className="linkish">All customers</Link>
              <Link to="/deals" className="linkish">Deals</Link>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

function Line({ k, v }: { k: string; v: string }) {
  return <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid var(--line)", fontSize: 14 }}><span>{k}</span><b>{v}</b></div>;
}
