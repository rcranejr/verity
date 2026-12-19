import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type BuildBlockData } from "../api";
import { Skeleton } from "../components/ui";

const SOURCE: Record<string, string> = { linkedin: "LinkedIn", news: "News", jobs: "Job postings", filing: "Filing", web: "Website visit", call: "Your calls", email: "Email" };

/** Thirty minutes of building next quarter: one account at a time, with the reason to talk and a drafted first line. */
export function BuildBlock() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["build-block"], queryFn: () => api<BuildBlockData>("/build-block") });
  const [tally, setTally] = useState({ booked: 0, sent: 0 });
  const [copied, setCopied] = useState(false);
  const log = useMutation({
    mutationFn: (b: { accountId: string; signalId: string; outcome: "booked" | "sent" | "skip" }) => api("/build-block/outcome", { method: "POST", body: JSON.stringify(b) }),
    onSuccess: (_r, b) => {
      const o = b.outcome;
      if (o !== "skip") setTally((t) => ({ ...t, [o]: t[o] + 1 }));
      setCopied(false);
      qc.invalidateQueries({ queryKey: ["build-block"] }); qc.invalidateQueries({ queryKey: ["today"] });
    },
  });
  if (q.isLoading) return <Skeleton height={500} />;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const d = q.data;
  const a = d.accounts[0];
  return (
    <div className="phone">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1>Build block</h1>
        <Link to="/today" className="btn">Done</Link>
      </div>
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
          <div style={{ fontSize: 14, lineHeight: 1.5 }}><b>Why now:</b> {a.headline}</div>
          {a.opener && (
            <div className="tile" style={{ background: "#fbfbf9" }}>
              <div className="lbl">Drafted first line</div>
              <div style={{ fontSize: 15, lineHeight: 1.5, marginTop: 4 }}>&ldquo;{a.opener}&rdquo;</div>
              <button className="btn" style={{ marginTop: 10 }} onClick={() => { void navigator.clipboard?.writeText(a.opener!).then(() => setCopied(true)).catch(() => setCopied(false)); }}>{copied ? "Copied" : "Copy"}</button>
            </div>
          )}
          <div className="note">It counts toward pipeline only once they book a meeting or describe a problem in their own words.</div>
          <button className="btn primary" disabled={log.isPending} onClick={() => log.mutate({ accountId: a.accountId, signalId: a.signalId, outcome: "booked" })}>Booked a meeting</button>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <button className="btn" disabled={log.isPending} onClick={() => log.mutate({ accountId: a.accountId, signalId: a.signalId, outcome: "sent" })}>Sent, no reply yet</button>
            <button className="btn" disabled={log.isPending} onClick={() => log.mutate({ accountId: a.accountId, signalId: a.signalId, outcome: "skip" })}>Skip</button>
          </div>
          {log.error && <div className="error">{(log.error as Error).message}</div>}
        </section>
      ) : (
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontFamily: "var(--display)", fontSize: 26, fontWeight: 600 }}>Block done.</div>
          <div className="note">{tally.booked} meeting{tally.booked === 1 ? "" : "s"} booked and {tally.sent} sent. Verity brings back new accounts as new signals arrive.</div>
          <Link to="/today" className="btn primary">Back to Today</Link>
        </section>
      )}
    </div>
  );
}
