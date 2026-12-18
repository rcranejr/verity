import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, CATEGORY_LABELS, money, moneyK, type Category, type CurrentForecast, type Numbers, type Submission } from "../api";
import { Icon, Pill, Skeleton, scoreColor } from "../components/ui";

const ROWS = [
  ["worst", "Worst case", "Lands even if things go wrong"],
  ["commit", "Commit", "What you will be held to"],
  ["best", "Best case", "If everything breaks your way"],
] as const;
const CHECKPOINTS = [1, 4, 8];

const num = (v: string) => Number(v.replace(/[^0-9.]/g, "")) || 0;

export function Forecast() {
  const qc = useQueryClient();
  const f = useQuery({ queryKey: ["forecast"], queryFn: () => api<CurrentForecast>("/forecast/current") });
  const subs = useQuery({ queryKey: ["forecast-subs"], queryFn: () => api<Submission[]>("/forecast/submissions") });
  const [mine, setMine] = useState({ worst: "", commit: "", best: "" });
  const [note, setNote] = useState("");
  const submit = useMutation({
    mutationFn: () => api<{ checkpoint: number }>("/forecast/submissions", {
      method: "POST", body: JSON.stringify({ worst: num(mine.worst), commit: num(mine.commit), best: num(mine.best), note: note || undefined }),
    }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["forecast-subs"] }),
  });
  const setCategory = useMutation({
    mutationFn: ({ id, category }: { id: string; category: Category }) => api(`/deals/${id}/category`, { method: "PUT", body: JSON.stringify({ category }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["forecast"] }),
  });

  if (f.isLoading) return <><Skeleton height={90} /><Skeleton height={300} /></>;
  if (f.error || !f.data) return <div className="error">{(f.error as Error)?.message}</div>;
  const d = f.data;
  const done = subs.data?.find((s) => s.checkpoint_week === d.checkpoint);
  const vals: Numbers = { worst: num(mine.worst), commit: num(mine.commit), best: num(mine.best) };
  const filled = Object.values(mine).every((v) => v.trim() !== "");
  const orderOk = vals.worst <= vals.commit && vals.commit <= vals.best;
  const needsNote = vals.commit - d.evidence.commit > d.noteThreshold;
  const err = submit.error as ApiError | null;

  return (
    <>
      <div className="page-head">
        <div><div className="crumb">FY{d.quarter.fiscalYear} · Q{d.quarter.quarter}</div><h1>My forecast</h1></div>
      </div>

      <div className="grid3">
        {CHECKPOINTS.map((w) => {
          const s = subs.data?.find((x) => x.checkpoint_week === w);
          const open = w === d.checkpoint && !s;
          const future = w > d.checkpoint;
          return (
            <div key={w} className="card" style={{ borderColor: open ? "var(--accent)" : undefined, borderWidth: open ? 2 : 1, opacity: future ? 0.6 : 1, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <b>Week {w} checkpoint</b>
                {s ? <Pill kind="verified">Submitted</Pill> : open ? <Pill kind="commit">Open now</Pill> : future ? <Pill kind="missing">Not yet</Pill> : <Pill kind="at_risk">Missed</Pill>}
              </div>
              {s ? (
                <div style={{ display: "flex", gap: 16, fontSize: 14, fontVariantNumeric: "tabular-nums" }}>
                  <span><span className="note">Worst</span><br />{moneyK(s.worst_case)}</span>
                  <span><span className="note">Commit</span><br /><b>{moneyK(s.commit_amount)}</b></span>
                  <span><span className="note">Best</span><br />{moneyK(s.best_case)}</span>
                  <span><span className="note">Evidence</span><br />{moneyK(s.evidence_numbers.commit)}</span>
                </div>
              ) : <div className="note">{open ? "Enter your numbers below." : future ? "Opens later this quarter." : "No call was submitted."}</div>}
            </div>
          );
        })}
      </div>

      <section className="card">
        <div className="card-head"><h2>Week {d.checkpoint} call: me vs. the CRM vs. the evidence</h2>{done && <Pill kind="verified">Locked</Pill>}</div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ minWidth: 680 }}>
            <thead><tr><th></th><th>My call</th><th style={{ textAlign: "right" }}>CRM says</th><th style={{ textAlign: "right" }}>Evidence says</th><th style={{ textAlign: "right" }}>Me vs. evidence</th></tr></thead>
            <tbody>{ROWS.map(([k, label, hint]) => {
              const value = done ? { worst: done.worst_case, commit: done.commit_amount, best: done.best_case }[k] : vals[k];
              const has = done || mine[k];
              const gap = value - d.evidence[k];
              return (
                <tr key={k}>
                  <td><b>{label}</b><div className="note">{hint}</div></td>
                  <td>{done ? <b style={{ fontVariantNumeric: "tabular-nums" }}>{money(value)}</b> : (
                    <label style={{ display: "flex", alignItems: "center", gap: 6 }}><span className="note">$</span><input aria-label={label} inputMode="numeric" value={mine[k]} onChange={(e) => setMine({ ...mine, [k]: e.target.value })} style={{ width: 140 }} /></label>
                  )}</td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{money(d.crm[k])}</td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}><b>{money(d.evidence[k])}</b></td>
                  <td style={{ textAlign: "right", fontWeight: 600, fontVariantNumeric: "tabular-nums", color: !has ? "var(--muted)" : gap > d.noteThreshold ? "var(--red)" : gap < -d.noteThreshold ? "var(--amber)" : "var(--green)" }}>
                    {has ? `${gap >= 0 ? "+" : "−"}${money(Math.abs(gap))}` : "—"}
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        {!done && filled && !orderOk && <div className="error" style={{ marginTop: 12 }}>Worst case can't be above commit, and commit can't be above best case.</div>}
        {!done && (
          <div className="row" style={{ marginTop: 14, alignItems: "flex-end" }}>
            {needsNote && <label style={{ flex: "1 1 360px", display: "flex", flexDirection: "column", gap: 6, fontSize: 14, fontWeight: 600 }}>
              Why is your commit more than {money(d.noteThreshold)} above the evidence?
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. CFO verbally committed on the last call" />
            </label>}
            <button className="btn primary" disabled={!filled || !orderOk || (needsNote && !note.trim()) || submit.isPending} onClick={() => submit.mutate()}>
              <Icon name="check" />Submit week {d.checkpoint} call
            </button>
          </div>
        )}
        {submit.isSuccess && <div className="success" style={{ marginTop: 12 }}>Week {submit.data.checkpoint} forecast submitted and locked.</div>}
        {err && <div className="error" style={{ marginTop: 12 }}>{err.message}{err.problems ? `: ${err.problems.join(" ")}` : ""}</div>}
        <div className="note" style={{ marginTop: 12 }}>CRM uses deal stage. Evidence uses each deal's truth score: worst = closed + buyer-verified close plans; commit adds every other deal weighted by its truth score; best counts deals scoring 50 or more in full.</div>
      </section>

      <section className="card" style={{ padding: 8, overflowX: "auto" }}>
        <div className="card-head" style={{ padding: "12px 12px 0" }}><h2>Deals in this forecast</h2><span className="note">Set your category for each open deal</span></div>
        <table style={{ minWidth: 760 }}>
          <thead><tr><th>Deal</th><th style={{ textAlign: "right" }}>Amount</th><th>Truth score</th><th>My category</th><th>CRM</th><th>Evidence</th></tr></thead>
          <tbody>{d.deals.map((x) => (
            <tr key={x.id}>
              <td><Link to={`/deals/${x.id}`} style={{ fontWeight: 600, color: "var(--ink)" }}>{x.name}</Link></td>
              <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{money(x.amount)}</td>
              <td>{x.isClosed ? <span className="note">—</span> : <b style={{ color: scoreColor(x.truthScore) }}>{x.truthScore}</b>}</td>
              <td>{x.isClosed ? <Pill kind={x.isWon ? "closed" : "omit"}>{x.isWon ? "Closed" : "Lost"}</Pill> : (
                <select aria-label={`My category for ${x.name}`} value={x.repCategory ?? ""} disabled={!!done}
                  onChange={(e) => setCategory.mutate({ id: x.id, category: e.target.value as Category })}>
                  <option value="" disabled>Choose…</option>
                  {(["commit", "best_case", "pipeline", "omit"] as Category[]).map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                </select>
              )}</td>
              <td><Pill kind={x.crmCategory}>{CATEGORY_LABELS[x.crmCategory]}</Pill></td>
              <td><Pill kind={x.evidenceCategory === "commit" ? "commit-ev" : x.evidenceCategory}>{CATEGORY_LABELS[x.evidenceCategory]}</Pill>
                {x.repCategory === "commit" && x.evidenceCategory !== "commit" && x.evidenceCategory !== "closed" && <span className="note" style={{ display: "block", marginTop: 4, color: "var(--red)" }}>You call it commit; the evidence doesn't yet</span>}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </section>
    </>
  );
}
