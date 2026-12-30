import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QUESTIONS, type CustomFieldDef, type FieldConcept, type FieldType, type GateDef, type Requirement, type SalesStage, type StageGates } from "@verity/core";
import { api, ApiError, money } from "../api";
import { Icon, Skeleton, shortDate } from "../components/ui";

interface Template { key: string; label: string; description: string; gates: GateDef[] }
interface State {
  ontologyVersion: string; gates: GateDef[]; live: GateDef[]; canEdit: boolean; coreRules: string[];
  journey: { kind: "default" | "custom"; version: number | null; basedOn: string; problems: string[] };
  stageGates: StageGates; fields: CustomFieldDef[]; running: { stageGates: StageGates; fields: CustomFieldDef[] }; suggestedStageGates: StageGates;
  stages: SalesStage[]; fieldConcepts: { key: FieldConcept; label: string }[]; fieldTypes: { key: FieldType; label: string }[]; fieldValues: Record<string, number>;
  templates: Template[]; history: { version: number; basedOn: string; note: string; savedAt: string; savedBy: string | null; gates: number; fields: number }[];
}
interface Layer { gates: GateDef[]; stageGates: StageGates; fields: CustomFieldDef[] }
interface Move { id: string; name: string; amount: number; from: string; to: string; direction: "back" | "forward" | "renamed" }
interface Gap { id: string; name: string; amount: number; stage: string; expects: string; at: string }
interface Impact {
  moves: Move[]; back: number; forward: number; unchanged: number;
  stageGaps: { count: number; amount: number; before: number; deals: Gap[] };
  fields: { added: string[]; removed: { label: string; concept: string; values: number }[]; retyped: { label: string; values: number }[] };
}
interface Preview { problems: string[]; impact: Impact | null }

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
    case "verified_or_claimed": return `${QLABEL[r.question]}: at least noted by the rep`;
    case "fact": return r.fact === "isWon" ? "The deal is won" : FACTS[r.fact] ?? r.fact;
    case "all": return r.of.map(reqText).join(" + ");
    case "any": return `One of: ${r.of.map(reqText).join(" / ")}`;
  }
};
const ROLE: Record<string, string> = { start: "Start", close_plan: "Close plan", won: "Won" };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The customer's own buyer journey: start from a Selverity template, rename, redefine, add, remove and reorder gates.
 * Selverity's core rules keep every gate grounded in buyer evidence, and a preview shows which deals would move first.
 */
interface Proposal extends Layer { summary: string; problems: string[]; attempts: number; impact: Impact | null; changed: Record<keyof Layer, boolean> }
interface ChatLine { role: "user" | "assistant"; text: string; proposal?: Proposal | null }

/** What a proposal would do, in one line. */
function impactLine(i: Impact, changed: Record<keyof Layer, boolean>): string {
  const out: string[] = [];
  if (changed.gates) out.push(`${i.back} open deals would move back, ${i.forward} forward.`);
  if (changed.stageGates || changed.gates) out.push(`${i.stageGaps.count} open deal${i.stageGaps.count === 1 ? "" : "s"} would have a stage ahead of the evidence.`);
  if (changed.fields) {
    if (i.fields.added.length) out.push(`New field${i.fields.added.length === 1 ? "" : "s"}: ${i.fields.added.join(", ")}.`);
    if (i.fields.removed.length) out.push(`Removed: ${i.fields.removed.map((f) => f.label).join(", ")}.`);
  }
  return out.join(" ");
}

const newKey = (label: string, taken: string[]) => {
  let k = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "f_$1").slice(0, 36) || "field";
  if (k.length < 2) k = `${k}_field`;
  let n = 2; const base = k;
  while (taken.includes(k)) k = `${base}_${n++}`;
  return k;
};

/** Which gate each sales stage expects. A stage never clears a gate; a deal whose stage is ahead of its evidence gets flagged. */
function StageMap({ d, layer, editing, edit }: { d: State; layer: Layer; editing: boolean; edit: (f: (l: Layer) => void) => void }) {
  const empty = Object.keys(layer.stageGates).length === 0;
  const gateLabel = (k?: string) => layer.gates.find((g) => g.key === k)?.label;
  return (
    <section className="card">
      <div className="card-head">
        <h2>Sales stages</h2>
        {editing && empty && <button className="btn small" onClick={() => edit((l) => { l.stageGates = { ...d.suggestedStageGates }; })}>Use a suggested map</button>}
      </div>
      <div className="note" style={{ marginBottom: 10 }}>Which gate a deal in each CRM stage should already have cleared. A stage never clears a gate: when a deal's stage is ahead of its buyer evidence, Selverity flags it.</div>
      <table className="stagemap">
        <thead><tr><th>Sales stage</th><th>Should have cleared</th></tr></thead>
        <tbody>{d.stages.map((st) => (
          <tr key={st.key}>
            <td>{st.label}</td>
            <td>{editing ? (
              <select aria-label={`Gate expected at ${st.label}`} value={layer.stageGates[st.key] ?? ""}
                onChange={(e) => edit((l) => { if (e.target.value) l.stageGates[st.key] = e.target.value; else delete l.stageGates[st.key]; })}>
                <option value="">Don't check</option>
                {layer.gates.filter((g) => g.role !== "start").map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
              </select>
            ) : gateLabel(layer.stageGates[st.key]) ?? <span className="note">Not checked</span>}</td>
          </tr>
        ))}</tbody>
      </table>
    </section>
  );
}

/** The company's own fields on deals and accounts. Values typed in stay claimed unless they point to buyer evidence. */
function FieldsEditor({ d, layer, editing, edit }: { d: State; layer: Layer; editing: boolean; edit: (f: (l: Layer) => void) => void }) {
  const live = new Set([...d.fields, ...d.running.fields].map((f) => `${f.concept}.${f.key}`));
  return (
    <section className="card">
      <div className="card-head">
        <h2>Custom fields</h2>
        {editing && <button className="btn small" onClick={() => edit((l) => { l.fields.push({ key: newKey("New field", l.fields.filter((f) => f.concept === "deal").map((f) => f.key)), label: "New field", concept: "deal", type: "text" }); })}>Add a field</button>}
      </div>
      <div className="note" style={{ marginBottom: 10 }}>Your own fields on deals and accounts. A value someone types in shows as to confirm; on deal fields that ask for proof, pointing it at the buyer's own words makes it verified.</div>
      {layer.fields.length === 0 ? <div className="note">No custom fields yet.</div> : (
        <ul className="cfields">{layer.fields.map((f, i) => {
          const id = `${f.concept}.${f.key}`;
          const exists = live.has(id);
          const values = d.fieldValues[id] ?? 0;
          return (
            <li key={i}>
              {editing ? (
                <>
                  <div className="cfrow">
                    <input aria-label="Field name" value={f.label} maxLength={40} onChange={(e) => edit((l) => { const x = l.fields[i]!; x.label = e.target.value; if (!exists) x.key = newKey(e.target.value, l.fields.filter((y, k) => k !== i && y.concept === x.concept).map((y) => y.key)); })} />
                    <select aria-label="On" value={f.concept} disabled={exists} onChange={(e) => edit((l) => { const x = l.fields[i]!; x.concept = e.target.value as FieldConcept; if (x.concept !== "deal") delete x.needsProof; })}>
                      {d.fieldConcepts.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                    </select>
                    <select aria-label="Type" value={f.type} disabled={exists && values > 0} title={exists && values > 0 ? "This field has values, so its type can't change" : undefined}
                      onChange={(e) => edit((l) => { const x = l.fields[i]!; x.type = e.target.value as FieldType; if (x.type === "choice") x.options ??= ["Option 1"]; else delete x.options; })}>
                      {d.fieldTypes.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                    </select>
                    <button className="linkbtn" onClick={() => edit((l) => { l.fields.splice(i, 1); })}>Remove</button>
                  </div>
                  {f.type === "choice" && (
                    <input aria-label="Options" placeholder="Options, separated by commas" value={(f.options ?? []).join(", ")}
                      onChange={(e) => edit((l) => { l.fields[i]!.options = e.target.value.split(",").map((o) => o.trimStart()); })}
                      onBlur={() => edit((l) => { l.fields[i]!.options = (l.fields[i]!.options ?? []).map((o) => o.trim()).filter(Boolean); })} />
                  )}
                  <div className="cfrow">
                    <input aria-label="Help text" placeholder="What goes here, for your team (optional)" value={f.help ?? ""} maxLength={200} onChange={(e) => edit((l) => { l.fields[i]!.help = e.target.value || undefined; })} />
                    {f.concept === "deal" && <label className="note"><input type="checkbox" checked={!!f.needsProof} onChange={(e) => edit((l) => { if (e.target.checked) l.fields[i]!.needsProof = true; else delete l.fields[i]!.needsProof; })} /> Ask for buyer evidence</label>}
                  </div>
                  {values > 0 && <div className="note">{values} {f.concept}{values === 1 ? " has" : "s have"} a value.</div>}
                </>
              ) : (
                <><b>{f.label}</b> <span className="note">on {f.concept}s · {d.fieldTypes.find((t) => t.key === f.type)?.label}{f.needsProof ? " · asks for buyer evidence" : ""}</span>{f.help && <div className="note">{f.help}</div>}</>
              )}
            </li>
          );
        })}</ul>
      )}
    </section>
  );
}

/** Build with Claude: the admin says what they want, Claude proposes, Selverity checks it, the admin reviews and applies. */
function Builder({ working, onReview }: { working: Layer | undefined; onReview: (p: Proposal) => void }) {
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: (message: string) => api<{ reply: string; proposal: Proposal | null }>("/builder/journey", { method: "POST",
      body: JSON.stringify({ message, history: lines.slice(-10).map((l) => ({ role: l.role, text: l.text })), working }) }),
    onSuccess: (r) => setLines((l) => [...l, { role: "assistant", text: r.reply, proposal: r.proposal }]),
    onError: (e) => setLines((l) => [...l, { role: "assistant", text: (e as Error).message }]),
  });
  const submit = () => { const m = text.trim(); if (!m || send.isPending) return; setLines((l) => [...l, { role: "user", text: m }]); setText(""); send.mutate(m); };
  return (
    <section className="card builder">
      <div className="card-head"><h2><Icon name="spark" size={16} /> Build with Claude</h2></div>
      {lines.length === 0 && <div className="note">Describe the change in your own words, like "add a security review after Prove", "Negotiation means they agreed the plan" or "add a budget field the buyer has to confirm". Claude proposes it, Selverity checks it against the core rules, and nothing changes until you save.</div>}
      <div className="chat">
        {lines.map((l, i) => (
          <div key={i} className={`msg ${l.role}`}>
            <div>{l.text}</div>
            {l.proposal && (
              <div className="proposal">
                <b>{l.proposal.summary}</b>
                {l.proposal.problems.length ? (
                  <><div className="note">This still breaks Selverity's core rules, so it can't be used:</div><ul className="jproblems">{l.proposal.problems.map((p) => <li key={p}>{p}</li>)}</ul></>
                ) : (
                  <>
                    {l.proposal.impact && <div className="note">{impactLine(l.proposal.impact, l.proposal.changed)}</div>}
                    {l.proposal.attempts > 1 && <div className="note">Claude's first try broke a core rule; Selverity sent it back and this is the fixed version.</div>}
                    <button className="btn primary small" onClick={() => onReview(l.proposal!)}>Review in the editor</button>
                  </>
                )}
              </div>
            )}
          </div>
        ))}
        {send.isPending && <div className="msg assistant"><span className="note">Claude is drafting, then Selverity checks it…</span></div>}
      </div>
      <form className="chatin" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <textarea aria-label="Ask Claude" rows={2} value={text} maxLength={2000} placeholder="What would you like to change?"
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }} />
        <button className="btn primary" disabled={!text.trim() || send.isPending}>Send</button>
      </form>
    </section>
  );
}

export function Journey({ features }: { features: string[] }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["journey"], queryFn: () => api<State>("/journey") });
  const [layer, setLayer] = useState<Layer | null>(null);
  const [basedOn, setBasedOn] = useState("default");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const saved0 = (x: State): Layer => ({ gates: structuredClone(x.gates), stageGates: { ...x.stageGates }, fields: structuredClone(x.fields) });
  const running = (x: State): Layer => ({ gates: x.live, stageGates: x.running.stageGates, fields: x.running.fields });
  useEffect(() => { if (q.data && !layer) { setLayer(saved0(q.data)); setBasedOn(q.data.journey.basedOn); } }, [q.data, layer]);
  const gates = layer?.gates;

  const check = useMutation({
    mutationFn: (l: Layer) => api<Preview>("/journey/preview", { method: "POST", body: JSON.stringify({ ...l, basedOn }) }),
    onSuccess: setPreview,
  });
  const save = useMutation({
    mutationFn: () => api<{ version: number; impact: { back: number; forward: number; stageGaps: number } }>("/journey", { method: "PUT", body: JSON.stringify({ ...layer, basedOn, note }) }),
    onSuccess: (r) => {
      setSaved(`Saved as version ${r.version}. It's live now${r.impact.back + r.impact.forward ? `: ${r.impact.back} deal${r.impact.back === 1 ? "" : "s"} moved back, ${r.impact.forward} forward` : ""}.`
        + (r.impact.stageGaps ? ` ${r.impact.stageGaps} open deal${r.impact.stageGaps === 1 ? " has its" : "s have their"} stage ahead of the evidence.` : ""));
      setPreview(null); setNote(""); setLayer(null);
      qc.invalidateQueries({ queryKey: ["journey"] }); qc.invalidateQueries({ queryKey: ["deal"] }); qc.invalidateQueries({ queryKey: ["home"] });
    },
  });

  // Check changes as they're made, so problems and moving deals show up while editing.
  const changed = !!(q.data && layer && !same(layer, running(q.data)));
  useEffect(() => {
    if (!q.data?.canEdit || !layer || !changed) { setPreview(null); return; }
    const t = setTimeout(() => check.mutate(layer), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layer, changed, q.data?.canEdit]);

  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  if (q.isLoading || !layer || !gates) return <><Skeleton height={80} /><Skeleton height={400} /></>;
  if (!q.data) return <div className="error">{"Couldn't load the journey"}</div>;
  const d = q.data;
  const editing = d.canEdit;
  const editLayer = (f: (l: Layer) => void) => { setSaved(null); setLayer((l) => { const n = structuredClone(l!); f(n); return n; }); };
  const edit = (f: (g: GateDef[]) => void) => editLayer((l) => f(l.gates));
  const setReq = (i: number, c: Cond[]) => edit((g) => { g[i]!.requires = fromConds(c); });
  // A template replaces the gates; stages that pointed at gates it doesn't have stop being checked.
  const applyTemplate = (key: string) => { const t = d.templates.find((x) => x.key === key); if (!t) return; setBasedOn(key);
    editLayer((l) => { l.gates = structuredClone(t.gates); for (const [st, g] of Object.entries(l.stageGates)) if (!t.gates.some((x) => x.key === g)) delete l.stageGates[st]; }); };
  const problems = preview?.problems ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">Admin</div>
          <h1>Buyer journey</h1>
          <div className="note">Your gates, stages and fields, in your words. Selverity's core rules keep every gate grounded in what the buyer actually said or did.</div>
        </div>
      </div>

      {d.journey.problems.length > 0 && <div className="error">Part of what you saved no longer follows Selverity's core rules, so it's set aside until it's fixed: {d.journey.problems.join(" ")}</div>}
      {!editing && <div className="note">You can look but not change it. That needs Vibe access, which an admin gives on the Users page.</div>}
      {saved && <div className="okmsg" role="status"><Icon name="check" size={14} /> {saved}</div>}

      <div className="row">
        <div className="col" style={{ flex: "999 1 560px", minWidth: 0 }}>
          <section className="card">
            <div className="card-head">
              <h2>{d.journey.kind === "custom" ? `Your journey, version ${d.journey.version}` : "You're on the Selverity standard journey"}</h2>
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
                                        <option value="verified">confirmed by the buyer</option><option value="verified_or_claimed">at least noted by the rep</option>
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

          <StageMap d={d} layer={layer} editing={editing} edit={editLayer} />
          <FieldsEditor d={d} layer={layer} editing={editing} edit={editLayer} />

          {editing && changed && (
            <section className={`card ${problems.length ? "warm" : ""}`}>
              <div className="card-head"><h2>Before you save</h2>
                <button className="btn" onClick={() => { setLayer(structuredClone(running(d))); setBasedOn(d.journey.basedOn); }}>Undo changes</button></div>
              {problems.length > 0 ? (
                <>
                  <div className="note">This breaks Selverity's core rules, so it can't be saved yet:</div>
                  <ul className="jproblems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
                </>
              ) : preview?.impact ? (
                <>
                  <div className="jimpact">
                    <div><b>{preview.impact.back}</b><span>open deals move back</span></div>
                    <div><b>{preview.impact.forward}</b><span>move forward</span></div>
                    <div><b>{preview.impact.unchanged}</b><span>stay where they are</span></div>
                    <div><b>{preview.impact.stageGaps.count}</b><span>stage ahead of evidence (now {preview.impact.stageGaps.before})</span></div>
                  </div>
                  {preview.impact.fields.added.length > 0 && <div className="note">New fields: {preview.impact.fields.added.join(", ")}.</div>}
                  {preview.impact.fields.removed.map((f) => <div key={f.label} className="note">Removing {f.label}{f.values ? ` hides the values on ${f.values} ${f.concept}${f.values === 1 ? "" : "s"} (they come back if you add it again)` : ""}.</div>)}
                  {preview.impact.stageGaps.deals.length > 0 && (
                    <details className="gaps"><summary>Deals whose stage is ahead of the evidence</summary>
                      <table>
                        <thead><tr><th>Deal</th><th>Amount</th><th>CRM stage</th><th>Expects cleared</th><th>Working on</th></tr></thead>
                        <tbody>{preview.impact.stageGaps.deals.map((g) => (
                          <tr key={g.id}><td><Link to={`/deals/${g.id}`}>{g.name}</Link></td><td>{money(g.amount)}</td><td>{g.stage}</td><td>{g.expects}</td><td className="back">{g.at}</td></tr>
                        ))}</tbody>
                      </table>
                    </details>
                  )}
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

        <div className="col" style={{ flex: "1 1 320px" }}>
          {editing && features.includes("claude_builder") && (
            <Builder working={changed ? layer : undefined} onReview={(p) => { setSaved(null); setLayer({ gates: structuredClone(p.gates), stageGates: { ...p.stageGates }, fields: structuredClone(p.fields) }); setBasedOn("claude"); setNote(p.summary); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
          )}
          <section className="card">
            <div className="card-head"><h2>Selverity's core rules</h2></div>
            <div className="note" style={{ marginBottom: 8 }}>Every journey follows these. They're what make the evidence trustworthy, so they can't be changed (ontology {d.ontologyVersion}).</div>
            <ul className="jrules">{d.coreRules.map((r) => <li key={r}><Icon name="check" size={13} /> {r}</li>)}</ul>
          </section>
          {d.history.length > 0 && (
            <section className="card">
              <div className="card-head"><h2>History</h2></div>
              <ul className="jhist">{d.history.map((h) => (
                <li key={h.version}><b>Version {h.version}</b> · {h.gates} gates{h.fields ? ` · ${h.fields} field${h.fields === 1 ? "" : "s"}` : ""} · {shortDate(h.savedAt)}{h.savedBy ? ` by ${h.savedBy}` : ""}{h.note && <div className="note">{h.note}</div>}</li>
              ))}</ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
