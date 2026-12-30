import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { Skeleton, shortDate } from "../components/ui";

type Provider = {
  provider: "google" | "microsoft" | "zoom"; name: string; available: boolean;
  connection: { email: string | null; status: string; error: string | null; lastSyncedAt: string | null; stats: { meetings?: number; emails?: number; recordings?: number; evidence?: number } } | null;
};
type Data = { providers: Provider[]; admin: boolean; hooks: { id: string; label: string; created_at: string; last_used_at: string | null }[] | null };

const WHAT: Record<Provider["provider"], string> = {
  google: "Meetings with buyers land on the deal and feed your meeting briefs. Buyer emails are read for evidence in their own words.",
  microsoft: "The same for Outlook: meetings with buyers on the deal, buyer emails read for evidence.",
  zoom: "Transcripts of recorded Zoom calls go on the deal of the matching meeting, and Claude reads them for buyer evidence.",
};

/** Capture: each person connects their calendar, email and Zoom; admins add recorder webhooks. */
export function Capture() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["capture"], queryFn: () => api<Data>("/capture") });
  const params = new URLSearchParams(window.location.search);
  const [msg, setMsg] = useState<string | null>(params.get("error") ?? (params.get("connected") ? "Connected. The first sync is running; it takes a minute." : null));
  const connect = useMutation({ mutationFn: (p: string) => api<{ url: string }>(`/capture/${p}/connect`, { method: "POST", body: "{}" }),
    onSuccess: (r) => { window.location.href = r.url; }, onError: (e) => setMsg((e as Error).message) });
  const sync = useMutation({ mutationFn: (p: string) => api<{ meetings: number; emails: number; recordings: number; evidence: number }>(`/capture/${p}/sync`, { method: "POST", body: "{}" }),
    onSuccess: (r) => { setMsg(`Synced: ${r.meetings} new meetings, ${r.emails} emails, ${r.recordings} recordings, ${r.evidence} pieces of buyer evidence.`); qc.invalidateQueries({ queryKey: ["capture"] }); },
    onError: (e) => setMsg((e as Error).message) });
  const disconnect = useMutation({ mutationFn: (p: string) => api(`/capture/${p}/disconnect`, { method: "POST", body: "{}" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["capture"] }) });
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  if (!q.data) return <Skeleton height={300} />;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">Settings</div>
          <h1>Capture</h1>
          <div className="note" style={{ maxWidth: 640 }}>Connect where buyer conversations already happen, so evidence arrives without typing. Selverity only reads, and only keeps conversations with people at your accounts.</div>
        </div>
      </div>
      {msg && <div className="card" style={{ padding: "10px 16px", fontSize: 14 }}>{msg}</div>}
      <div className="grid3">
        {q.data.providers.map((p) => {
          const c = p.connection;
          return (
            <section key={p.provider} className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <h2>{p.name}</h2>
              <div className="note" style={{ flex: 1 }}>{WHAT[p.provider]}</div>
              {c ? (
                <>
                  <div style={{ fontSize: 14 }}>
                    <b style={{ color: c.status === "error" ? "var(--red)" : "#0f766e" }}>{c.status === "error" ? "Needs attention" : "Connected"}</b>{c.email ? ` as ${c.email}` : ""}
                    {c.error && <div className="note" style={{ color: "var(--red)" }}>{c.error}</div>}
                    <div className="note">{c.lastSyncedAt ? `Last sync ${shortDate(c.lastSyncedAt)} ${new Date(c.lastSyncedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` : "First sync running"}
                      {c.stats.meetings !== undefined ? ` · ${c.stats.meetings ?? 0} meetings, ${c.stats.emails ?? 0} emails, ${c.stats.recordings ?? 0} recordings, ${c.stats.evidence ?? 0} evidence` : ""}</div>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button className="btn" disabled={sync.isPending} onClick={() => sync.mutate(p.provider)}>{sync.isPending && sync.variables === p.provider ? "Syncing…" : "Sync now"}</button>
                    <button className="btn" onClick={() => disconnect.mutate(p.provider)}>Disconnect</button>
                  </div>
                </>
              ) : p.available ? (
                <button className="btn primary" disabled={connect.isPending} onClick={() => connect.mutate(p.provider)}>Connect</button>
              ) : (
                <div className="note">{q.data.admin ? "Not turned on yet: Selverity needs this provider's app credentials. Ask Selverity support." : "Not turned on for your company yet. Ask your admin."}</div>
              )}
            </section>
          );
        })}
      </div>
      {q.data.admin && <RecorderHooks hooks={q.data.hooks ?? []} />}
    </>
  );
}

function RecorderHooks({ hooks }: { hooks: NonNullable<Data["hooks"]> }) {
  const qc = useQueryClient();
  const [label, setLabel] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const add = useMutation({ mutationFn: () => api<{ path: string }>("/capture/hooks", { method: "POST", body: JSON.stringify({ label }) }),
    onSuccess: (r) => { setCreated(`${window.location.origin}${r.path}`); setLabel(""); qc.invalidateQueries({ queryKey: ["capture"] }); } });
  const revoke = useMutation({ mutationFn: (id: string) => api(`/capture/hooks/${id}/revoke`, { method: "POST", body: "{}" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["capture"] }) });
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <h2>Call recorder webhooks</h2>
      <div className="note">For Fireflies, Gong, Otter or a Zapier step: they post each transcript here, and it lands on the deal the attendees&rsquo; email domains point to. Body: <code>title</code>, <code>occurredAt</code>, <code>attendees</code> (emails), and <code>vtt</code> or <code>lines</code> (speaker and text); optional <code>externalId</code> and <code>dealId</code>.</div>
      {hooks.map((h) => (
        <div key={h.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14, borderTop: "1px solid var(--line)", paddingTop: 8 }}>
          <span><b>{h.label}</b> <span className="note">· added {shortDate(h.created_at)} · {h.last_used_at ? `last call ${shortDate(h.last_used_at)}` : "not used yet"}</span></span>
          <button className="btn" style={{ padding: "3px 10px", fontSize: 13 }} onClick={() => revoke.mutate(h.id)}>Revoke</button>
        </div>
      ))}
      {created && (
        <div className="tile" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <b style={{ fontSize: 14 }}>Copy this address now. It isn&rsquo;t shown again.</b>
          <input readOnly value={created} onFocus={(e) => e.target.select()} aria-label="Webhook address" />
        </div>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <input placeholder="Name, e.g. Fireflies" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Webhook name" style={{ flex: 1 }} />
        <button className="btn primary" disabled={!label.trim() || add.isPending} onClick={() => add.mutate()}>Add webhook</button>
      </div>
    </section>
  );
}
