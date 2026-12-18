import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, ApiError, money, type CurrentForecast } from "../api";

const ROWS = [
  ["worst", "Worst case", "Lands even if things go wrong"],
  ["commit", "Commit", "What you will be held to"],
  ["best", "Best case", "If everything breaks your way"],
] as const;

export function Forecast() {
  const f = useQuery({ queryKey: ["forecast"], queryFn: () => api<CurrentForecast>("/forecast/current") });
  const [mine, setMine] = useState({ worst: "", commit: "", best: "" });
  const [note, setNote] = useState("");
  const submit = useMutation({
    mutationFn: () => api<{ checkpoint: number }>("/forecast/submissions", {
      method: "POST",
      body: JSON.stringify({ worst: num(mine.worst), commit: num(mine.commit), best: num(mine.best), note: note || undefined }),
    }),
  });

  if (f.isLoading) return <div className="note">Loading…</div>;
  if (f.error || !f.data) return <div className="error">{(f.error as Error)?.message}</div>;
  const d = f.data;
  const vals = { worst: num(mine.worst), commit: num(mine.commit), best: num(mine.best) };
  const filled = Object.values(mine).every((v) => v.trim() !== "");
  const orderOk = vals.worst <= vals.commit && vals.commit <= vals.best;
  const needsNote = vals.commit - d.evidence.commit > d.noteThreshold;
  const err = submit.error as ApiError | null;

  return (
    <>
      <div><div className="crumb">FY{d.quarter.fiscalYear} · Q{d.quarter.quarter}</div><h1>My forecast · week {d.checkpoint} checkpoint</h1></div>
      <section className="card" style={{ overflowX: "auto" }}>
        <table style={{ minWidth: 640 }}>
          <thead><tr><th></th><th>My call</th><th>CRM says</th><th>Evidence says</th><th>Me vs. evidence</th></tr></thead>
          <tbody>{ROWS.map(([k, label, hint]) => {
            const gap = vals[k] - d.evidence[k];
            return (
              <tr key={k}>
                <td><b>{label}</b><div className="note">{hint}</div></td>
                <td><label style={{ display: "flex", alignItems: "center", gap: 6 }}>$<input aria-label={label} inputMode="numeric" value={mine[k]} onChange={(e) => setMine({ ...mine, [k]: e.target.value })} style={{ width: 130 }} disabled={submit.isSuccess} /></label></td>
                <td>{money(d.crm[k])}</td>
                <td><b>{money(d.evidence[k])}</b></td>
                <td style={{ fontWeight: 600, color: !mine[k] ? "var(--muted)" : gap > d.noteThreshold ? "var(--red)" : "var(--green)" }}>{mine[k] ? `${gap >= 0 ? "+" : "−"}${money(Math.abs(gap))}` : "—"}</td>
              </tr>
            );
          })}</tbody>
        </table>
        {filled && !orderOk && <div className="error" style={{ marginTop: 10 }}>Worst case can't be above commit, and commit can't be above best case.</div>}
        <div className="note" style={{ marginTop: 10 }}>CRM uses deal stage. Evidence uses each deal's truth score: worst = closed + buyer-verified close plans; commit = truth-weighted; best = deals scoring 50 or more.</div>
        {submit.isSuccess ? (
          <div style={{ marginTop: 14, color: "var(--green)", fontWeight: 600 }}>Week {submit.data.checkpoint} forecast submitted and locked.</div>
        ) : (
          <div className="row" style={{ marginTop: 14, alignItems: "flex-end" }}>
            {needsNote && <label style={{ flex: "1 1 360px", display: "flex", flexDirection: "column", gap: 6, fontSize: 14, fontWeight: 600 }}>
              Why is your commit more than {money(d.noteThreshold)} above the evidence?
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. CFO verbally committed on the last call" />
            </label>}
            <button className="btn primary" disabled={!filled || !orderOk || (needsNote && !note.trim()) || submit.isPending} onClick={() => submit.mutate()}>Submit week {d.checkpoint} call</button>
          </div>
        )}
        {err && <div className="error" style={{ marginTop: 10 }}>{err.message}{err.problems ? `: ${err.problems.join(" ")}` : ""}</div>}
      </section>
      <section className="card" style={{ overflowX: "auto" }}>
        <h2 style={{ marginBottom: 8 }}>Deals closing this quarter</h2>
        <table><thead><tr><th>Deal</th><th>Amount</th><th>Stage</th><th>Truth score</th></tr></thead>
          <tbody>{d.deals.map((x) => (
            <tr key={x.id}><td><b>{x.name}</b></td><td>{money(x.amount)}</td><td style={{ textTransform: "capitalize" }}>{x.isClosed ? (x.isWon ? "Closed won" : "Closed lost") : x.stage.replace("_", " ")}</td><td>{x.isClosed ? "—" : x.truthScore}</td></tr>
          ))}</tbody></table>
      </section>
    </>
  );
}

const num = (v: string) => Number(v.replace(/[^0-9.]/g, "")) || 0;
