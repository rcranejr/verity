import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ClassificationQueue, type EngineData } from "../api";
import { Skeleton } from "../components/ui";

const LAYER: Record<string, [string, string]> = { base: ["#f1f5f9", "#64748b"], yours: ["#eef3f9", "#0f2a4a"] };
const ST: Record<string, { name: string; bg: string; fg: string }> = {
  confirmed: { name: "Confirmed", bg: "#ccfbf1", fg: "#0f766e" }, expected: { name: "Expected", bg: "#eef3f9", fg: "#0f2a4a" },
  unknown: { name: "Unknown", bg: "#fef3c7", fg: "#92400e" }, different: { name: "Different here", bg: "#fee2e2", fg: "#b91c1c" },
};
const KIND: Record<string, string> = { role: "Buying group", buying: "How they buy", step: "Deal step", calendar: "Calendar", trigger: "Trigger", measure: "Measure", proof: "Proof", objection: "Objection" };
const USES: [string, string][] = [["all", "All"], ["missing", "What’s missing"], ["sprint", "Signal Sprint"], ["forecast", "Forecast"], ["today", "Today"], ["proposal", "Proposals"]];
const USE_NAME = Object.fromEntries(USES);

/** How Selverity sees one account: where it sits, what it inherits, what's confirmed, and what that changes. Plus the accounts that need a human call. */
export function PersonalityEngine() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [use, setUse] = useState("all");
  const queue = useQuery({ queryKey: ["class-queue"], queryFn: () => api<ClassificationQueue>("/admin/classification-queue") });
  const accounts = useQuery({ queryKey: ["accounts-for-engine"], queryFn: () => api<{ accounts: { id: string; name: string }[] }>("/home/accounts?scope=all") });
  const firstId = id ?? accounts.data?.accounts.find((a) => a.name === "Ridgeline Logistics")?.id ?? accounts.data?.accounts[0]?.id;
  const q = useQuery({ queryKey: ["engine", firstId], queryFn: () => api<EngineData>(`/admin/personality/${firstId}`), enabled: !!firstId });
  const place = useMutation({
    mutationFn: (b: { accountId: string; nodeId: string }) => api(`/accounts/${b.accountId}/classification`, { method: "POST", body: JSON.stringify({ nodeId: b.nodeId }) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["class-queue"] }); qc.invalidateQueries({ queryKey: ["engine"] }); },
  });
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  if (q.isLoading || !firstId) return <><Skeleton height={140} /><Skeleton height={400} /></>;
  if (!q.data) return <div className="error">{"Nothing to show"}</div>;
  const d = q.data;
  const seg = (on: boolean) => ({ background: on ? "#fff" : "transparent", color: on ? "var(--ink)" : "var(--muted)", boxShadow: on ? "0 1px 2px rgba(0,0,0,.08)" : "none" });
  const rows = d.traits.filter((t) => use === "all" || t.uses.includes(use));
  const b = d.benchmarks;
  const stages = [
    { n: 1, name: "Classify", color: "#0f2a4a", big: d.node?.name ?? "Not placed", text: d.classification ? `${d.classification.confirmed_by ? "Confirmed by a person" : `${d.classification.confidence}% sure`}, from ${d.classification.clues.length} clue${d.classification.clues.length === 1 ? "" : "s"}: CRM industry, name, website and the plan.` : "" },
    { n: 2, name: "Inherit", color: "#2dd4bf", big: `${d.inherited.total} traits`, text: d.inherited.byLevel.map((l) => `${l.n} from ${l.name}`).join(", ") + (d.inherited.yours ? `, ${d.inherited.yours} your team added` : "") },
    { n: 3, name: "Resolve", color: "#0d9488", big: `${d.states.confirmed ?? 0} confirmed`, text: `${d.states.expected ?? 0} expected, ${d.states.unknown ?? 0} unknown, ${d.states.different ?? 0} different here. Only buyer evidence confirms a trait.` },
    { n: 4, name: "Apply", color: "#d97706", big: `${d.moves.length + d.warnings.length + d.traits.filter((t) => t.kind === "trigger").length} changes`,
      text: `${d.moves.length} move${d.moves.length === 1 ? "" : "s"} in What’s missing, ${d.warnings.length} warning${d.warnings.length === 1 ? "" : "s"}, signal ranking and proposal measures.` },
  ];
  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb"><Link to="/admin/verticals">Vertical Studio</Link> / how Selverity sees an account</div>
          <h1>{d.node ? `${d.account.name} is a ${d.node.name.toLowerCase()}. Here’s what that changes.` : `Selverity can’t place ${d.account.name} yet.`}</h1>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <label className="note" htmlFor="acct">Account</label>
          <select id="acct" value={firstId} onChange={(e) => nav(`/admin/personality/${e.target.value}`)} style={{ font: "inherit", fontSize: 14, padding: "8px 10px", borderRadius: 9, border: "1px solid #cbd5e1" }}>
            {(accounts.data?.accounts ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <Link to={`/accounts/${firstId}/plan`} className="btn">Open the account</Link>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
        {stages.map((s) => (
          <div key={s.n} className="card" style={{ borderTop: `4px solid ${s.color}`, display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}><span style={{ width: 24, height: 24, borderRadius: 999, background: s.color, color: "#fff", fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center" }}>{s.n}</span><b>{s.name}</b></div>
            <div style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 22 }}>{s.big}</div>
            <div className="note">{s.text}</div>
          </div>
        ))}
      </div>

      <div className="row" style={{ alignItems: "flex-start" }}>
        <section className="card" style={{ flex: "1 1 320px", maxWidth: 420, display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="card-head" style={{ marginBottom: 0 }}><h2>Why {d.node ? `a ${d.node.name.toLowerCase()}` : "not placed"}</h2>
            {d.classification && <span className="pill" style={{ background: d.classification.confidence >= 70 ? "#ccfbf1" : "#fef3c7", color: d.classification.confidence >= 70 ? "#0f766e" : "#92400e" }}>{d.classification.confirmed_by ? "Confirmed" : `${d.classification.confidence}% sure`}</span>}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", fontSize: 13 }}>
            {d.chain.map((c, i) => <span key={c.id} style={{ display: "flex", gap: 6, alignItems: "center" }}>{i > 0 && "›"}<span className="pill" style={{ background: i === d.chain.length - 1 ? "#eef3f9" : "#f1f5f9", color: i === d.chain.length - 1 ? "#0f2a4a" : "#64748b" }}>{c.name}</span></span>)}
          </div>
          {[["CRM industry", d.account.industry], ["Employees", d.account.employees?.toLocaleString() ?? null], ["Size", d.account.size_value?.toLocaleString() ?? null], ["Website", d.account.website]]
            .filter(([, v]) => v).map(([k, v]) => <div key={k} style={{ display: "grid", gridTemplateColumns: "110px 1fr", gap: 8, fontSize: 13, borderTop: "1px solid var(--line)", paddingTop: 7 }}><span className="note">{k}</span><span>{v}</span></div>)}
          {(d.classification?.clues ?? []).map((c, i) => <div key={i} style={{ display: "grid", gridTemplateColumns: "110px 1fr", gap: 8, fontSize: 13, borderTop: "1px solid var(--line)", paddingTop: 7 }}><span className="note">{c.src}</span><span>{c.text}</span></div>)}
          {!!d.classification?.options.length && !d.classification.confirmed_by && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}><span className="note">Not right?</span>
              {d.classification.options.filter((o) => o.nodeId !== d.node?.id).map((o) => <button key={o.nodeId} className="btn" style={{ padding: "4px 9px", fontSize: 12 }} disabled={place.isPending} onClick={() => place.mutate({ accountId: firstId, nodeId: o.nodeId })}>{o.name}</button>)}
            </div>
          )}
        </section>

        <section className="card" style={{ flex: "999 1 560px", minWidth: 0, overflowX: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="card-head" style={{ marginBottom: 0, flexWrap: "wrap", gap: 8 }}><h2>Traits, expected vs. evidenced</h2>
            <div className="seg" role="tablist" aria-label="Used by">{USES.map(([k, l]) => <button key={k} role="tab" aria-selected={use === k} onClick={() => setUse(k)} style={seg(use === k)}>{l}</button>)}</div></div>
          <table style={{ minWidth: 640 }}>
            <thead><tr><th>Trait</th><th>From</th><th>Strength</th><th>At {d.account.name.split(" ")[0]}</th><th>Used by</th></tr></thead>
            <tbody>{rows.map((t) => (
              <tr key={t.id}>
                <td><div className="lbl" style={{ fontSize: 10.5 }}>{KIND[t.kind] ?? t.kind}</div><b style={{ fontSize: 14 }}>{t.text}</b></td>
                <td><span className="pill" style={{ background: LAYER[t.origin]?.[0], color: LAYER[t.origin]?.[1] }}>{t.origin === "yours" ? "Your team’s" : t.fromNode}</span></td>
                <td style={{ fontSize: 13 }}>{t.strength === "always" ? "Always" : t.strength === "usual" ? "Usual" : "Sometimes"}{t.minSize ? `, ${t.minSize}+` : ""}</td>
                <td><span className="pill" style={{ background: ST[t.state]!.bg, color: ST[t.state]!.fg }}>{ST[t.state]!.name}</span><div className="note" style={{ fontSize: 12, marginTop: 3 }}>{t.evidence}</div></td>
                <td style={{ fontSize: 13, color: "var(--accent-ink)", fontWeight: 600 }}>{t.uses.map((u) => USE_NAME[u]).join(", ")}</td>
              </tr>
            ))}</tbody>
          </table>
        </section>
      </div>

      <div className="row" style={{ alignItems: "flex-start" }}>
        <section className="card" style={{ flex: "1 1 420px", display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="card-head" style={{ marginBottom: 0 }}><h2>Benchmarks{d.node ? ` · ${d.node.name.toLowerCase()}s` : ""}</h2>
            {b && <span className="pill" style={{ background: b.source === "yours" ? "#ccfbf1" : "#f1f5f9", color: b.source === "yours" ? "#0f766e" : "#64748b" }}>{b.source === "yours" ? "Your closed deals" : "Selverity research"}</span>}</div>
          {b ? (
            <>
              <div className="note">{b.note}</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10 }}>
                {[
                  ["Typical cycle", Array.isArray(b.cycleMonths) ? `${b.cycleMonths[0]}–${b.cycleMonths[1]} mo` : b.cycleMonths !== null ? `${b.cycleMonths} mo` : "—"],
                  ["Buying group", d.norms.groupSize ? `${d.norms.groupSize[0]}–${d.norms.groupSize[1]} people` : "—"],
                  ["Pilot", b.pilotShare !== null ? `${b.pilotShare}% of wins` : d.norms.pilot ? d.norms.pilot.replace(/^./, (c) => c.toUpperCase()) : "—"],
                  ["Win rate", b.winRate !== null ? `${b.winRate}%` : `${b.closed} closed`],
                ].map(([k, v]) => <div key={k} className="tile"><div className="lbl">{k}</div><div style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 22, marginTop: 4 }}>{v}</div></div>)}
              </div>
              {d.norms.note && <div className="note">{d.norms.note}</div>}
            </>
          ) : <div className="note">Place the account in a vertical to see benchmarks.</div>}
          {d.warnings.map((w, i) => <div key={i} style={{ background: "#fffbeb", borderRadius: 10, padding: "10px 12px", fontSize: 14, lineHeight: 1.45 }}><b>What Selverity tells the rep:</b> {w.text}</div>)}
        </section>

        <section className="card" style={{ flex: "1 1 360px", maxWidth: 560, display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="card-head" style={{ marginBottom: 0 }}><h2>Needs a human call</h2><span className="note">Under 70% sure</span></div>
          {queue.isLoading ? <div className="note">Checking every account…</div> : (queue.data?.accounts.length ?? 0) === 0 ? <div className="note">Every account is placed with confidence.</div> : queue.data!.accounts.map((a) => (
            <div key={a.id} style={{ borderTop: "1px solid var(--line)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><Link to={`/admin/personality/${a.id}`} style={{ fontWeight: 600 }}>{a.name}</Link><span className="note" style={{ fontSize: 12 }}>{a.owner ?? ""}</span></div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {a.options.map((o) => <button key={o.nodeId} className="btn" style={{ padding: "5px 10px", fontSize: 13 }} disabled={place.isPending} onClick={() => place.mutate({ accountId: a.id, nodeId: o.nodeId })}>{o.name} · {o.confidence}%</button>)}
              </div>
            </div>
          ))}
        </section>
      </div>
    </>
  );
}
