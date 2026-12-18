import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { METHODOLOGIES, QUESTIONS } from "@verity/core";
import { api, money, QUESTION_LABELS, STATUS_LABELS, type DealRoom as Room, type Evidence, type Me, type Truth } from "../api";
import { Avatar, Bar, Icon, Pill, ScoreRing, Skeleton, scoreColor, shortDate } from "../components/ui";

const LENSES = ["Deal Truth", "MEDDPICC", "SPICED", "BANT", "Command of the Message"] as const;

/** Default playbook: the question to ask when a Deal Truth answer is missing or at risk. Editable later in Playbook Studio. */
const ASK: Record<string, string> = {
  decider: "Who signs off on an investment like this, and when can we meet them together?",
  worth: "A year from now, how would you measure this in dollars?",
  why_now: "What happens to your team if this slips to next quarter?",
  process: "Walk me through what happens between your yes and a signed contract. Who's involved, and how long does legal usually take?",
  champion: "Who else inside wants this as much as you do?",
  competition: "What else are you considering, including doing nothing?",
  criteria: "What will you compare the options on?",
  why_change: "What happens if you do nothing about this?",
};
const PRIORITY = ["decider", "worth", "why_now", "process", "champion", "competition", "criteria", "why_change"];

/** Methodology element names that map onto each Deal Truth question, for the lens switch. */
function lensLabels(lens: string): Record<string, string> {
  if (lens === "Deal Truth") return {};
  const out: Record<string, string[]> = {};
  for (const [element, keys] of Object.entries(METHODOLOGIES[lens] ?? {})) for (const k of keys) (out[k] ??= []).push(element);
  return Object.fromEntries(QUESTIONS.map((q) => [q.key, out[q.key]?.join(" · ") ?? `Not in ${lens}`]));
}

/** Score per methodology element (0–100) from the question values. */
function elementScores(truth: Truth, method: string) {
  const val = new Map(truth.questions.map((q) => [q.key, q.value]));
  return Object.entries(METHODOLOGIES[method] ?? {}).map(([element, keys]) => ({
    element, score: Math.round(Math.max(0, Math.min(1, keys.reduce((s, k) => s + (val.get(k) ?? 0), 0) / keys.length)) * 100),
  }));
}

const sourceLine = (e: Evidence) =>
  [e.speaker, e.source_type === "rep_entry" ? "rep entry" : e.source_type, e.source_ref.includes("@") ? e.source_ref.split("@").pop() : null, shortDate(e.occurred_at)]
    .filter(Boolean).join(" · ");

export function DealRoom({ me }: { me: Me }) {
  const { id } = useParams();
  const qc = useQueryClient();
  const [lens, setLens] = useState<string>("Deal Truth");
  const room = useQuery({ queryKey: ["deal", id], queryFn: () => api<Room>(`/deals/${id}`) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["deal", id] }); qc.invalidateQueries({ queryKey: ["deals"] }); qc.invalidateQueries({ queryKey: ["forecast"] }); };

  if (room.isLoading) return <><Skeleton height={80} /><Skeleton height={160} /><Skeleton height={400} /></>;
  if (room.error || !room.data) return <div className="error">{(room.error as Error)?.message ?? "Deal not found"}</div>;
  const { deal, truth, evidence, calls } = room.data;
  const labels = lensLabels(lens);
  const count = (s: string) => truth.questions.filter((q) => q.status === s).length;
  const isOwner = deal.owner_id === me.id;
  const methods = Object.keys(truth.byMethodology).map((m) => {
    const els = elementScores(truth, m);
    const gap = els.reduce((a, b) => (b.score < a.score ? b : a), els[0]!);
    return { name: m, score: truth.byMethodology[m]!, gap: gap.score < 100 ? gap.element : null };
  }).sort((a, b) => b.score - a.score);
  const next = PRIORITY.map((k) => truth.questions.find((q) => q.key === k)!).find((q) => q.status === "at_risk" || q.status === "missing");

  // Truth check: rep entries compared with what buyers said on the same question.
  const checks = evidence.filter((e) => e.source_type === "rep_entry").map((rep) => {
    const buyer = evidence.filter((e) => e.question_key === rep.question_key && e.source_type !== "rep_entry");
    const contra = buyer.find((e) => e.status === "contradicted");
    const support = buyer.find((e) => e.status === "verified");
    return { rep, result: contra ? "contradicted" : support ? "verified" : "claimed", label: contra ? "Contradicted" : support ? "Matches" : "Not found", record: contra ?? support };
  });

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb"><Link to="/deals">Deals</Link> / {deal.name}</div>
          <h1>{deal.name}</h1>
          <div className="meta">
            <span className="chip"><b>{money(deal.amount)}</b></span>
            <span className="chip" style={{ textTransform: "capitalize" }}>{deal.stage.replace("_", " ")}</span>
            <span className="chip">Closes {shortDate(deal.close_date)}</span>
            <span className="chip"><Avatar name={deal.owner_name} size={20} />{deal.owner_name}</span>
          </div>
        </div>
      </div>

      <div className="row">
        <section className="card" style={{ flex: "1 1 340px", display: "flex", gap: 20, alignItems: "center" }}>
          <ScoreRing score={truth.score} />
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="lbl" style={{ color: "var(--accent)" }}>Truth score</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              <Pill kind="verified">{count("verified")} verified</Pill>
              {count("claimed") > 0 && <Pill kind="claimed">{count("claimed")} claimed</Pill>}
              {count("at_risk") > 0 && <Pill kind="at_risk">{count("at_risk")} at risk</Pill>}
              {count("missing") > 0 && <Pill kind="missing">{count("missing")} missing</Pill>}
            </div>
            <div className="note">Buyer evidence counts fully, rep claims at 25%, and contradictions subtract.</div>
          </div>
        </section>
        <div className="grid3" style={{ flex: "2 1 520px" }}>
          {([
            ["Value", room.data.fourVs.value?.score ?? null, room.data.fourVs.value?.reasons[0]],
            ["Vision", room.data.fourVs.vision?.score ?? null, room.data.fourVs.vision?.reasons.find((r) => r.startsWith("Vision confirmed")) ?? room.data.fourVs.vision?.reasons[0]],
            ["Velocity", room.data.fourVs.velocity?.score ?? null, room.data.fourVs.velocity?.reason],
          ] as const).map(([name, score, reason]) => (
            <div key={name} className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="lbl">{name}</div>
              {score === null ? <div className="big" style={{ color: "var(--muted)" }}>—</div> : <div className="big" style={{ color: scoreColor(score) }}>{score}</div>}
              {score !== null && <Bar value={score} />}
              <div className="note">
                {name !== "Velocity" && room.data.fourVs.planStatus === "none"
                  ? (room.data.fourVs.accountId ? <Link to={`/accounts/${room.data.fourVs.accountId}`}>Build the account plan to measure {name}</Link> : "Link this deal to an account to measure it")
                  : reason ?? "—"}
              </div>
            </div>
          ))}
        </div>
      </div>

      <section className="card">
        <div className="card-head"><h2>Scored against every method</h2><span className="note">Same evidence, scored by each methodology, best first</span></div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "16px 24px" }}>
          {methods.map((m) => (
            <div key={m.name} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}><b>{m.name}</b><b style={{ color: scoreColor(m.score) }}>{m.score}</b></div>
              <Bar value={m.score} />
              <div className="note">{m.gap ? `Biggest gap: ${m.gap}` : "No gaps"}</div>
            </div>
          ))}
        </div>
      </section>

      <div className="row">
        <div className="col" style={{ flex: "999 1 560px", minWidth: 0 }}>
          <section className="card">
            <div className="card-head">
              <h2>What we know, and how we know it</h2>
              <div className="seg" role="tablist" aria-label="Methodology lens">
                {LENSES.map((l) => <button key={l} role="tab" aria-selected={lens === l} onClick={() => setLens(l)}>{l}</button>)}
              </div>
            </div>
            {truth.questions.map((q) => {
              const items = evidence.filter((e) => e.question_key === q.key);
              return (
                <div key={q.key} style={{ display: "grid", gridTemplateColumns: "200px minmax(0,1fr) 112px", gap: 18, padding: "16px 0", borderTop: "1px solid var(--line-soft)" }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{lens === "Deal Truth" ? QUESTION_LABELS[q.key] : labels[q.key]}</div>
                    {lens !== "Deal Truth" && <div className="note">{QUESTION_LABELS[q.key]}</div>}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {items.length === 0 && <div className="note">No evidence yet.</div>}
                    {items.slice(0, 3).map((e) => (
                      <div key={e.id} className={`quote ${e.status === "contradicted" ? "bad" : e.source_type === "rep_entry" ? "rep" : ""}`}>
                        <div>{e.quote ? <>&ldquo;{e.quote}&rdquo;</> : e.summary}</div>
                        <div className="note" style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 2 }}>
                          {sourceLine(e)}{e.status !== "verified" && <Pill kind={e.status}>{STATUS_LABELS[e.status]}</Pill>}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div><Pill kind={q.status}>{STATUS_LABELS[q.status]}</Pill></div>
                </div>
              );
            })}
          </section>

          {checks.length > 0 && (
            <section className="card warm">
              <div className="card-head"><h2>Truth check: what the rep entered vs. what the buyer said</h2></div>
              {checks.map((c) => (
                <div key={c.rep.id} style={{ display: "grid", gridTemplateColumns: "150px minmax(0,1fr) minmax(0,1fr)", gap: 16, padding: "12px 0", borderTop: "1px solid #ecdcc2" }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}><b style={{ fontSize: 14 }}>{QUESTION_LABELS[c.rep.question_key]}</b><span><Pill kind={c.result}>{c.label}</Pill></span></div>
                  <div><div className="lbl">Rep entered</div><div style={{ fontSize: 14, marginTop: 4 }}>&ldquo;{c.rep.summary}&rdquo;</div></div>
                  <div><div className="lbl">The record shows</div><div style={{ fontSize: 14, marginTop: 4 }}>{c.record ? <>{c.record.quote ? <>&ldquo;{c.record.quote}&rdquo;</> : c.record.summary} <span className="note">({c.record.speaker ?? c.record.source_type})</span></> : "No buyer has said anything about this yet."}</div></div>
                </div>
              ))}
              <div className="note" style={{ marginTop: 8 }}>Verity doesn't judge intent. It flags entries it can't trace to the buyer, so the rep can confirm them or use the buyer's own words.</div>
            </section>
          )}
        </div>

        <aside className="col" style={{ flex: "1 1 320px", minWidth: 0 }}>
          {next && (
            <section className="card dark" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="lbl" style={{ color: "#9aa3ff" }}>Next best action</div>
              <div style={{ fontSize: 17, fontWeight: 600, lineHeight: 1.4 }}>{next.status === "at_risk" ? "Resolve" : "Close the gap on"}: {QUESTION_LABELS[next.key]}</div>
              <div style={{ fontSize: 14, lineHeight: 1.55, color: "#c9ccd6" }}>Ask on your next call: &ldquo;{ASK[next.key]}&rdquo;</div>
              <div style={{ fontSize: 12, color: "#9aa3ff" }}>From the default playbook · editable in Playbook Studio</div>
            </section>
          )}
          {isOwner && <RepEntry dealId={deal.id} onSaved={refresh} />}
          <TranscriptUpload dealId={deal.id} onDone={refresh} calls={calls} />
        </aside>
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
    <form onSubmit={submit} className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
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
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <h2>Call transcripts</h2>
      <div className="note">Upload a transcript file (.vtt) from Zoom, Teams or Meet. Verity adds the buyer's words as evidence.</div>
      <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source"><option value="zoom">Zoom</option><option value="teams">Teams</option><option value="meet">Google Meet</option></select>
      <label className="btn" style={{ justifyContent: "center", borderStyle: "dashed", padding: 16 }}>
        <Icon name="upload" />{file ? file.name : "Choose a .vtt file"}
        <input type="file" accept=".vtt,text/vtt" onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={{ position: "absolute", opacity: 0, width: 1, height: 1 }} />
      </label>
      {m.data && <div className="success">Read {m.data.lines} lines. {m.data.evidenceStored === null ? "AI extraction is off on this server." : `${m.data.evidenceStored} pieces of evidence added.`}</div>}
      {m.error && <div className="error">{(m.error as Error).message}</div>}
      <button className="btn primary" disabled={!file || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Reading…" : "Upload transcript"}</button>
      {calls.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
          {calls.map((c) => <div key={c.id} className="note" style={{ display: "flex", justifyContent: "space-between" }}><span>{c.title}</span><span>{shortDate(c.occurred_at)}</span></div>)}
        </div>
      )}
    </section>
  );
}
