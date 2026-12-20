import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, dateLabel, moneyK, type CustomerData, type CustomerRow } from "../api";
import { Skeleton } from "../components/ui";

const healthNote = (source: string | null) => (source === "demo" ? "Demo values until Gainsight or another platform is connected" : source ? `From ${source}` : "No customer success platform connected");

const BAND: Record<CustomerRow["band"], { label: string; color: string; bg: string }> = {
  thriving: { label: "Thriving", color: "#0f766e", bg: "#ccfbf1" }, steady: { label: "Steady", color: "#0f2a4a", bg: "#eef3f9" },
  watch: { label: "Watch", color: "#b45309", bg: "#fef3c7" }, risk: { label: "At risk", color: "#b91c1c", bg: "#fee2e2" },
};

/** Every customer: when they renew, how their pulse beats, and what they last said to us. */
export function Customers() {
  const q = useQuery({ queryKey: ["customers"], queryFn: () => api<CustomerRow[]>("/customers") });
  if (q.isLoading) return <Skeleton height={300} />;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const list = q.data;
  const total = list.reduce((a, c) => a + c.arr, 0);
  const soon = list.filter((c) => c.daysToRenewal !== null && c.daysToRenewal <= 90 && c.stage !== "signed");
  const risky = soon.filter((c) => c.band === "risk" || c.band === "watch");
  return (
    <>
      <div className="page-head"><div>
        <div className="crumb">Customers</div>
        <h1>{list.length ? `${moneyK(total)} across ${list.length} customers` : "Customers"}</h1>
        <div className="note">{soon.length ? `${soon.length} renew in the next 90 days${risky.length ? `, ${risky.length} of them on watch or at risk` : ""}. ` : ""}Each pulse is built from six things you can check, not a vendor score.</div>
      </div></div>
      {list.length === 0 ? <section className="card"><div className="empty">No customers you can see yet.</div></section> : (
        <>
          <RenewalRunway list={list} />
          <section className="card" style={{ padding: "6px 20px" }}>
            {list.map((c) => <CustomerLine key={c.id} c={c} />)}
          </section>
        </>
      )}
    </>
  );
}

/** The next twelve months with every customer placed on its renewal date: size is ARR, color is pulse. */
function RenewalRunway({ list }: { list: CustomerRow[] }) {
  const W = 1000, H = 150, left = 20, right = 20, axis = 112, days = 365;
  const pts = list.filter((c) => c.daysToRenewal !== null && c.daysToRenewal >= 0 && c.daysToRenewal <= days);
  const later = list.filter((c) => c.daysToRenewal !== null && c.daysToRenewal > days);
  const max = Math.max(1, ...list.map((c) => c.arr));
  const x = (d: number) => left + (d / days) * (W - left - right);
  const months = Array.from({ length: 12 }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + i + 1); return d; });
  // Stagger labels so neighbours don't collide.
  const sorted = [...pts].sort((a, b) => a.daysToRenewal! - b.daysToRenewal!);
  const row = new Map<string, number>();
  sorted.forEach((c, i) => { const prev = sorted[i - 1]; row.set(c.id, prev && x(c.daysToRenewal!) - x(prev.daysToRenewal!) < 110 ? (row.get(prev.id)! + 1) % 3 : 0); });
  return (
    <section className="hero" style={{ flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch", gap: 4 }}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <div className="hero-sub">Renewals over the next 12 months · size is ARR, color is pulse</div>
        <div style={{ display: "flex", gap: 12 }}>{(Object.keys(BAND) as CustomerRow["band"][]).map((b) => <span key={b} className="hero-sub"><span style={{ display: "inline-block", width: 9, height: 9, borderRadius: 5, background: BAND[b].color === "#0f2a4a" ? "#2dd4bf" : BAND[b].color, marginRight: 5 }} />{BAND[b].label}</span>)}</div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Customers placed on their renewal dates">
        <rect x={left} y={10} width={x(90) - left} height={axis - 10} fill="#ffffff" opacity={0.05} rx={6} />
        <text x={left + 6} y={24} fontSize={11} fill="#cbd5e1">Next 90 days</text>
        <line x1={left} y1={axis} x2={W - right} y2={axis} stroke="#2e5a8e" strokeWidth={2} />
        <line x1={left} y1={10} x2={left} y2={axis + 6} stroke="#2dd4bf" strokeWidth={2} />
        <text x={left} y={H - 8} fontSize={11} fill="#2dd4bf">Today</text>
        {months.map((m) => { const d = Math.round((m.getTime() - Date.now()) / 86_400_000); return d > 20 && d < days ? <g key={m.toISOString()}><line x1={x(d)} y1={axis} x2={x(d)} y2={axis + 5} stroke="#2e5a8e" /><text x={x(d)} y={H - 8} fontSize={11} fill="#94a3b8" textAnchor="middle">{m.toLocaleDateString("en-US", { month: "short" })}</text></g> : null; })}
        {pts.map((c) => {
          const r = 7 + Math.sqrt(c.arr / max) * 15;
          const color = c.band === "steady" ? "#2dd4bf" : BAND[c.band].color;
          const lift = row.get(c.id)! * 26;
          return (
            <g key={c.id}>
              <line x1={x(c.daysToRenewal!)} y1={axis - r} x2={x(c.daysToRenewal!)} y2={axis - r - 8 - lift} stroke="#2e5a8e" />
              <a href={`/customers/${c.id}`}>
                <circle cx={x(c.daysToRenewal!)} cy={axis} r={r} fill={color} stroke="#0a1d33" strokeWidth={2}><title>{`${c.name}: ${moneyK(c.arr)}, pulse ${c.pulse}, renews in ${c.daysToRenewal} days`}</title></circle>
              </a>
              <text x={x(c.daysToRenewal!)} y={axis - r - 12 - lift} fontSize={12} fill="#fff" textAnchor="middle" fontWeight={600}>{c.name.split(" ")[0]} <tspan fill="#cbd5e1" fontWeight={400}>{moneyK(c.arr)}</tspan></text>
            </g>
          );
        })}
      </svg>
      {later.length > 0 && <div className="hero-sub">Later: {later.map((c) => `${c.name} (${moneyK(c.arr)})`).join(", ")}</div>}
    </section>
  );
}

/** One customer: name and renewal, a heartbeat drawn from the six pulse parts, their latest words, and the promises kept. */
function CustomerLine({ c }: { c: CustomerRow }) {
  const b = BAND[c.band];
  return (
    <Link to={`/customers/${c.id}`} style={{ display: "grid", gridTemplateColumns: "minmax(170px, 1.1fr) minmax(220px, 1.3fr) minmax(220px, 1.6fr) 120px", gap: 18, alignItems: "center", padding: "16px 0", borderBottom: "1px solid var(--line)", color: "inherit", textDecoration: "none" }}>
      <div>
        <div style={{ fontWeight: 700, fontSize: 15 }}>{c.name}</div>
        <div className="note">{moneyK(c.arr)}{c.daysToRenewal !== null ? ` · renews ${dateLabel(c.renewalDate, { month: "short", day: "numeric" })}` : ""}{c.csm ? ` · ${c.csm}` : ""}</div>
        <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
          {c.atRisk > 0 && <span className="pill" style={{ background: "#fee2e2", color: "#b91c1c" }}>{moneyK(c.atRisk)} at risk</span>}
          {c.expansion > 0 && <span className="pill" style={{ background: "#ccfbf1", color: "#0f766e" }}>+{moneyK(c.expansion)} to grow</span>}
        </div>
      </div>
      <Heartbeat c={c} />
      <div style={{ fontSize: 14, lineHeight: 1.45 }}>
        {c.quote ? <>
          <div style={{ borderLeft: `3px solid ${c.quote.sentiment === "negative" ? "#b91c1c" : c.quote.sentiment === "positive" ? "#0f766e" : "#cbd5e1"}`, paddingLeft: 10 }}>“{c.quote.text}”</div>
          {c.quote.source && <div className="note" style={{ paddingLeft: 13, fontSize: 12 }}>{c.quote.source}</div>}
        </> : <span className="note">Nothing in their own words yet.</span>}
      </div>
      <div>
        <div style={{ display: "flex", gap: 3, marginBottom: 4 }} aria-label={`${c.promises.kept} of ${c.promises.total} promises kept`}>
          {c.promises.statuses.map((st, i) => (
            <span key={i} style={{ width: 18, height: 18, borderRadius: 5, display: "grid", placeItems: "center", fontSize: 11, fontWeight: 700,
              background: st === "proven" || st === "delivered" ? "#0f766e" : st === "at_risk" ? "#fee2e2" : "#f1f5f9", color: st === "proven" || st === "delivered" ? "#fff" : st === "at_risk" ? "#b91c1c" : "#94a3b8" }}>
              {st === "proven" || st === "delivered" ? "✓" : st === "at_risk" ? "!" : "·"}
            </span>
          ))}
        </div>
        <div className="note" style={{ fontSize: 12 }}>{c.promises.total ? `${c.promises.kept} of ${c.promises.total} promises kept` : "No promises recorded"}</div>
        <span className="pill" style={{ background: b.bg, color: b.color, marginTop: 6 }}>{b.label}</span>
      </div>
    </Link>
  );
}

const SHORT: Record<string, string> = { value: "Value", sponsor: "Sponsor", usage: "Usage", sentiment: "Tone", support: "Tickets", outside: "Outside" };

/** The pulse as a heartbeat: six beats, one per part, each as tall as its score. A flat beat is the weak part. */
function Heartbeat({ c }: { c: CustomerRow }) {
  const W = 240, H = 64, base = 46, seg = W / c.parts.length;
  const color = BAND[c.band].color;
  let d = `M 0 ${base}`;
  c.parts.forEach((p, i) => {
    const x0 = i * seg, amp = 4 + (p.score / 100) * 36;
    d += ` L ${x0 + seg * 0.3} ${base} L ${x0 + seg * 0.4} ${base + 5} L ${x0 + seg * 0.5} ${base - amp} L ${x0 + seg * 0.6} ${base + 7} L ${x0 + seg * 0.7} ${base} L ${x0 + seg} ${base}`;
  });
  const weakest = c.parts.reduce((a, p) => (p.score < a.score ? p : a), c.parts[0]!);
  return (
    <div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <span style={{ fontFamily: "var(--display)", fontSize: 22, fontWeight: 700, color }}>{c.pulse}</span>
        <span className="note" style={{ fontSize: 12 }}>{weakest.score < 50 ? `weakest: ${weakest.name.toLowerCase()}` : "every part beating"}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H + 12}`} width="100%" style={{ maxWidth: 260 }} role="img" aria-label={`Pulse ${c.pulse}: ${c.parts.map((p) => `${p.name} ${p.score}`).join(", ")}`}>
        <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {c.parts.map((p, i) => (
          <g key={p.key}>
            <title>{`${p.name}: ${p.score} · ${p.value}`}</title>
            <rect x={i * seg} y={0} width={seg} height={H + 12} fill="transparent" />
            <text x={i * seg + seg * 0.5} y={H + 10} fontSize={9} fill={p.score < 50 ? "#b91c1c" : "#94a3b8"} textAnchor="middle" fontWeight={p.score < 50 ? 700 : 400}>{SHORT[p.key] ?? p.name.split(" ")[0]}</text>
          </g>
        ))}
      </svg>
    </div>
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
            <div className="tile" style={c.renewal.atRisk ? { borderColor: "#fecaca", background: "#fef2f2" } : undefined}><div className="lbl" style={{ color: c.renewal.atRisk ? "var(--red)" : undefined }}>Evidence</div><div className="big">{moneyK(c.renewal.evidence)}</div><div className="note">{c.renewal.atRisk ? `${moneyK(c.renewal.atRisk)} tied to a promise at risk` : "Every promise on track"}</div></div>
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
