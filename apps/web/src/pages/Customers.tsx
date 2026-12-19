import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, dateLabel, moneyK, type CustomerData, type CustomerRow } from "../api";
import { Skeleton } from "../components/ui";

const healthNote = (source: string | null) => (source === "demo" ? "Demo values until Gainsight or another platform is connected" : source ? `From ${source}` : "No customer success platform connected");

export function Customers() {
  const q = useQuery({ queryKey: ["customers"], queryFn: () => api<CustomerRow[]>("/customers") });
  if (q.isLoading) return <Skeleton height={300} />;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  return (
    <>
      <div className="page-head"><div><div className="crumb">Customers</div><h1>Renewals and expansion, backed by evidence</h1></div></div>
      <section className="card" style={{ padding: "8px 20px 12px", overflowX: "auto" }}>
        {q.data.length === 0 ? <div className="empty">No customers you can see yet.</div> : (
          <table>
            <thead><tr><th>Customer</th><th>ARR</th><th>Renews</th><th>Health</th><th>At risk</th><th>Expansion open</th><th>CSM</th></tr></thead>
            <tbody>{q.data.map((c) => (
              <tr key={c.id}>
                <td><Link to={`/customers/${c.id}`} style={{ fontWeight: 600 }}>{c.name}</Link></td>
                <td>{moneyK(c.arr)}</td><td>{dateLabel(c.renewal_date, { month: "short", day: "numeric", year: "numeric" })}</td>
                <td title={healthNote(c.health_source)}>{c.health_score ?? "—"} {c.health_label && <span className="note">{c.health_label}</span>}</td>
                <td style={{ color: c.at_risk ? "var(--red)" : undefined, fontWeight: c.at_risk ? 600 : 400 }}>{c.at_risk ? moneyK(c.at_risk) : "—"}</td>
                <td>{c.expansion ? moneyK(c.expansion) : "—"}</td><td>{c.csm_name ?? "—"}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>
    </>
  );
}

const PROMISE: Record<string, [string, string]> = { proven: ["verified", "Proven"], delivered: ["verified", "Delivered"], at_risk: ["at_risk", "At risk"], open: ["missing", "In progress"] };

export function Customer() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["customer", id], queryFn: () => api<CustomerData>(`/customers/${id}`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["customer", id] });
  const owner = useMutation({ mutationFn: (o: "ae" | "csm") => api(`/customers/${id}/expansion-owner`, { method: "PUT", body: JSON.stringify({ owner: o }) }), onSuccess: refresh });
  const act = useMutation({ mutationFn: ({ sid, action }: { sid: string; action: string }) => api(`/customers/${id}/expansion/${sid}`, { method: "POST", body: JSON.stringify({ action }) }), onSuccess: refresh });
  if (q.isLoading) return <><Skeleton height={120} /><Skeleton height={400} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const c = q.data;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb"><Link to="/customers">Customers</Link> / {c.name}</div>
          <h1>{c.name}</h1>
          <div className="note">{moneyK(c.arr)} ARR{c.seats ? ` · ${c.seats} seats` : ""}{c.renewalDate ? ` · renews ${dateLabel(c.renewalDate, { month: "long", day: "numeric", year: "numeric" })}${c.daysToRenewal !== null ? ` (${c.daysToRenewal} days)` : ""}` : ""}
            {" · "}AE {c.team.ae ?? "—"} · CSM {c.team.csm ?? "—"}{c.team.se ? ` · SE ${c.team.se}` : ""}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end" }}>
          <div className="lbl">Expansion owner</div>
          <div className="seg" role="tablist" aria-label="Expansion owner">
            <button role="tab" aria-selected={c.expansionOwner === "ae"} disabled={!c.canEditOwner || owner.isPending} onClick={() => owner.mutate("ae")}>CSM sources, AE closes</button>
            <button role="tab" aria-selected={c.expansionOwner === "csm"} disabled={!c.canEditOwner || owner.isPending} onClick={() => owner.mutate("csm")}>CSM owns expansion</button>
          </div>
        </div>
      </div>

      <div className="row" style={{ alignItems: "stretch" }}>
        <section className="card" style={{ flex: "999 1 520px", minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="card-head" style={{ marginBottom: 0 }}><h2>Renewal forecast</h2><span className="note">Same three views as new business</span></div>
          <div className="grid3">
            <div className="tile"><div className="lbl">CSM call</div><div className="big">{c.renewal.csmCall === null ? "—" : moneyK(c.renewal.csmCall)}</div></div>
            <div className="tile"><div className="lbl">Health score</div><div className="big">{c.renewal.health ? `${c.renewal.health.score} ` : "—"}<span style={{ fontSize: 15, color: "var(--green)" }}>{c.renewal.health?.label}</span></div><div className="note">{healthNote(c.renewal.health?.source ?? null)}</div></div>
            <div className="tile" style={c.renewal.atRisk ? { borderColor: "#f1c4b8", background: "#fdf5f2" } : undefined}><div className="lbl" style={{ color: c.renewal.atRisk ? "var(--red)" : undefined }}>Evidence</div><div className="big">{moneyK(c.renewal.evidence)}</div><div className="note">{c.renewal.atRisk ? `${moneyK(c.renewal.atRisk)} tied to a promise at risk` : "Every promise on track"}</div></div>
          </div>
          {(c.renewal.disagreement || c.renewal.nextMove) && <div className="tile" style={{ fontSize: 14, lineHeight: 1.55 }}>{c.renewal.disagreement && <><b>Why the views disagree:</b> {c.renewal.disagreement} </>}{c.renewal.nextMove && <><b>Next move:</b> {c.renewal.nextMove}</>}</div>}
        </section>
        <section className="card" style={{ flex: "1 1 300px", minWidth: 0 }}>
          <h2 style={{ marginBottom: 12 }}>4Vs after the sale</h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
            {([["Value", c.fourVs.value], ["Vision", c.fourVs.vision], ["Velocity", c.fourVs.velocity], ["Volume", c.fourVs.volume]] as const).map(([k, v]) => (
              <div key={k} className="tile" style={{ padding: "10px 12px" }}><div className="lbl">{k}</div><div style={{ fontSize: 15, fontWeight: 600, marginTop: 4 }}>{v}</div></div>
            ))}
          </div>
        </section>
      </div>

      <section className="card" style={{ padding: "16px 20px", overflowX: "auto" }}>
        <div className="card-head"><h2>Promise ledger</h2><span className="note">Carried over from the sale: the business case, success criteria and commitments</span></div>
        <table>
          <thead><tr><th>Promised</th><th>Source</th><th>Today</th><th>Status</th></tr></thead>
          <tbody>{c.promises.map((p) => (
            <tr key={p.id}><td style={{ fontWeight: 500 }}>{p.promise}</td><td className="note">{p.source}</td><td>{p.today ?? "—"}</td><td><span className={`pill ${PROMISE[p.status]![0]}`}>{PROMISE[p.status]![1]}</span></td></tr>
          ))}</tbody>
        </table>
      </section>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="card-head" style={{ marginBottom: 0 }}><h2>Expansion signals</h2><span className="note">From calls, usage and tickets, each with the customer's words</span></div>
        {c.signals.length === 0 ? <div className="empty">No expansion signals yet.</div> : c.signals.map((s) => (
          <div key={s.id} className="tile" style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ flex: "1 1 380px", minWidth: 0 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><b>{s.title}</b><span className="pill commit">{s.source}</span></div>
              {s.quote && <div className="note" style={{ marginTop: 4 }}>{s.quote}</div>}
            </div>
            <b style={{ color: "var(--green)" }}>+{moneyK(s.value)}</b>
            {s.status === "open" ? (
              <button className="btn primary" disabled={act.isPending} onClick={() => act.mutate({ sid: s.id, action: c.expansionOwner === "ae" ? "hand" : "draft" })}>
                {c.expansionOwner === "ae" ? `Hand to ${c.team.ae?.split(" ")[0] ?? "the AE"}` : "Draft expansion deal"}
              </button>
            ) : <span style={{ fontSize: 13, fontWeight: 600, color: "var(--green)", maxWidth: 240 }}>{s.status === "handed" ? `Sent to ${c.team.ae ?? "the AE"} with the quotes.` : "Saved as a draft expansion deal. Creating it in your CRM comes with deal creation."}</span>}
          </div>
        ))}
        {act.error && <div className="error">{(act.error as Error).message}</div>}
      </section>
    </>
  );
}
