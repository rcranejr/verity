import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, moneyK, type BuildBlockData } from "../api";
import { Skeleton } from "../components/ui";
import { PlayPanel } from "../components/PlayPanel";

const SOURCE: Record<string, string> = { linkedin: "LinkedIn", news: "News", jobs: "Job postings", filing: "Filing", web: "Website visit", plan: "Account plan", call: "Your calls", email: "Email" };

/** Thirty minutes of building next quarter: one account at a time, with the reason to talk and a drafted first line. */
export function BuildBlock() {
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const focusId = params.get("account");
  const q = useQuery({ queryKey: ["build-block", focusId], queryFn: () => api<BuildBlockData>(`/build-block${focusId ? `?account=${encodeURIComponent(focusId)}` : ""}`) });
  const [tally, setTally] = useState({ booked: 0, sent: 0 });
  const [copied, setCopied] = useState(false);
  const [playFor, setPlayFor] = useState<string | null>(null);
  const log = useMutation({
    mutationFn: (b: { accountId: string; signalId: string | null; outcome: "booked" | "sent" | "skip" }) => api("/build-block/outcome", { method: "POST", body: JSON.stringify(b) }),
    onSuccess: (_r, b) => {
      const o = b.outcome;
      if (o !== "skip") setTally((t) => ({ ...t, [o]: t[o] + 1 }));
      setCopied(false); setPlayFor(null);
      qc.invalidateQueries({ queryKey: ["build-block"] }); qc.invalidateQueries({ queryKey: ["today"] });
    },
  });
  if (q.isLoading) return <Skeleton height={500} />;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const d = q.data;
  const a = d.accounts[0];
  const f = d.focus;
  const onFocus = !!(f && a && a.accountId === f.accountId);
  // One line per business unit, biggest first, so the room is easy to scan.
  const units = Object.values((f?.units ?? []).filter((u) => u.amount > 0).reduce<Record<string, { unit: string; note: string | null; amount: number; products: string[] }>>((m, u) => {
    const g = (m[u.unit] ??= { unit: u.unit, note: u.note, amount: 0, products: [] }); g.amount += u.amount; g.products.push(u.product); return m; }, {})).sort((x, y) => y.amount - x.amount);
  return (
    <div className="phone">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1>Signal Sprint</h1>
        <Link to={f ? `/accounts/${f.accountId}` : "/today"} className="btn">Done</Link>
      </div>
      <div className="note" style={{ marginTop: -6 }}>Thirty minutes opening new doors: one account at a time, each with a reason to reach out now and a drafted first line.</div>
      {f && (
        <div className="tile" style={{ background: onFocus ? "#EEF3F9" : "#f8fafc", borderColor: "#afc5e0" }}>
          <div className="lbl">{onFocus ? `Starting with ${f.name}` : `${f.name} done. Carrying on with your other accounts.`}</div>
          {onFocus && (units.length ? <>
            <div style={{ fontSize: 14, marginTop: 4 }}><b>{moneyK(f.total)}</b> of room in {units.length} part{units.length === 1 ? "" : "s"} of the business:</div>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 14, lineHeight: 1.5 }}>{units.map((u) => <li key={u.unit}><b>{u.unit}</b>{u.note ? ` (${u.note})` : ""} · {moneyK(u.amount)} · {u.products.join(", ")}</li>)}</ul>
          </> : <div style={{ fontSize: 14, marginTop: 4 }}>No white space mapped yet. Ask your contact which other teams have the same problem.</div>)}
        </div>
      )}
      <div style={{ display: "flex", gap: 10 }}>
        <div className="tile" style={{ flex: 1 }}><div className="lbl">This week</div><div style={{ fontSize: 18, fontWeight: 700 }}>{d.week ? `${d.week.meetings} of ${d.week.goal} meetings` : "No goal yet"}</div></div>
        <div className="tile" style={{ flex: 1 }}><div className="lbl">This block</div><div style={{ fontSize: 18, fontWeight: 700 }}>{tally.booked} booked · {tally.sent} sent</div></div>
      </div>
      {a ? (
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span className="lbl">{d.accounts.length} account{d.accounts.length === 1 ? "" : "s"} left</span>
            <span className="pill commit">{SOURCE[a.source] ?? a.source}</span>
          </div>
          <div style={{ fontFamily: "var(--display)", fontSize: 24, fontWeight: 600 }}>{a.name}</div>
          {a.person && <div className="note">{a.person}</div>}
          {a.label && <div className="note" style={{ fontSize: 12 }}>{a.label}</div>}
          <div style={{ fontSize: 14, lineHeight: 1.5 }}><b>Why now:</b> {a.headline}</div>
          {a.tag && <div style={{ fontSize: 13, color: "var(--accent-ink)", fontWeight: 600 }}>◆ {a.tag}</div>}
          {playFor === `${a.accountId}:${a.signalId ?? ""}` ? (
            <PlayPanel accountId={a.accountId} signalId={a.signalId} onDone={(st) => {
              if (st === "replied") return;
              if (st !== "skipped") { const o = st === "booked" ? "booked" : "sent"; setTally((t) => ({ ...t, [o]: t[o] + 1 })); }
              setPlayFor(null); setCopied(false);
              qc.invalidateQueries({ queryKey: ["build-block"] });
            }} />
          ) : <>
          <button className="btn primary" onClick={() => setPlayFor(`${a.accountId}:${a.signalId ?? ""}`)}>Open the play</button>
          {a.opener && (
            <div className="tile" style={{ background: "#f8fafc" }}>
              <div className="lbl">Drafted first line</div>
              <div style={{ fontSize: 15, lineHeight: 1.5, marginTop: 4 }}>&ldquo;{a.opener}&rdquo;</div>
              <button className="btn" style={{ marginTop: 10 }} onClick={() => { void navigator.clipboard?.writeText(a.opener!).then(() => setCopied(true)).catch(() => setCopied(false)); }}>{copied ? "Copied" : "Copy"}</button>
            </div>
          )}
          <div className="note">It counts toward pipeline only once they book a meeting or describe a problem in their own words.</div>
          <button className="btn" disabled={log.isPending} onClick={() => log.mutate({ accountId: a.accountId, signalId: a.signalId, outcome: "booked" })}>Booked a meeting</button>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <button className="btn" disabled={log.isPending} onClick={() => log.mutate({ accountId: a.accountId, signalId: a.signalId, outcome: "sent" })}>Sent, no reply yet</button>
            <button className="btn" disabled={log.isPending} onClick={() => log.mutate({ accountId: a.accountId, signalId: a.signalId, outcome: "skip" })}>Skip</button>
          </div>
          {log.error && <div className="error">{(log.error as Error).message}</div>}
          </>}
        </section>
      ) : (
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontFamily: "var(--display)", fontSize: 26, fontWeight: 600 }}>Block done.</div>
          <div className="note">{tally.booked} meeting{tally.booked === 1 ? "" : "s"} booked and {tally.sent} sent. Selverity brings back new accounts as new signals arrive.</div>
          <Link to="/today" className="btn primary">Back to Today</Link>
        </section>
      )}
    </div>
  );
}
