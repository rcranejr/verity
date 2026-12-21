import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { Icon, Skeleton } from "../components/ui";

interface Prefs { live: boolean; digest: boolean; digestHour: number; timeZone: string; email: boolean; slackWebhook: string | null; teamsWebhook: string | null; emailAvailable: boolean }

const hour = (h: number) => `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? "AM" : "PM"}`;

/** Where buyer moments and the morning digest go: the bell always, plus Slack, Teams or email if turned on. */
export function NotificationSettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["notify-prefs"], queryFn: () => api<Prefs>("/me/notifications") });
  const [p, setP] = useState<Prefs | null>(null);
  const [slack, setSlack] = useState(""); const [teams, setTeams] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { if (q.data && !p) setP(q.data); }, [q.data, p]);
  const save = useMutation({
    mutationFn: (extra: { slackWebhook?: string; teamsWebhook?: string }) => api<Prefs>("/me/notifications", { method: "PUT",
      body: JSON.stringify({ live: p!.live, digest: p!.digest, digestHour: p!.digestHour, timeZone: p!.timeZone, email: p!.email, ...extra }) }),
    onSuccess: (r) => { setP(r); setSlack(""); setTeams(""); setMsg("Saved."); qc.setQueryData(["notify-prefs"], r); },
    onError: (e) => setMsg((e as Error).message),
  });
  const test = useMutation({
    mutationFn: (what: "test" | "digest") => api(`/me/notifications/test?what=${what}`, { method: "POST", body: "{}" }),
    onSuccess: () => setMsg("Sent. Check your Slack, Teams or inbox."), onError: (e) => setMsg((e as Error).message),
  });
  if (!p) return <Skeleton height={300} />;
  const set = (x: Partial<Prefs>) => { setMsg(null); setP({ ...p, ...x }); };
  const any = p.email || !!p.slackWebhook || !!p.teamsWebhook;
  return (
    <>
      <div className="page-head"><div><div className="crumb">Settings</div><h1>Notifications</h1>
        <div className="note">Buyer moments always show in the bell. Turn on a channel to get them where you already work, within a minute.</div></div></div>
      {msg && <div className="okmsg" role="status"><Icon name="check" size={14} /> {msg}</div>}
      <section className="card nset">
        <h2>What to send</h2>
        <label><input type="checkbox" checked={p.live} onChange={(e) => set({ live: e.target.checked })} /> <b>Buyer moments as they happen</b>
          <span className="note">A buyer opens or forwards your proposal, reads the value page, asks a question, or contradicts what we had.</span></label>
        <label><input type="checkbox" checked={p.digest} onChange={(e) => set({ digest: e.target.checked })} /> <b>Morning digest</b>
          <span className="note">Your top moves for the day with the exact question to ask, and what buyers did since yesterday.</span></label>
        <div className="nrow">
          <label>Send the digest at <select aria-label="Digest time" value={p.digestHour} onChange={(e) => set({ digestHour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hour(h)}</option>)}</select></label>
          <label>Time zone <input aria-label="Time zone" value={p.timeZone} onChange={(e) => set({ timeZone: e.target.value })} /></label>
          <button className="linkbtn" onClick={() => set({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })}>Use this computer's</button>
        </div>
      </section>
      <section className="card nset">
        <h2>Where to send it</h2>
        <label><input type="checkbox" checked={p.email} disabled={!p.emailAvailable} onChange={(e) => set({ email: e.target.checked })} /> <b>Email</b>
          <span className="note">{p.emailAvailable ? "To the address you sign in with." : "Email isn't set up on this server yet."}</span></label>
        <div className="nhook">
          <b>Slack</b> {p.slackWebhook ? <span className="pill verified">Connected · {p.slackWebhook}</span> : <span className="note">Not connected</span>}
          <div className="nrow"><input aria-label="Slack webhook" placeholder="https://hooks.slack.com/…" value={slack} onChange={(e) => setSlack(e.target.value)} />
            {p.slackWebhook && <button className="linkbtn" onClick={() => save.mutate({ slackWebhook: "" })}>Disconnect</button>}</div>
          <span className="note">In Slack, create an incoming webhook (or a workflow that messages you) and paste its address here.</span>
        </div>
        <div className="nhook">
          <b>Microsoft Teams</b> {p.teamsWebhook ? <span className="pill verified">Connected · {p.teamsWebhook}</span> : <span className="note">Not connected</span>}
          <div className="nrow"><input aria-label="Teams webhook" placeholder="https://…webhook.office.com/… or a Power Automate workflow" value={teams} onChange={(e) => setTeams(e.target.value)} />
            {p.teamsWebhook && <button className="linkbtn" onClick={() => save.mutate({ teamsWebhook: "" })}>Disconnect</button>}</div>
          <span className="note">In Teams, add the "Post to a chat when a webhook request is received" workflow and paste its address here.</span>
        </div>
      </section>
      <div className="nrow">
        <button className="btn primary" disabled={save.isPending} onClick={() => save.mutate({ ...(slack ? { slackWebhook: slack.trim() } : {}), ...(teams ? { teamsWebhook: teams.trim() } : {}) })}>{save.isPending ? "Saving…" : "Save"}</button>
        <button className="btn" disabled={!any || test.isPending} onClick={() => test.mutate("test")}>Send a test</button>
        <button className="btn" disabled={!any || test.isPending} onClick={() => test.mutate("digest")}>Send today's digest now</button>
      </div>
    </>
  );
}
