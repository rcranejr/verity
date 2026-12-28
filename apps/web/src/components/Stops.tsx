import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Stop } from "@verity/core";
import { api, moneyK } from "../api";

type Row = { id: string; name: string; owner: string; amount: number };
export interface Stops { ask: (Row & Stop)[]; stopped: Row[]; back: (Row & { what: string })[] }

function useStop() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, what }: { id: string; what: "let_go" | "keep" | "pick_up" }) => api(`/deals/${id}/stop`, { method: "POST", body: JSON.stringify({ do: what }) }),
    onSuccess: () => { for (const k of ["stops", "today", "deal", "deals", "forecast"]) void qc.invalidateQueries({ queryKey: [k] }); },
  });
}
const small = { padding: "4px 10px", fontSize: 13 };

/** On Today: deals to let go of, and any the buyer came back to. */
export function StopList() {
  const q = useQuery({ queryKey: ["stops", "mine"], queryFn: () => api<Stops>("/stops") });
  const stop = useStop();
  if (!q.data || !(q.data.ask.length + q.data.back.length)) return null;
  return (
    <section className="card">
      <div className="card-head"><h2>When to stop</h2><span className="note">Letting a quiet deal go gives you the week back</span></div>
      {q.data.back.map((d) => (
        <div key={d.id} className="paper">
          <div style={{ flex: "1 1 260px", minWidth: 0 }}><Link to={`/deals/${d.id}`} style={{ fontWeight: 600 }}>{d.name}</Link> <span className="note">{moneyK(d.amount)}</span><div className="note">You let this go, and then: {d.what}.</div></div>
          <button className="btn" style={small} disabled={stop.isPending} onClick={() => stop.mutate({ id: d.id, what: "pick_up" })}>Pick it back up</button>
        </div>
      ))}
      {q.data.ask.slice(0, 5).map((d) => (
        <div key={d.id} className="paper">
          <div style={{ flex: "1 1 260px", minWidth: 0 }}><Link to={`/deals/${d.id}`} style={{ fontWeight: 600 }}>{d.name}</Link> <span className="note">{moneyK(d.amount)}</span><div className="note">{d.line}</div></div>
          <div style={{ display: "flex", gap: 6 }}>
            {d.advice === "let_go" && <button className="btn" style={small} disabled={stop.isPending} onClick={() => stop.mutate({ id: d.id, what: "let_go" })}>Let it go</button>}
            <button className="btn" style={small} disabled={stop.isPending} onClick={() => stop.mutate({ id: d.id, what: "keep" })}>Two more weeks</button>
          </div>
        </div>
      ))}
      {stop.error && <div className="error">{(stop.error as Error).message}</div>}
    </section>
  );
}

/** On the deal itself: the advice to stop, or the note that it was let go. */
export function StopCard({ dealId, stop: s, letGoAt, canAct }: { dealId: string; stop: Stop | null; letGoAt: string | null; canAct: boolean }) {
  const stop = useStop();
  if (!s && !letGoAt) return null;
  return (
    <section className="card" style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", borderColor: "var(--amber)" }} aria-label="When to stop">
      <div style={{ flex: "1 1 320px", minWidth: 0 }}>
        <h2>{letGoAt ? `Let go on ${new Date(letGoAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : s!.advice === "let_go" ? "Time to stop" : "Try someone else"}</h2>
        <div style={{ fontSize: 14, marginTop: 4 }}>{letGoAt ? "It\u2019s out of your moves and your forecast. Close it in your CRM when you\u2019re sure. If the buyer does something, it comes back to Today." : s!.line}</div>
      </div>
      {canAct && (letGoAt ? <button className="btn" disabled={stop.isPending} onClick={() => stop.mutate({ id: dealId, what: "pick_up" })}>Pick it back up</button>
        : s!.advice === "let_go" && <button className="btn primary" disabled={stop.isPending} onClick={() => stop.mutate({ id: dealId, what: "let_go" })}>Let it go</button>)}
      {stop.error && <div className="error">{(stop.error as Error).message}</div>}
    </section>
  );
}

/** On the Monday review: clean stops this week, said as the good result they are. */
export function TeamStops() {
  const q = useQuery({ queryKey: ["stops", "team"], queryFn: () => api<Stops>("/stops?scope=team") });
  if (!q.data) return null;
  const { ask, stopped } = q.data, go = ask.filter((d) => d.advice === "let_go");
  if (!go.length && !stopped.length) return null;
  const names = (xs: Row[]) => xs.slice(0, 4).map((d) => `${d.name} (${d.owner.split(" ")[0]})`).join(", ") + (xs.length > 4 ? ` and ${xs.length - 4} more` : "");
  return (
    <div className="card" style={{ fontSize: 14, display: "flex", flexDirection: "column", gap: 6 }}>
      {stopped.length > 0 && <div><b>{stopped.length} clean {stopped.length === 1 ? "stop" : "stops"} this week:</b> {names(stopped)}. That time goes to deals whose buyers are working on them.</div>}
      {go.length > 0 && <div><b>Time to let go:</b> {names(go)}. Five or more tries and nothing back.</div>}
    </div>
  );
}
