import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, dateLabel, type MutualPlanData } from "../api";
import { Skeleton } from "../components/ui";

const STATUS: Record<string, [string, string]> = { done: ["verified", "Done"], in_progress: ["claimed", "In progress"], proposed: ["missing", "Proposed"], planned: ["missing", "Planned"] };

/** The mutual plan: what the buyer sees, built with them. Edits the buyer asks for are recorded as theirs. */
export function MutualPlan() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["mutual", id], queryFn: () => api<MutualPlanData>(`/accounts/${id}/mutual-plan`) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["mutual", id] }); qc.invalidateQueries({ queryKey: ["cockpit", id] }); };
  const edit = useMutation({ mutationFn: ({ sid, body }: { sid: string; body: object }) => api(`/accounts/${id}/mutual-plan/steps/${sid}`, { method: "PATCH", body: JSON.stringify(body) }), onSuccess: refresh });
  const add = useMutation({ mutationFn: (body: object) => api(`/accounts/${id}/mutual-plan/steps`, { method: "POST", body: JSON.stringify(body) }), onSuccess: () => { refresh(); setText(""); setOwners(""); setDue(""); } });
  const [text, setText] = useState(""); const [owners, setOwners] = useState(""); const [due, setDue] = useState("");
  const [moving, setMoving] = useState<{ sid: string; date: string; by: string } | null>(null);
  if (q.isLoading) return <Skeleton height={500} />;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const m = q.data;
  const changed = m.steps.find((s) => s.changed_by);
  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb"><Link to={`/accounts/${id}`}>{m.account.name}</Link> / Mutual plan</div>
          <h1>{m.plan?.future_state ? "Mutual success plan" : `Mutual plan with ${m.account.name}`}</h1>
          <div className="note">What {m.account.name} sees: their goal, what success looks like, and the dated steps both teams agreed. {m.sharedWith.length ? `Buyer team: ${m.sharedWith.map((p) => p.name).join(", ")}.` : ""}</div>
        </div>
      </div>
      <div className="grid3">
        <div className="card"><div className="lbl">Their goal</div><div style={{ fontSize: 15, fontWeight: 600, marginTop: 6, lineHeight: 1.45 }}>{m.plan?.priority_text ?? "Not written yet"}</div></div>
        <div className="card"><div className="lbl">What success looks like</div><div style={{ fontSize: 15, fontWeight: 600, marginTop: 6, lineHeight: 1.45 }}>{m.plan?.ttv_milestone ?? "Not agreed yet"}</div>
          <div className="note" style={{ color: m.plan?.ttv_buyer_confirmed ? "var(--green)" : "var(--amber)" }}>{m.plan?.ttv_buyer_confirmed ? "Agreed by the buyer" : "Not yet agreed by the buyer"}{m.plan?.ttv_days ? ` · ${m.plan.ttv_days} days to value` : ""}</div></div>
        <div className="card"><div className="lbl">Steps the buyer has worked on</div><div className="big" style={{ marginTop: 6 }}>{m.steps.filter((s) => s.buyer_agreed).length} of {m.steps.length}</div><div className="note">Each one counts as buyer evidence on the close plan.</div></div>
      </div>
      <section className="card" style={{ padding: "8px 20px 12px", overflowX: "auto" }}>
        <table>
          <thead><tr><th>Step</th><th>Owners</th><th>Date</th><th>Status</th>{m.canEdit && <th />}</tr></thead>
          <tbody>
            {m.steps.map((s) => (
              <tr key={s.id}>
                <td style={{ fontWeight: 500 }}>{s.text}</td>
                <td>{s.owners ?? "—"}</td>
                <td>{s.previous_due_date && <span className="note" style={{ textDecoration: "line-through", marginRight: 6 }}>{dateLabel(s.previous_due_date)}</span>}{dateLabel(s.due_date)}</td>
                <td><span className={`pill ${STATUS[s.status]![0]}`}>{s.changed_by ? `Date changed by ${s.changed_by}` : STATUS[s.status]![1]}</span></td>
                {m.canEdit && <td style={{ whiteSpace: "nowrap" }}>
                  {s.status !== "done" && <button className="btn" disabled={edit.isPending} onClick={() => edit.mutate({ sid: s.id, body: { status: "done" } })}>Mark done</button>}{" "}
                  <button className="btn" onClick={() => setMoving({ sid: s.id, date: s.due_date ?? "", by: "" })}>Buyer changed it</button>
                </td>}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {moving && (
        <section className="card" style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
          <label className="field">New date<input type="date" value={moving.date} onChange={(e) => setMoving({ ...moving, date: e.target.value })} /></label>
          <label className="field">Changed by (buyer)<input value={moving.by} onChange={(e) => setMoving({ ...moving, by: e.target.value })} placeholder="e.g. Dana Ortiz" /></label>
          <button className="btn primary" disabled={!moving.by.trim() || edit.isPending} onClick={() => { edit.mutate({ sid: moving.sid, body: { dueDate: moving.date || null, changedBy: moving.by.trim() } }); setMoving(null); }}>Save as the buyer's change</button>
          <button className="btn" onClick={() => setMoving(null)}>Cancel</button>
        </section>
      )}
      {changed && (
        <section className="card" style={{ background: "#f4f7fb", borderColor: "#afc5e0" }}>
          <div className="lbl" style={{ color: "var(--accent)" }}>Only your team sees this</div>
          <div style={{ fontSize: 14, lineHeight: 1.55, marginTop: 6 }}>{changed.changed_by} moved "{changed.text}" to {dateLabel(changed.due_date)}. Selverity counts a buyer's own change as evidence that the close plan is real.</div>
        </section>
      )}
      {m.canEdit && (
        <section className="card" style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
          <label className="field" style={{ flex: "2 1 260px" }}>Add a step<input value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Security review with Priya" /></label>
          <label className="field" style={{ flex: "1 1 180px" }}>Owners<input value={owners} onChange={(e) => setOwners(e.target.value)} /></label>
          <label className="field">Date<input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
          <button className="btn primary" disabled={!text.trim() || add.isPending} onClick={() => add.mutate({ text: text.trim(), owners: owners.trim() || null, dueDate: due || null })}>Add step</button>
        </section>
      )}
      <div className="note">Sharing a live link the buyer can open and edit is the next step for this screen. For now, your team keeps it current with them.</div>
    </>
  );
}
