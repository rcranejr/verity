import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type PlayData } from "../api";

type Status = "sent" | "replied" | "booked" | "skipped";

/** The full play for one signal: who to write to, why now, a draft to edit or have Claude rewrite, follow-ups, and how it went. */
export function PlayPanel({ accountId, signalId, onDone }: { accountId: string; signalId: string | null; onDone: (s: Status) => void }) {
  const qc = useQueryClient();
  const [play, setPlay] = useState<PlayData | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [copied, setCopied] = useState(false);
  const take = (p: PlayData) => { setPlay(p); setSubject(p.subject); setBody(p.body); };
  const start = useMutation({ mutationFn: () => api<PlayData>("/plays", { method: "POST", body: JSON.stringify({ accountId, signalId }) }), onSuccess: take });
  useEffect(() => { setPlay(null); start.mutate(); }, [accountId, signalId]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = !!play && (subject !== play.subject || body !== play.body);
  const save = useMutation({ mutationFn: () => api<PlayData>(`/plays/${play!.id}`, { method: "PATCH", body: JSON.stringify({ subject, body }) }), onSuccess: take });
  const rewrite = useMutation({
    mutationFn: async () => { if (dirty) await save.mutateAsync(); return api<PlayData>(`/plays/${play!.id}/rewrite`, { method: "POST", body: "{}" }); },
    onSuccess: take,
  });
  const mark = useMutation({
    mutationFn: async (status: Status) => { if (dirty) await save.mutateAsync(); return api<PlayData>(`/plays/${play!.id}/status`, { method: "POST", body: JSON.stringify({ status }) }); },
    onSuccess: (p, status) => { take(p); qc.invalidateQueries({ queryKey: ["today"] }); onDone(status); },
  });

  if (start.error) return <div className="error">{(start.error as Error).message}</div>;
  if (!play) return <div className="note">Building the play…</div>;
  const c = play.contact;
  const mailto = c?.email ? `mailto:${encodeURIComponent(c.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}` : null;
  const r = play.results;
  const busy = save.isPending || rewrite.isPending || mark.isPending;
  const err = (save.error ?? rewrite.error ?? mark.error) as Error | null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
        <span className="lbl">Play: {play.play}</span>
        {r.sent > 0 && <span className="note" style={{ fontSize: 12 }}>Across your company: {r.booked} booked from {r.sent} sent</span>}
      </div>
      <div className="tile" style={{ background: "#f8fafc" }}>
        <div className="lbl">Write to</div>
        {c ? <>
          <div style={{ fontSize: 15, fontWeight: 600, marginTop: 2 }}>{c.name}{c.title ? <span className="note" style={{ fontWeight: 400 }}> · {c.title}</span> : null}</div>
          <div className="note" style={{ fontSize: 12 }}>{c.why}{c.email ? "" : " No email on file yet."}</div>
        </> : <div className="note">No contact on file. Find who owns this at {play.account} first.</div>}
      </div>
      {play.whyNow.length > 0 && (
        <div>
          <div className="lbl">Why now</div>
          <ul style={{ margin: "4px 0 0", paddingLeft: 18, fontSize: 13, lineHeight: 1.5 }}>{play.whyNow.map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      )}
      <label className="lbl" htmlFor="play-subject">Subject</label>
      <input id="play-subject" value={subject} style={{ width: "100%", boxSizing: "border-box" }} onChange={(e) => setSubject(e.target.value)} disabled={play.status !== "draft"} />
      <label className="lbl" htmlFor="play-body">Email</label>
      <textarea id="play-body" rows={9} value={body} onChange={(e) => setBody(e.target.value)} disabled={play.status !== "draft"} style={{ width: "100%", boxSizing: "border-box", lineHeight: 1.5, resize: "vertical" }} />
      {play.status === "draft" && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {play.canRewrite && <button className="btn" disabled={busy} onClick={() => rewrite.mutate()}>{rewrite.isPending ? "Claude is writing…" : "Write it with Claude"}</button>}
          {dirty && <button className="btn" disabled={busy} onClick={() => save.mutate()}>Save edits</button>}
          {mailto && <a className="btn" href={mailto}>Open in email</a>}
          <button className="btn" onClick={() => { void navigator.clipboard?.writeText(`${subject}\n\n${body}`).then(() => setCopied(true)).catch(() => setCopied(false)); }}>{copied ? "Copied" : "Copy"}</button>
        </div>
      )}
      {play.followUps.length > 0 && (
        <details>
          <summary className="lbl" style={{ cursor: "pointer" }}>Follow-ups if they don't reply ({play.followUps.length})</summary>
          {play.followUps.map((f) => (
            <div key={f.afterDays} className="tile" style={{ marginTop: 6, background: "#f8fafc" }}>
              <div className="lbl">After {f.afterDays} days</div>
              <div style={{ fontSize: 13, lineHeight: 1.5, whiteSpace: "pre-wrap", marginTop: 4 }}>{f.body}</div>
            </div>
          ))}
        </details>
      )}
      <div className="note">It counts toward pipeline only once they book a meeting or describe a problem in their own words.</div>
      {play.status === "draft" || play.status === "sent" ? <>
        <button className="btn primary" disabled={busy} onClick={() => mark.mutate("booked")}>Booked a meeting</button>
        <div style={{ display: "grid", gridTemplateColumns: play.status === "draft" ? "1fr 1fr" : "1fr", gap: 10 }}>
          {play.status === "draft" ? <button className="btn" disabled={busy} onClick={() => mark.mutate("sent")}>Sent it</button>
            : <button className="btn" disabled={busy} onClick={() => mark.mutate("replied")}>They replied</button>}
          {play.status === "draft" && <button className="btn" disabled={busy} onClick={() => mark.mutate("skipped")}>Skip</button>}
        </div>
      </> : <div className="note">Marked {play.status}.</div>}
      {err && <div className="error">{err.message}</div>}
    </div>
  );
}
