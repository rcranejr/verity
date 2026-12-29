import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type FollowUpData } from "../api";
import { Icon, Pill, Skeleton } from "../components/ui";

export function FollowUp() {
  const { id } = useParams(), nav = useNavigate();
  const q = useQuery({ queryKey: ["follow-up", id], queryFn: () => api<FollowUpData>(`/follow-ups/${id}`) }), f = q.data;
  return (
    <>
      <div>
        <div className="crumb"><Link to="/today">Today</Link>{f && <> / <Link to={`/deals/${f.deal_id}`}>{f.deal_name}</Link></>}</div>
        <h1>Send the recap</h1>
        {f && <div className="meta"><span className="note">From {f.meeting_title}</span>{f.status !== "draft" && <Pill kind={f.status === "sent" ? "verified" : "missing"}>{f.status === "sent" ? "Sent" : "Dismissed"}</Pill>}</div>}
      </div>
      <RecapDraft id={id!} onDone={() => nav("/today")} />
    </>
  );
}

/** The recap draft Selverity wrote after a recorded call. The rep edits it and sends it from their own email. */
export function RecapDraft({ id, onDone }: { id: string; onDone: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["follow-up", id], queryFn: () => api<FollowUpData>(`/follow-ups/${id}`) });
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (q.data) { setSubject(q.data.subject); setBody(q.data.body); } }, [q.data]);
  const save = useMutation({
    mutationFn: (status?: "sent" | "dismissed") => api(`/follow-ups/${id}`, { method: "PATCH", body: JSON.stringify({ subject, body, status }) }),
    onSuccess: (_r, status) => { qc.invalidateQueries({ queryKey: ["today"] }); qc.invalidateQueries({ queryKey: ["follow-up", id] }); if (status) onDone(); },
  });
  if (q.isLoading) return <Skeleton height={400} />;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const f = q.data;
  const editable = f.mine && f.status === "draft";
  const changed = subject !== f.subject || body !== f.body;
  return (
    <div className="row">
      <section className="card" style={{ flex: "2 1 520px", display: "flex", flexDirection: "column", gap: 12 }}>
        <label className="field">Subject<input value={subject} disabled={!editable} onChange={(e) => setSubject(e.target.value)} /></label>
        <label className="field">Email<textarea value={body} disabled={!editable} onChange={(e) => setBody(e.target.value)} rows={16} style={{ fontWeight: 400, lineHeight: 1.55 }} /></label>
        {editable && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn primary" onClick={async () => { await navigator.clipboard.writeText(`${subject}\n\n${body}`).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
              <Icon name="check" />{copied ? "Copied" : "Copy email"}
            </button>
            <a className="btn" href={`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}>Open in my email</a>
            <button className="btn" disabled={!changed || save.isPending} onClick={() => save.mutate(undefined)}>Save changes</button>
            <span style={{ flex: 1 }} />
            <button className="btn" disabled={save.isPending} onClick={() => save.mutate("sent")}>Mark as sent</button>
            <button className="btn" disabled={save.isPending} onClick={() => save.mutate("dismissed")}>Dismiss</button>
          </div>
        )}
        {!f.mine && <div className="note">This is {f.deal_name}'s owner's draft. You can read it but not change it.</div>}
        <div className="note">Selverity never sends email for you. Copy it, or open it in your email, and send it yourself.</div>
        {save.error && <div className="error">{(save.error as Error).message}</div>}
      </section>
      <aside className="card" style={{ flex: "1 1 280px", alignSelf: "flex-start" }}>
        <div className="card-head"><h2>Next steps agreed</h2></div>
        {f.next_steps.length === 0 ? <div className="note">No next steps were agreed on the call.</div> : f.next_steps.map((s, i) => (
          <div key={i} style={{ padding: "8px 0", borderTop: i ? "1px solid var(--line)" : undefined, fontSize: 14 }}>
            <b>{s.text}</b><div className="note">{s.owner}{s.due ? ` · ${s.due}` : ""}</div>
          </div>
        ))}
      </aside>
    </div>
  );
}
