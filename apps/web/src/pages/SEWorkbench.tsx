import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, dateLabel, moneyK, type TechItem, type WorkbenchData } from "../api";
import { AllMoney, type MoneyBar } from "../components/TodayParts";
import { Skeleton } from "../components/ui";

const KIND: Record<string, string> = { demo: "Demo", security: "Security review", integration: "Integration", poc: "Proof of value", rfp: "RFP", other: "Other" };
const CAT: Record<string, string> = { commit: "Commit", best_case: "Best case", pipeline: "Pipeline", omit: "Omit", closed: "Closed" };

/** The deals an SE supports, by how far the technical win has come. */
function techBars(wins: WorkbenchData["wins"], all: WorkbenchData["supported"]): MoneyBar[] {
  // Deals with nothing on their technical list yet still count in the total, so they get a bar too.
  const rest = { amount: Math.max(0, all.pipeline - wins.reduce((a, w) => a + w.amount, 0)), count: Math.max(0, all.deals - wins.length) };
  const at = (w: WorkbenchData["wins"][number]) => (w.atRisk ? "risk" : w.total && w.verified === w.total ? "won" : w.verified ? "part" : "none");
  return [{ key: "rest", name: "Nothing listed yet", ...rest, of: `${rest.count} deal${rest.count === 1 ? "" : "s"}` }, ...([["none", "Not proven yet"], ["part", "Partly proven"], ["won", "Technical win"], ["risk", "At risk"]] as const).map(([key, name]): MoneyBar => {
    const list = wins.filter((w) => at(w) === key).sort((a, b) => b.amount - a.amount);
    return { key, name, risk: key === "risk", amount: list.reduce((a, w) => a + w.amount, 0), count: list.length, of: `${list.length} deal${list.length === 1 ? "" : "s"}`, list: list.map((w) => ({ id: w.dealId, name: w.name, amount: w.amount, to: `/deals/${w.dealId}` })) };
  })];
}

/** The solutions engineer's home: requests by dollars at stake, the technical win on each deal, and demo prep. */
export function SEWorkbench() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const seId = params.get("se") ?? "";
  const q = useQuery({ queryKey: ["se", seId], queryFn: () => api<WorkbenchData>(`/se/workbench${seId ? `?se=${encodeURIComponent(seId)}` : ""}`) });
  const pick = (id: string) => { setDealIx(0); setParams(id ? { se: id } : {}); };
  const take = useMutation({ mutationFn: (rid: string) => api(`/se/requests/${rid}/take`, { method: "POST" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["se"] }) });
  const mark = useMutation({ mutationFn: ({ item, status, detail }: { item: TechItem; status: TechItem["status"]; detail?: string }) =>
    api(`/se/tech-win/${item.id}`, { method: "PATCH", body: JSON.stringify({ status, detail }) }), onSuccess: () => qc.invalidateQueries({ queryKey: ["se"] }) });
  const done = useMutation({ mutationFn: (rid: string) => api(`/se/requests/${rid}/done`, { method: "POST", body: JSON.stringify({}) }), onSuccess: () => qc.invalidateQueries({ queryKey: ["se"] }) });
  const debrief = useMutation({ mutationFn: ({ pid, outcome, note }: { pid: string; outcome: string; note?: string }) =>
    api(`/se/demo-preps/${pid}/debrief`, { method: "POST", body: JSON.stringify({ outcome, note }) }), onSuccess: () => qc.invalidateQueries({ queryKey: ["se"] }) });
  const [dealIx, setDealIx] = useState(0);
  const [pending, setPending] = useState<{ outcome: "concern" | "objection"; note: string } | null>(null);
  const [tab, setTab] = useState<"prep" | "story">("prep");
  const [verifying, setVerifying] = useState<{ item: TechItem; text: string } | null>(null);
  if (q.isLoading) return <><Skeleton height={120} /><Skeleton height={400} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const w = q.data;
  const win = w.wins[Math.min(dealIx, Math.max(0, w.wins.length - 1))];
  const prep = w.preps.find((p) => p.upcoming) ?? w.preps[0];
  const first = w.viewing?.name.split(" ")[0];
  const self = w.canAct;
  const hour = new Date().getHours();
  const greet = hour < 12 ? "Morning" : hour < 17 ? "Afternoon" : "Evening";
  const status = w.supported.deals === 0 ? (w.viewing ? "No deals assigned yet." : "No deals with an SE yet.")
    : `${w.atRisk.length ? `${w.atRisk.length === 1 ? "One technical win is" : `${w.atRisk.length} technical wins are`} at risk` : "Every forecast deal has its technical win"}${prep ? `, and the ${prep.meeting_at ? new Date(prep.meeting_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) + " " : "next "}demo is prepped` : ""}.`;
  const yours = w.viewing ? w.requests.filter((r) => r.mine) : [];
  const queue = w.viewing ? w.requests.filter((r) => !r.mine) : w.requests;
  const open = w.requests.filter((r) => r.status === "open").length;
  const row = (r: WorkbenchData["requests"][number]) => (
    <tr key={r.id}>
      <td><Link to={`/deals/${r.deal_id}`} style={{ fontWeight: 600 }}>{r.dealName}</Link><div className="note">{r.owner}</div></td>
      <td>{r.ask}<div className="note">{KIND[r.kind]}</div></td>
      <td style={{ fontWeight: 600 }}>{moneyK(r.amount)}</td>
      <td><span className={`pill ${r.repCategory ?? "pipeline"}`}>{CAT[r.repCategory ?? "pipeline"]}</span></td>
      <td>{dateLabel(r.due_date)}</td>
      <td>{r.status === "open" ? (self ? <button className="btn primary" disabled={take.isPending} onClick={() => take.mutate(r.id)}>Take it</button> : <span className="note">Unassigned</span>)
        : r.mine && self ? <button className="btn" disabled={done.isPending} onClick={() => done.mutate(r.id)}>Mark done</button>
        : <span className="note">{r.mine ? "In hand" : `Taken by ${r.assigned_name}`}</span>}</td>
    </tr>
  );
  const head = <thead><tr><th>Deal</th><th>Ask</th><th>Value</th><th>Forecast</th><th>Due</th><th /></tr></thead>;
  return (
    <>
      {w.ses && (
        <div className="seg" role="tablist" aria-label="Whose workbench" style={{ alignSelf: "flex-start", flexWrap: "wrap" }}>
          <button role="tab" aria-selected={!w.viewing} onClick={() => pick("")}>Whole team</button>
          {w.ses.map((x) => <button key={x.id} role="tab" aria-selected={w.viewing?.id === x.id} onClick={() => pick(x.id)}>{x.name}</button>)}
        </div>
      )}
      <AllMoney label="Deals by technical win" eyebrow={`${self ? `${greet}, ${first}. Deals you support` : w.viewing ? `Deals ${first} supports` : "Deals your SEs support"}, by technical win`} title={`${moneyK(w.supported.pipeline)} open across ${w.supported.deals} deal${w.supported.deals === 1 ? "" : "s"}`} bars={techBars(w.wins, w.supported)} />
      <h2 className="big2">{status}</h2>
      <div className="grid3">
        <div className="card"><div className="lbl">Technical wins at risk</div><div className="big" style={{ color: w.atRisk.length ? "var(--red)" : "var(--green)" }}>{w.atRisk.length}</div><div className="note">{w.atRisk.map((a) => a.name).join(", ") || "None"}{w.atRisk.length ? `, ${moneyK(w.atRisk.reduce((a, x) => a + x.amount, 0))}` : ""}</div></div>
        <div className="card"><div className="lbl">Time on forecast deals</div><div className="big">{w.focus === null ? "—" : `${w.focus}%`}</div><div className="note">of open requests are on Commit or Best case deals</div></div>
        <div className="card"><div className="lbl">Demo to next stage</div><div className="big">{w.demoToNext ? `${Math.round((w.demoToNext.moved / w.demoToNext.total) * 100)}%` : "—"}</div><div className="note">{w.demoToNext ? `${w.demoToNext.moved} of ${w.demoToNext.total} deals moved on after the demo` : "No finished demos yet"}</div>{w.teamDemoRate !== null && w.ses && w.ses.length > 1 && <div className="note" style={{ fontWeight: 600 }}>team rate {w.teamDemoRate}%</div>}</div>
      </div>

      {w.viewing && (
        <section className="card" style={{ overflowX: "auto" }}>
          <div className="card-head"><h2>{self ? "Your work" : `${first}'s work`}</h2><span className="note">{yours.length} in hand · sorted by dollars at stake</span></div>
          {yours.length === 0 ? <div className="empty">{self ? "Nothing in hand. Take a request below." : `${first} has nothing in hand.`}</div> : <table>{head}<tbody>{yours.map(row)}</tbody></table>}
          {done.error && <div className="error">{(done.error as Error).message}</div>}
        </section>
      )}
      <section className="card" style={{ overflowX: "auto" }}>
        <div className="card-head"><h2>{w.viewing ? "Open requests on these deals" : "Request queue"}</h2><span className="note">{open} open · sorted by dollars at stake, then due date</span></div>
        {queue.length === 0 ? <div className="empty">No open requests. Reps send them from a deal with <b>Ask an SE</b>; they land here sorted by deal value.</div> : <table>{head}<tbody>{queue.map(row)}</tbody></table>}
        {take.error && <div className="error">{(take.error as Error).message}</div>}
      </section>

      {!w.viewing && w.load && w.load.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>SE load</h2><span className="note">Requests in hand, and finished in the last 30 days</span></div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 12 }}>
            {w.load.map((l) => <button key={l.id} className="tile" style={{ textAlign: "left", cursor: "pointer", font: "inherit" }} onClick={() => pick(l.id)}><b>{l.name}</b><div className="note">{l.taken} in hand · {l.done} finished · open their workbench →</div></button>)}
          </div>
        </section>
      )}

      <div className="row" style={{ alignItems: "flex-start" }}>
        {!win && (
          <section className="card" style={{ flex: "1 1 380px", minWidth: 0, display: "flex", flexDirection: "column", gap: 10 }}>
            <h2>Technical win</h2>
            <div className="note">No deal has a technical win checklist yet. Open a deal you're on and click <b>Start the technical win</b>: decision maker, integration, success criteria, security and proof of value. Only the buyer's words or actions verify an item.</div>
            <Link to="/deals" className="btn" style={{ alignSelf: "flex-start" }}>Open deals</Link>
          </section>
        )}
        {!prep && (
          <section className="card" style={{ flex: "999 1 520px", minWidth: 0, display: "flex", flexDirection: "column", gap: 10 }}>
            <h2>Demo prep</h2>
            <div className="note">No demo is prepped yet. Demo prep is built from the deal's discovery calls: what to show, what to prove, what to skip, and the question to close with. After the demo, a 3-tap debrief records what landed.</div>
          </section>
        )}
        {win && (
          <section className="card" style={{ flex: "1 1 380px", minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="card-head" style={{ marginBottom: 0 }}>
              <h2>Technical win</h2>
              <select aria-label="Deal" value={dealIx} onChange={(e) => setDealIx(Number(e.target.value))}>{w.wins.map((x, i) => <option key={x.dealId} value={i}>{x.name}</option>)}</select>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}><span className="note">Sits next to the proof score in the deal room</span><span style={{ fontFamily: "var(--display)", fontSize: 24, fontWeight: 700 }}>{win.verified} / {win.total}</span></div>
            {win.items.map((it) => (
              <div key={it.id} className="tile" style={{ display: "flex", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
                <span className={`pill ${it.status}`}>{it.status === "verified" ? "Confirmed" : it.status === "claimed" ? "To confirm" : "Missing"}</span>
                <div style={{ flex: "1 1 200px", minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 600 }}>{it.label}</div><div className="note">{it.detail}</div></div>
                {it.status !== "verified" && <button className="btn" onClick={() => setVerifying({ item: it, text: "" })}>Buyer confirmed</button>}
              </div>
            ))}
            {verifying && (
              <div className="tile" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <label className="field">What did the buyer say or do, and where?<textarea rows={2} value={verifying.text} onChange={(e) => setVerifying({ ...verifying, text: e.target.value })} placeholder={'e.g. "We agree on these criteria" (Priya, email Dec 20)'} /></label>
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="btn primary" disabled={!verifying.text.trim() || mark.isPending} onClick={() => { mark.mutate({ item: verifying.item, status: "verified", detail: verifying.text.trim() }); setVerifying(null); }}>Mark verified</button>
                  <button className="btn" onClick={() => setVerifying(null)}>Cancel</button>
                </div>
              </div>
            )}
            {win.atRisk && <div className="error" style={{ fontWeight: 500 }}>{win.owner.split(" ")[0]} calls this {CAT[win.repCategory ?? "pipeline"]}. Without buyer-agreed success criteria, the technical win isn't proven.</div>}
          </section>
        )}
        {prep && (
          <section className="card" style={{ flex: "999 1 520px", minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="card-head" style={{ marginBottom: 0 }}>
              <h2>{prep.title}{prep.meeting_at ? ` · ${new Date(prep.meeting_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` : ""}</h2>
              <div className="seg" role="tablist"><button role="tab" aria-selected={tab === "prep"} onClick={() => setTab("prep")}>Demo prep</button><button role="tab" aria-selected={tab === "story"} onClick={() => setTab("story")}>Technical story</button></div>
            </div>
            {tab === "prep" ? (
              <>
                <div className="note">Built from discovery calls: their words, then what to do about them.</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                  {prep.items.map((i) => (
                    <div key={i.title} className="tile" style={{ background: i.kind === "show" ? "#f0fdfa" : i.kind === "prove" ? "#f4f7fb" : "#f8fafc", borderColor: i.kind === "show" ? "#99f6e4" : i.kind === "prove" ? "#afc5e0" : "var(--line)" }}>
                      <div className="lbl" style={{ color: i.kind === "show" ? "var(--green)" : i.kind === "prove" ? "var(--accent)" : "var(--muted)" }}>{i.kind}</div>
                      <div style={{ fontSize: 14, fontWeight: 600, margin: "6px 0" }}>{i.title}</div><div className="note">{i.why}</div>
                    </div>
                  ))}
                </div>
                {prep.closing_question && <div className="tile" style={{ fontSize: 14 }}><b>Close the demo with:</b> &ldquo;{prep.closing_question}&rdquo;</div>}
                <div style={{ borderTop: "1px solid var(--line)", paddingTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                  <b style={{ fontSize: 14 }}>After the demo: 3-tap debrief</b>
                  {prep.debrief_outcome ? (
                    <span className={`pill ${prep.debrief_outcome === "landed" ? "verified" : prep.debrief_outcome === "concern" ? "claimed" : "at_risk"}`} style={{ alignSelf: "flex-start" }}>
                      {prep.debrief_outcome === "landed" ? "It landed" : prep.debrief_outcome === "concern" ? "New concern raised" : "Technical objection open"}{prep.debrief_note ? `: ${prep.debrief_note}` : ""}
                    </span>
                  ) : (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button className="btn" disabled={debrief.isPending} onClick={() => debrief.mutate({ pid: prep.id, outcome: "landed" })}>It landed</button>
                      <button className="btn" onClick={() => setPending({ outcome: "concern", note: "" })}>New concern</button>
                      <button className="btn" onClick={() => setPending({ outcome: "objection", note: "" })}>Technical objection open</button>
                    </div>
                  )}
                  {pending && !prep.debrief_outcome && (
                    <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                      <label className="field" style={{ flex: "1 1 260px" }}>{pending.outcome === "concern" ? "What's the concern?" : "What's the objection?"}
                        <input value={pending.note} onChange={(e) => setPending({ ...pending, note: e.target.value })} /></label>
                      <button className="btn primary" disabled={!pending.note.trim() || debrief.isPending} onClick={() => { debrief.mutate({ pid: prep.id, outcome: pending.outcome, note: pending.note.trim() }); setPending(null); }}>Save</button>
                      <button className="btn" onClick={() => setPending(null)}>Cancel</button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table>
                  <thead><tr><th>Their words</th><th>Capability</th><th>Proof</th><th>Demo moment</th></tr></thead>
                  <tbody>{prep.story.map((s, i) => (
                    <tr key={i}><td>&ldquo;{s.words}&rdquo; <span className="note">{s.who}</span></td><td>{s.capability}</td><td>{s.proof}</td><td>{s.moment}</td></tr>
                  ))}</tbody>
                </table>
                <div className="note" style={{ marginTop: 8 }}>The story feeds the proposal's solution section and the handoff to customer success.</div>
              </div>
            )}
          </section>
        )}
      </div>
    </>
  );
}
