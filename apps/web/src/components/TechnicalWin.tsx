import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, dateLabel, type DealConnected } from "../api";
import { Pill } from "./ui";

const KINDS: [string, string][] = [["demo", "Demo"], ["security", "Security review"], ["integration", "Integration"], ["poc", "Proof of value"], ["rfp", "RFP"], ["other", "Other"]];

/** The technical win, next to the proof score: the SE checklist, who's on it, and asking for SE help. */
export function TechnicalWin({ dealId, t, isOwner }: { dealId: string; t: DealConnected["technical"]; isOwner: boolean }) {
  const qc = useQueryClient();
  const refresh = () => { qc.invalidateQueries({ queryKey: ["deal", dealId] }); qc.invalidateQueries({ queryKey: ["se"] }); };
  const start = useMutation({ mutationFn: () => api(`/deals/${dealId}/tech-win`, { method: "POST" }), onSuccess: refresh });
  const ask = useMutation({ mutationFn: (b: object) => api("/se/requests", { method: "POST", body: JSON.stringify(b) }), onSuccess: () => { refresh(); setForm({ kind: "demo", ask: "", due: "" }); setOpen(false); } });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ kind: "demo", ask: "", due: "" });
  const verified = t.items.filter((i) => i.status === "verified").length;
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="card-head" style={{ marginBottom: 0 }}>
        <div><h2>Technical win {t.items.length > 0 && <span style={{ fontFamily: "var(--display)", marginLeft: 8 }}>{verified} / {t.items.length}</span>}</h2>
          <div className="note">{t.team.length ? `SE: ${t.team.join(", ")}` : "No SE on this deal yet"} · only the buyer's words or actions verify an item</div></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {isOwner && <button className="btn" onClick={() => setOpen(!open)}>Ask an SE</button>}
          <Link to="/se" className="btn">SE Workbench</Link>
        </div>
      </div>
      {t.items.length === 0 ? (
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span className="note">No technical checklist yet: decision maker, integration, success criteria, security and proof of value.</span>
          {(isOwner || t.team.length > 0) && <button className="btn" disabled={start.isPending} onClick={() => start.mutate()}>Start the technical win</button>}
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8 }}>
          {t.items.map((i) => (
            <div key={i.id} className="tile" style={{ display: "flex", flexDirection: "column", gap: 6, padding: "10px 12px" }}>
              <div><Pill kind={i.status}>{i.status === "verified" ? "Confirmed" : i.status === "claimed" ? "To confirm" : "Missing"}</Pill></div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{i.label}</div>
              {i.detail && <div className="note">{i.detail}</div>}
            </div>
          ))}
        </div>
      )}
      {t.requests.length > 0 && (
        <div className="note">Open SE requests: {t.requests.map((r) => `${r.ask} (${r.assigned_name ? `with ${r.assigned_name}` : "unassigned"}${r.due_date ? `, due ${dateLabel(r.due_date)}` : ""})`).join(" · ")}</div>
      )}
      {open && (
        <div className="tile" style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
          <label className="field">What kind<select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="field" style={{ flex: "2 1 260px" }}>What do you need<input value={form.ask} onChange={(e) => setForm({ ...form, ask: e.target.value })} placeholder="e.g. 30-minute demo for their IT lead" /></label>
          <label className="field">By<input type="date" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} /></label>
          <button className="btn primary" disabled={form.ask.trim().length < 3 || ask.isPending} onClick={() => ask.mutate({ dealId, kind: form.kind, ask: form.ask.trim(), dueDate: form.due || null })}>Send to the SE queue</button>
          {ask.error && <div className="error" style={{ flex: "1 1 100%" }}>{(ask.error as Error).message}</div>}
        </div>
      )}
    </section>
  );
}
