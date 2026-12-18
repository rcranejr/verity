import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { METHODOLOGIES, QUESTIONS } from "@verity/core";
import { api, money, QUESTION_LABELS, STATUS_LABELS, type DealRoom as Room, type Evidence, type Me } from "../api";

const LENSES = ["Deal Truth", "MEDDPICC", "SPICED", "BANT", "4Vs"] as const;

/** Methodology element names that map onto each Deal Truth question, for the lens switch. */
function lensLabels(lens: string): Record<string, string> {
  if (lens === "Deal Truth") return {};
  const out: Record<string, string[]> = {};
  for (const [element, keys] of Object.entries(METHODOLOGIES[lens] ?? {})) for (const k of keys) (out[k] ??= []).push(element);
  return Object.fromEntries(QUESTIONS.map((q) => [q.key, out[q.key]?.join(" · ") ?? `Not in ${lens}`]));
}

const sourceLine = (e: Evidence) =>
  [e.speaker, e.source_type.replace("_", " "), e.source_ref.includes("@") ? `at ${e.source_ref.split("@").pop()}` : null, new Date(e.occurred_at).toLocaleDateString()]
    .filter(Boolean).join(" · ");

export function DealRoom({ me }: { me: Me }) {
  const { id } = useParams();
  const qc = useQueryClient();
  const [lens, setLens] = useState<string>("Deal Truth");
  const room = useQuery({ queryKey: ["deal", id], queryFn: () => api<Room>(`/deals/${id}`) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["deal", id] }); qc.invalidateQueries({ queryKey: ["deals"] }); };

  if (room.isLoading) return <div className="note">Loading…</div>;
  if (room.error || !room.data) return <div className="error">{(room.error as Error)?.message ?? "Deal not found"}</div>;
  const { deal, truth, evidence, calls } = room.data;
  const labels = lensLabels(lens);
  const verified = truth.questions.filter((q) => q.status === "verified").length;
  const isOwner = deal.owner_id === me.id;

  // Truth check: rep entries compared with what buyers said on the same question.
  const checks = evidence.filter((e) => e.source_type === "rep_entry").map((rep) => {
    const buyer = evidence.filter((e) => e.question_key === rep.question_key && e.source_type !== "rep_entry");
    const contra = buyer.find((e) => e.status === "contradicted");
    const support = buyer.find((e) => e.status === "verified");
    return { rep, result: contra ? "Contradicted" : support ? "Matches" : "Not found", record: contra ?? support };
  });

  return (
    <>
      <div>
        <div className="crumb"><Link to="/deals">Deals</Link> / {deal.name}</div>
        <h1>{deal.name}</h1>
        <div className="row" style={{ fontSize: 14, color: "var(--ink-2)", marginTop: 6 }}>
          <span><b>{money(deal.amount)}</b></span><span style={{ textTransform: "capitalize" }}>Stage: {deal.stage.replace("_", " ")}</span>
          <span>Close: {deal.close_date?.slice(0, 10) ?? "—"}</span><span>Owner: {deal.owner_name}</span>
        </div>
      </div>

      <div className="grid4">
        <div className="card" style={{ borderColor: "var(--accent)" }}><div className="lbl" style={{ color: "var(--accent)" }}>Truth score</div><div className="big">{truth.score}<span style={{ fontSize: 15, color: "var(--muted)" }}> / 100</span></div><div className="note">{verified} of 8 verified</div></div>
        {Object.entries(truth.byMethodology).filter(([m]) => ["MEDDPICC", "SPICED", "BANT"].includes(m)).map(([m, s]) => (
          <div key={m} className="card"><div className="lbl">{m}</div><div className="big">{s}<span style={{ fontSize: 15, color: "var(--muted)" }}> / 100</span></div><div className="bar" style={{ marginTop: 8 }}><div style={{ width: `${s}%`, background: s >= 75 ? "var(--green)" : s >= 50 ? "var(--accent)" : "#c27a00" }} /></div></div>
        ))}
      </div>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <h2>What we know, and how we know it</h2>
          <div role="tablist" aria-label="Methodology lens" style={{ display: "flex", gap: 4, background: "#f0f0ec", padding: 4, borderRadius: 10 }}>
            {LENSES.map((l) => (
              <button key={l} role="tab" aria-selected={lens === l} onClick={() => setLens(l)}
                style={{ border: 0, borderRadius: 7, padding: "6px 12px", fontSize: 13, fontWeight: 600, background: lens === l ? "#fff" : "transparent", color: lens === l ? "var(--ink)" : "var(--muted)" }}>{l}</button>
            ))}
          </div>
        </div>
        {truth.questions.map((q) => {
          const items = evidence.filter((e) => e.question_key === q.key);
          return (
            <div key={q.key} style={{ display: "grid", gridTemplateColumns: "220px minmax(0,1fr) 110px", gap: 16, padding: "14px 0", borderTop: "1px solid var(--line-soft)" }}>
              <div><div style={{ fontWeight: 600 }}>{lens === "Deal Truth" ? QUESTION_LABELS[q.key] : labels[q.key]}</div>
                <div className="note">{lens === "Deal Truth" ? "" : QUESTION_LABELS[q.key]}</div></div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {items.length === 0 && <div className="note">No evidence yet.</div>}
                {items.slice(0, 3).map((e) => (
                  <div key={e.id}>
                    <div style={{ fontSize: 14, lineHeight: 1.5 }}>{e.quote ? `"${e.quote}"` : e.summary} {e.status !== "verified" && <span className={`pill ${e.status}`} style={{ marginLeft: 6 }}>{STATUS_LABELS[e.status]}</span>}</div>
                    <div className="note">{sourceLine(e)}</div>
                  </div>
                ))}
              </div>
              <div><span className={`pill ${q.status}`}>{STATUS_LABELS[q.status]}</span></div>
            </div>
          );
        })}
      </section>

      {checks.length > 0 && (
        <section className="card" style={{ background: "#fbf7f0", borderColor: "#ead9be" }}>
          <h2 style={{ marginBottom: 6 }}>Truth check: what the rep entered vs. what the buyer said</h2>
          <table><thead><tr><th>Question</th><th>Result</th><th>Rep entered</th><th>The record shows</th></tr></thead>
            <tbody>{checks.map((c) => (
              <tr key={c.rep.id}><td><b>{QUESTION_LABELS[c.rep.question_key]}</b></td>
                <td><span className={`pill ${c.result === "Matches" ? "verified" : c.result === "Contradicted" ? "contradicted" : "claimed"}`}>{c.result}</span></td>
                <td>"{c.rep.summary}"</td><td>{c.record ? `${c.record.quote ? `"${c.record.quote}"` : c.record.summary} (${c.record.speaker ?? c.record.source_type})` : "No buyer has said anything about this yet."}</td></tr>
            ))}</tbody></table>
          <div className="note" style={{ marginTop: 8 }}>Verity doesn't judge intent. It flags entries it can't trace to the buyer, so the rep can confirm them or use the buyer's own words.</div>
        </section>
      )}

      <div className="row">
        {isOwner && <RepEntry dealId={deal.id} onSaved={refresh} />}
        <TranscriptUpload dealId={deal.id} onDone={refresh} calls={calls} />
      </div>
    </>
  );
}

function RepEntry({ dealId, onSaved }: { dealId: string; onSaved: () => void }) {
  const [questionKey, setQ] = useState("why_now");
  const [summary, setSummary] = useState("");
  const m = useMutation({
    mutationFn: () => api(`/deals/${dealId}/entries`, { method: "POST", body: JSON.stringify({ questionKey, summary }) }),
    onSuccess: () => { setSummary(""); onSaved(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(); };
  return (
    <form onSubmit={submit} className="card" style={{ flex: "1 1 340px", display: "flex", flexDirection: "column", gap: 10 }}>
      <h2>Add what you know</h2>
      <div className="note">Saved as "Claimed" and counted at a quarter weight until a buyer confirms it.</div>
      <select value={questionKey} onChange={(e) => setQ(e.target.value)} aria-label="Question">
        {QUESTIONS.map((q) => <option key={q.key} value={q.key}>{q.label}</option>)}
      </select>
      <textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={3} aria-label="What you know" placeholder="e.g. They need to be live before the April peak season" />
      {m.error && <div className="error">{(m.error as Error).message}</div>}
      <button className="btn primary" disabled={summary.trim().length < 3 || m.isPending}>{m.isPending ? "Saving…" : "Save entry"}</button>
    </form>
  );
}

function TranscriptUpload({ dealId, onDone, calls }: { dealId: string; onDone: () => void; calls: Room["calls"] }) {
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState("zoom");
  const m = useMutation({
    mutationFn: async () => api<{ lines: number; buyerSpeakers: string[]; evidenceStored: number | null }>(`/deals/${dealId}/calls`, {
      method: "POST",
      body: JSON.stringify({ source, title: file!.name.replace(/\.vtt$/i, ""), occurredAt: new Date(file!.lastModified).toISOString(), vtt: await file!.text() }),
    }),
    onSuccess: () => { setFile(null); onDone(); },
  });
  return (
    <section className="card" style={{ flex: "1 1 340px", display: "flex", flexDirection: "column", gap: 10 }}>
      <h2>Call transcripts</h2>
      <div className="note">Upload the transcript file (.vtt) from Zoom or Teams. Verity reads it and adds the buyer's words as evidence.</div>
      <div className="row" style={{ alignItems: "center" }}>
        <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source"><option value="zoom">Zoom</option><option value="teams">Teams</option><option value="meet">Google Meet</option></select>
        <input type="file" accept=".vtt,text/vtt" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="Transcript file" />
      </div>
      {m.data && <div className="note" style={{ color: "var(--green)" }}>Read {m.data.lines} lines. Buyer side: {m.data.buyerSpeakers.join(", ") || "none found"}. {m.data.evidenceStored === null ? "AI extraction is off on this server." : `${m.data.evidenceStored} pieces of evidence added.`}</div>}
      {m.error && <div className="error">{(m.error as Error).message}</div>}
      <button className="btn primary" disabled={!file || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Reading…" : "Upload transcript"}</button>
      {calls.length > 0 && <div className="note">{calls.length} call{calls.length > 1 ? "s" : ""} on this deal: {calls.map((c) => c.title).join(", ")}</div>}
    </section>
  );
}
