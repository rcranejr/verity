import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QUESTIONS, type GateDef, type Requirement } from "@verity/core";
import { api, ApiError, money } from "../api";
import { Icon, Skeleton, shortDate } from "../components/ui";

interface Template { key: string; label: string; description: string; gates: GateDef[] }
interface State {
  ontologyVersion: string; gates: GateDef[]; live: GateDef[]; canEdit: boolean; coreRules: string[];
  journey: { kind: "default" | "custom"; version: number | null; basedOn: string; problems: string[] };
  templates: Template[]; history: { version: number; basedOn: string; note: string; savedAt: string; savedBy: string | null; gates: number }[];
}
interface Move { id: string; name: string; amount: number; from: string; to: string; direction: "back" | "forward" | "renamed" }
interface Preview { problems: string[]; impact: { moves: Move[]; back: number; forward: number; unchanged: number } | null }

const QLABEL = Object.fromEntries(QUESTIONS.map((q) => [q.key, q.label])) as Record<string, string>;
const FACTS: Record<string, string> = { buyerEvidence: "The buyer met with us", proposalSent: "Proposal sent to the buyer" };
type Cond = { kind: "verified" | "verified_or_claimed"; question: string } | { kind: "fact"; fact: string };

/** A requirement as a flat list of conditions that must all hold; null when it uses "one of", shown read-only here. */
function toConds(r: Requirement): Cond[] | null {
  if (r.kind === "always") return [];
  if (r.kind === "all") { const p = r.of.map(toConds); return p.some((x) => x === null) ? null : (p.flat() as Cond[]); }
  if (r.kind === "any") return null;
  return [r as Cond];
}
const fromConds = (c: Cond[]): Requirement => (c.length === 1 ? (c[0] as Requirement) : { kind: "all", of: c as Requirement[] });
const reqText = (r: Requirement): string => {
  switch (r.kind) {
    case "always": return "Always cleared";
    case "verified": return `${QLABEL[r.question]}: verified by the buyer`;
    case "verified_or_claimed": return `${QLABEL[r.question]}: at least claimed`;
    case "fact": return r.fact === "isWon" ? "The deal is won" : FACTS[r.fact] ?? r.fact;
    case "all": return r.of.map(reqText).join(" + ");
    case "any": return `One of: ${r.of.map(reqText).join(" / ")}`;
  }
};
const ROLE: Record<string, string> = { start: "Start", close_plan: "Close plan", won: "Won" };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The customer's own buyer journey: start from a Verity template, rename, redefine, add, remove and reorder gates.
 * Verity's core rules keep every gate grounded in buyer evidence, and a preview shows which deals would move first.
 */
export function Journey() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["journey"], queryFn: () => api<State>("/journey") });
  const [gates, setGates] = useState<GateDef[] | null>(null);
  const [basedOn, setBasedOn] = useState("default");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => { if (q.data && !gates) { setGates(structuredClone(q.data.gates)); setBasedOn(q.data.journey.basedOn); } }, [q.data, gates]);

  const check = useMutation({
    mutationFn: (g: GateDef[]) => api<Preview>("/journey/preview", { method: "POST", body: JSON.stringify({ gates: g, basedOn }) }),
    onSuccess: setPreview,
  });
  const save = useMutation({
    mutationFn: () => api<{ version: number; impact: { back: number; forward: number } }>("/journey", { method: "PUT", body: JSON.stringify({ gates, basedOn, note }) }),
    onSuccess: (r) => {
      setSaved(`Saved as version ${r.version}. It's live now${r.impact.back + r.impact.forward ? `: ${r.impact.back} deal${r.impact.back === 1 ? "" : "s"} moved back, ${r.impact.forward} forward` : ""}.`);
      setPreview(null); setNote(""); setGates(null);
      qc.invalidateQueries({ queryKey: ["journey"] }); qc.invalidateQueries({ queryKey: ["deal"] }); qc.invalidateQueries({ queryKey: ["home"] });
    },
  });

  // Check changes as they're made, so problems and moving deals show up while editing.
  const changed = !!(q.data && gates && !same(gates, q.data.live));
  useEffect(() => {
    if (!q.data?.canEdit || !gates || !changed) { setPreview(null); return; }
    const t = setTimeout(() => check.mutate(gates), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gates, changed, q.data?.canEdit]);

  if (q.isLoading || !gates) return <><Skeleton height={80} /><Skeleton height={400} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Couldn't load the journey"}</div>;
  const d = q.data;
  const editing = d.canEdit;
  const edit = (f: (g: GateDef[]) => void) => { setSaved(null); setGates((g) => { const n = structuredClone(g!); f(n); return n; }); };
  const setReq = (i: number, c: Cond[]) => edit((g) => { g[i]!.requires = fromConds(c); });
  const applyTemplate = (key: string) => { const t = d.templates.find((x) => x.key === key); if (!t) return; setBasedOn(key); setSaved(null); setGates(structuredClone(t.gates)); };
  const problems = preview?.problems ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">Admin</div>
          <h1>Buyer journey</h1>
          <div className="note">Your gates, your names, your definitions. Verity's core rules keep every gate grounded in what the buyer actually said or did.</div>
        </div>
      </div>

      {d.journey.problems.length > 0 && <div className="error">Your saved journey no longer follows Verity's core rules, so the Verity standard journey is running until it's fixed: {d.journey.problems.join(" ")}</div>}
      {saved && <div className="okmsg" role="status"><Icon name="check" size={14} /> {saved}</div>}

      <div className="row">
        <div className="col" style={{ flex: "999 1 560px", minWidth: 0 }}>
          <section className="card">
            <div className="card-head">
              <h2>{d.journey.kind === "custom" ? `Your journey, version ${d.journey.version}` : "You're on the Verity standard journey"}</h2>
              {editing && (
                <label className="note" style={{ display: "flex", gap: 8, alignItems: "center" }}>Start from
                  <select aria-label="Start from a template" value="" onChange={(e) => applyTemplate(e.target.value)}>
                    <option value="">a template…</option>
                    {d.templates.map((t) => <option key={t.key} value={t.key}>{t.label} ({t.gates.length} gates)</option>)}
                  </select>
                </label>
              )}
            </div>
            <ol className="jgates">
              {gates.map((g, i) => {
                const conds = toConds(g.requires);
                const middle = i > 0 && i < gates.length - 1;
                return (
                  <li key={g.key} className={g.role ? `role-${g.role}` : ""}>
                    <div className="jnum">{i + 1}</div>
                    <div className="jbody">
                      {editing ? (
                        <>
                          <div className="jtitle">
                            <input aria-label={`Gate ${i + 1} name`} value={g.label} maxLength={40} onChange={(e) => edit((x) => { x[i]!.label = e.target.value; })} />
                            {g.role && <span className="pill commit">{ROLE[g.role]}</span>}
                          </div>
                          <input aria-label={`Gate ${i + 1} description`} placeholder="What it means, in your words" value={g.meaning} maxLength={200} onChange={(e) => edit((x) => { x[i]!.meaning = e.target.value; })} />
                          {g.role === "start" ? <div className="note">Every deal starts here.</div> : g.role === "won" ? <div className="note">Cleared when the deal is won.</div>
                            : conds === null ? <div className="note">{reqText(g.requires)}</div> : (
                            <div className="jconds">
                              <span className="note">Cleared when</span>
                              {conds.map((c, j) => (
                                <span key={j} className="jcond">
                                  {c.kind === "fact" ? FACTS[c.fact] : (
                                    <>
                                      <select aria-label="Question" value={c.question} onChange={(e) => setReq(i, conds.map((x, k) => (k === j ? { ...(x as { kind: "verified"; question: string }), question: e.target.value } : x)))}>
                                        {QUESTIONS.map((qq) => <option key={qq.key} value={qq.key}>{qq.label}</option>)}
                                      </select>
                                      <select aria-label="How sure" value={c.kind} onChange={(e) => setReq(i, conds.map((x, k) => (k === j ? { ...(x as { question: string }), kind: e.target.value as "verified" } : x)))}>
                                        <option value="verified">verified by the buyer</option><option value="verified_or_claimed">at least claimed</option>
                                      </select>
                                    </>
                                  )}
                                  {conds.length > 1 && <button className="x" aria-label="Remove condition" onClick={() => setReq(i, conds.filter((_, k) => k !== j))}>×</button>}
                                </span>
                              ))}
                              <select aria-label="Add a condition" value="" onChange={(e) => { const v = e.target.value; if (!v) return;
                                setReq(i, [...conds, v.startsWith("fact:") ? { kind: "fact", fact: v.slice(5) } : { kind: "verified", question: v }]); }}>
                                <option value="">+ and…</option>
                                {QUESTIONS.map((qq) => <option key={qq.key} value={qq.key}>{qq.label}</option>)}
                                {Object.entries(FACTS).map(([k, l]) => <option key={k} value={`fact:${k}`}>{l}</option>)}
                              </select>
                            </div>
                          )}
                          <div className="jctl">
                            {middle && <label><input type="checkbox" checked={g.role === "close_plan"} onChange={(e) => edit((x) => { x.forEach((y) => { if (y.role === "close_plan") delete y.role; }); if (e.target.checked) x[i]!.role = "close_plan"; })} /> Close plan gate</label>}
                            {middle && i > 1 && <button className="linkbtn" onClick={() => edit((x) => { x.splice(i - 1, 0, x.splice(i, 1)[0]!); })}>Move up</button>}
                            {middle && i < gates.length - 2 && <button className="linkbtn" onClick={() => edit((x) => { x.splice(i + 1, 0, x.splice(i, 1)[0]!); })}>Move down</button>}
                            {g.role !== "won" && <button className="linkbtn" onClick={() => edit((x) => { x.splice(i + 1, 0, { key: `gate_${Date.now().toString(36)}`, label: "New gate", meaning: "", requires: { kind: "verified", question: "criteria" }, core: false }); })}>Add a gate after</button>}
                            {middle && <button className="linkbtn" onClick={() => edit((x) => { x.splice(i, 1); })}>Remove</button>}
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="jtitle"><b>{g.label}</b>{g.role && <span className="pill commit">{ROLE[g.role]}</span>}</div>
                          {g.meaning && <div className="note">{g.meaning}</div>}
                          {g.role !== "start" && <div className="jreq">{reqText(g.requires)}</div>}
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          {editing && changed && (
            <section className={`card ${problems.length ? "warm" : ""}`}>
              <div className="card-head"><h2>Before you save</h2>
                <button className="btn" onClick={() => { setGates(structuredClone(d.live)); setBasedOn(d.journey.basedOn); }}>Undo changes</button></div>
              {problems.length > 0 ? (
                <>
                  <div className="note">This breaks Verity's core rules, so it can't be saved yet:</div>
                  <ul className="jproblems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
                </>
              ) : preview?.impact ? (
                <>
                  <div className="jimpact">
                    <div><b>{preview.impact.back}</b><span>open deals move back</span></div>
                    <div><b>{preview.impact.forward}</b><span>move forward</span></div>
                    <div><b>{preview.impact.unchanged}</b><span>stay where they are</span></div>
                  </div>
                  {preview.impact.moves.length > 0 && (
                    <table>
                      <thead><tr><th>Deal</th><th>Amount</th><th>Now at</th><th>Would be at</th></tr></thead>
                      <tbody>{preview.impact.moves.map((m) => (
                        <tr key={m.id}><td><Link to={`/deals/${m.id}`}>{m.name}</Link></td><td>{money(m.amount)}</td><td>{m.from}</td>
                          <td className={m.direction === "back" ? "back" : m.direction === "forward" ? "fwd" : ""}>{m.to}{m.direction === "renamed" ? " (renamed)" : ""}</td></tr>
                      ))}</tbody>
                    </table>
                  )}
                  <div className="jsave">
                    <input aria-label="What changed" placeholder="What changed, for the history (optional)" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
                    <button className="btn primary" disabled={save.isPending || check.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save and go live"}</button>
                  </div>
                  {save.error && <div className="error">{(save.error as ApiError).problems?.join(" ") ?? (save.error as Error).message}</div>}
                </>
              ) : <div className="note">Checking your changes…</div>}
            </section>
          )}
        </div>

        <div className="col" style={{ flex: "1 1 300px" }}>
          <section className="card">
            <div className="card-head"><h2>Verity's core rules</h2></div>
            <div className="note" style={{ marginBottom: 8 }}>Every journey follows these. They're what make the evidence trustworthy, so they can't be changed (ontology {d.ontologyVersion}).</div>
            <ul className="jrules">{d.coreRules.map((r) => <li key={r}><Icon name="check" size={13} /> {r}</li>)}</ul>
          </section>
          {d.history.length > 0 && (
            <section className="card">
              <div className="card-head"><h2>History</h2></div>
              <ul className="jhist">{d.history.map((h) => (
                <li key={h.version}><b>Version {h.version}</b> · {h.gates} gates · {shortDate(h.savedAt)}{h.savedBy ? ` by ${h.savedBy}` : ""}{h.note && <div className="note">{h.note}</div>}</li>
              ))}</ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
