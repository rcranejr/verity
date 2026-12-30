import { useCallback, useEffect, useState } from "react";
import { CORE_RULES, QUESTIONS, REQUIRED_CONCEPTS, type GateDef, type OntologyDoc, type Requirement } from "@verity/core";
import { api, when, type Staff } from "./shared";

interface Version { version: string; notes: string; changes: string[]; publishedAt: string; publishedBy: string | null; pinned: number }
interface Review { version: string; problems: string[]; changes: string[]; impact: { customer: string; effects: string[] }[]; pinned: { name: string; v: string }[] }
interface State { live: OntologyDoc; builtIn: boolean; versions: Version[]; draft: (Review & { doc: OntologyDoc; notes: string; startedBy: string | null }) | null }

const QLABEL = Object.fromEntries(QUESTIONS.map((q) => [q.key, q.label])) as Record<string, string>;
const FACTS = { buyerEvidence: "The buyer met with us", proposalSent: "Proposal sent", isWon: "Deal won" } as const;
type Cond = { kind: "verified" | "verified_or_claimed"; question: string } | { kind: "fact"; fact: keyof typeof FACTS };

/** A gate's requirement as a flat list of conditions that must all hold; null when it uses "any of", which this editor shows read-only. */
function toConds(r: Requirement): Cond[] | null {
  if (r.kind === "always") return [];
  if (r.kind === "all") { const parts = r.of.map(toConds); return parts.some((p) => p === null) ? null : parts.flat() as Cond[]; }
  if (r.kind === "any") return null;
  return [r as Cond];
}
const fromConds = (c: Cond[]): Requirement => (c.length === 0 ? { kind: "always" } : c.length === 1 ? (c[0] as Requirement) : { kind: "all", of: c as Requirement[] });
const condText = (c: Cond) => (c.kind === "fact" ? FACTS[c.fact] : `${QLABEL[c.question] ?? c.question} ${c.kind === "verified" ? "confirmed by the buyer" : "at least noted by the rep"}`);
const reqText = (r: Requirement): string => {
  const c = toConds(r);
  if (c) return c.length ? c.map(condText).join(" + ") : "Always";
  return r.kind === "any" ? `One of: ${r.of.map(reqText).join(" / ")}` : r.kind === "all" ? r.of.map(reqText).join(" + ") : "";
};

export function Ontology({ staff }: { staff: Staff }) {
  const [st, setSt] = useState<State | null>(null);
  const [doc, setDoc] = useState<OntologyDoc | null>(null);
  const [notes, setNotes] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string; list?: string[] } | null>(null);
  const canEdit = staff.role !== "viewer";
  const owner = staff.role === "owner";

  const load = useCallback(async () => {
    const s = await api<State>("/ontology");
    setSt(s);
    setDoc(s.draft ? s.draft.doc : null);
    setNotes(s.draft?.notes ?? "");
    setReview(s.draft);
    setDirty(false);
  }, []);
  useEffect(() => { load().catch((e) => setMsg({ tone: "error", text: (e as Error).message })); }, [load]);

  const run = async (what: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(what); setMsg(null);
    try { await fn(); await load(); if (ok) setMsg({ tone: "ok", text: ok }); }
    catch (e) { setMsg({ tone: "error", text: (e as Error).message }); }
    finally { setBusy(""); }
  };
  const save = () => run("save", async () => {
    const r = await api<Review>("/ontology/draft", { method: "PUT", body: JSON.stringify({ doc, notes }) });
    setReview(r);
  });
  const edit = (f: (d: OntologyDoc) => void) => setDoc((d) => { if (!d) return d; const n = structuredClone(d); f(n); return n; });
  useEffect(() => { if (doc && st?.draft) setDirty(JSON.stringify(doc) !== JSON.stringify(st.draft.doc) || notes !== st.draft.notes); }, [doc, notes, st]);

  const download = async (version: string, format: "jsonld" | "turtle" = "jsonld") => {
    const res = await fetch(`/api/console/ontology/${version}/${format}`, { headers: { Authorization: `Bearer ${localStorage.getItem("verity.console.token") ?? ""}` } });
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement("a"), { href: url, download: `selverity-ontology-${version}.${format === "turtle" ? "ttl" : "jsonld"}` });
    a.click(); URL.revokeObjectURL(url);
  };

  if (!st) return msg ? <p className="error">{msg.text}</p> : <p className="mute">Loading…</p>;
  const shown = doc ?? st.live;
  const editing = !!doc && canEdit;
  const latest = st.versions[0];

  return (
    <>
      <div className="head">
        <h1>Ontology {st.live.version}</h1>
        <p className="mute">
          {st.builtIn ? "The built-in version from the code. Publish a draft to make your first version." : `Published ${when(latest!.publishedAt)} by ${latest!.publishedBy ?? "Selverity"}.`}{" "}
          Every customer runs on the latest version unless you hold them on an older one from their customer page.
        </p>
        <div className="actions">
          {!st.draft && canEdit && <button className="primary small-btn" disabled={!!busy} onClick={() => run("start", () => api("/ontology/draft", { method: "POST" }))}>Start a draft</button>}
          <button className="ghost" onClick={() => download("live", "turtle")}>Download OWL + SHACL</button>
          <button className="ghost" onClick={() => download("live")}>Download JSON-LD</button>
        </div>
      </div>

      {msg && <div className={msg.tone === "ok" ? "okmsg" : "error"} role="status">{msg.text}{msg.list && <ul>{msg.list.map((x) => <li key={x}>{x}</li>)}</ul>}</div>}

      {st.draft && review && (
        <section className="panel draft">
          <div className="draft-head">
            <div>
              <h2>Draft: publishes as {review.version}</h2>
              <p className="mute small">Started by {st.draft.startedBy ?? "Selverity"}. Customers don't see a draft. {dirty ? "You have unsaved edits." : "Saved."}</p>
            </div>
            {canEdit && (
              <div className="actions">
                <button className="ghost" disabled={!!busy} onClick={() => confirmDiscard() && run("discard", () => api("/ontology/draft", { method: "DELETE" }), "Draft discarded.")}>Discard</button>
                <button className="ghost" disabled={!!busy || !dirty} onClick={save}>{busy === "save" ? "Checking…" : "Save and check"}</button>
                <button className="primary small-btn" disabled={!!busy || dirty || !owner || review.problems.length > 0 || review.changes.length === 0}
                  title={!owner ? "Only a Console owner can publish" : undefined}
                  onClick={() => run("publish", async () => { await api("/ontology/publish", { method: "POST" }); }, `Published ${review.version}. Customers on the latest version run on it now.`)}>
                  Publish {review.version}
                </button>
              </div>
            )}
          </div>
          <label htmlFor="notes">What this version changes, for the log</label>
          <input id="notes" value={notes} disabled={!editing} onChange={(e) => setNotes(e.target.value)} placeholder="For example: adds a security review gate" />
          <div className="review">
            <div><h3>Problems</h3>{review.problems.length ? <ul className="bad">{review.problems.map((p) => <li key={p}>{p}</li>)}</ul> : <p className="mute small">None. It can be published.</p>}</div>
            <div><h3>Changes from {st.live.version}</h3>{review.changes.length ? <ul>{review.changes.map((p) => <li key={p}>{p}</li>)}</ul> : <p className="mute small">Nothing changed yet.</p>}</div>
            <div><h3>Customers affected</h3>
              {review.impact.length ? <ul>{review.impact.map((i) => <li key={i.customer}><b>{i.customer}</b>: {i.effects.join("; ")}</li>)}</ul> : <p className="mute small">No customer's saved settings fall outside the new ranges.</p>}
              {review.pinned.length > 0 && <p className="mute small">Held on older versions, so not affected: {review.pinned.map((p) => `${p.name} (${p.v})`).join(", ")}.</p>}
            </div>
          </div>
        </section>
      )}

      <Concepts doc={shown} editing={editing} edit={edit} />
      <CoreRules />
      <Gates doc={shown} editing={editing} edit={edit} />
      <Templates doc={shown} editing={editing} edit={edit} />
      <div className="two">
        <TruthWeights doc={shown} editing={editing} edit={edit} />
        <PulseWeights doc={shown} editing={editing} edit={edit} />
      </div>

      <section className="panel">
        <h2>Versions</h2>
        <div className="scroll"><table>
          <thead><tr><th>Version</th><th>Published</th><th>What changed</th><th className="n">Customers held</th><th /></tr></thead>
          <tbody>
            {st.versions.map((v, i) => (
              <tr key={v.version}>
                <td><b>{v.version}</b>{i === 0 && <span className="status active" style={{ marginLeft: 8 }}>Live</span>}</td>
                <td>{when(v.publishedAt)}<div className="mute small">{v.publishedBy}</div></td>
                <td>{v.notes && <div>{v.notes}</div>}<div className="mute small">{v.changes.join(" · ")}</div></td>
                <td className="n">{v.pinned || ""}</td>
                <td className="acts"><button className="link" onClick={() => download(v.version, "turtle")}>Turtle</button> <button className="link" onClick={() => download(v.version)}>JSON-LD</button>
                  {i > 0 && owner && <button className="link" disabled={!!busy || !!st.draft} onClick={() => confirmRollback(v.version) && run("rb", () => api("/ontology/rollback", { method: "POST", body: JSON.stringify({ version: v.version }) }), `Rolled back: ${v.version}'s rules are live again as a new version.`)}>Roll back to this</button>}</td>
              </tr>
            ))}
            <tr>
              <td><b>1.0.0</b>{st.builtIn && <span className="status active" style={{ marginLeft: 8 }}>Live</span>}</td>
              <td className="mute">Built into the code</td><td className="mute small">The starting point</td><td />
              <td className="acts"><button className="link" onClick={() => download("1.0.0", "turtle")}>Turtle</button> <button className="link" onClick={() => download("1.0.0")}>JSON-LD</button>
                {!st.builtIn && owner && <button className="link" disabled={!!busy || !!st.draft} onClick={() => confirmRollback("1.0.0") && run("rb", () => api("/ontology/rollback", { method: "POST", body: JSON.stringify({ version: "1.0.0" }) }), "Rolled back to the built-in rules.")}>Roll back to this</button>}</td>
            </tr>
          </tbody>
        </table></div>
      </section>
    </>
  );
}

// window.confirm is the simplest guard for these two one-way steps; both are owner-only.
const confirmDiscard = () => window.confirm("Discard this draft? Your unpublished edits will be lost.");
const confirmRollback = (v: string) => window.confirm(`Publish ${v}'s rules again as a new version? Every customer on the latest version moves to them.`);

type EditProps = { doc: OntologyDoc; editing: boolean; edit: (f: (d: OntologyDoc) => void) => void };

function Concepts({ doc, editing, edit }: EditProps) {
  const [newKey, setNewKey] = useState("");
  const label = (k: string) => doc.concepts.find((c) => c.key === k)?.label ?? k;
  return (
    <section className="panel">
      <h2>Concepts and relationships</h2>
      <p className="mute small">Navy concepts are locked: customers can't add to them. Teal ones customers can extend with their own fields.</p>
      <div className="concepts">
        {doc.concepts.map((c, i) => (
          <div key={c.key} className={c.extensible ? "open" : "locked"}>
            {editing ? (
              <>
                <input aria-label={`${c.key} label`} value={c.label} onChange={(e) => edit((d) => { d.concepts[i]!.label = e.target.value; })} />
                <textarea aria-label={`${c.key} meaning`} rows={2} value={c.meaning} onChange={(e) => edit((d) => { d.concepts[i]!.meaning = e.target.value; })} />
                <div className="row-ctl">
                  <label className="check"><input type="checkbox" checked={c.extensible} onChange={(e) => edit((d) => { d.concepts[i]!.extensible = e.target.checked; })} /> Customers can extend</label>
                  {!REQUIRED_CONCEPTS.includes(c.key) && <button className="link" onClick={() => edit((d) => { d.concepts.splice(i, 1); d.relations = d.relations.filter((r) => r.from !== c.key && r.to !== c.key); })}>Remove</button>}
                </div>
              </>
            ) : (<><b>{c.label}</b><p>{c.meaning}</p><span>{c.extensible ? "Customers can extend" : "Locked"}</span></>)}
          </div>
        ))}
        {editing && (
          <form className="add" onSubmit={(e) => { e.preventDefault(); const k = newKey.trim().toLowerCase().replace(/\W+/g, "_"); if (!k) return;
            edit((d) => { d.concepts.push({ key: k, label: newKey.trim(), meaning: "", extensible: true }); }); setNewKey(""); }}>
            <label htmlFor="newc">Add a concept</label>
            <input id="newc" value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder="For example: Contract" />
            <button className="ghost" disabled={!newKey.trim()}>Add</button>
          </form>
        )}
      </div>
      <h3 className="gap">Relationships</h3>
      <ul className="rels">
        {doc.relations.map((r, i) => (
          <li key={i}>
            {editing ? (
              <>
                <select aria-label="From" value={r.from} onChange={(e) => edit((d) => { d.relations[i]!.from = e.target.value; })}>{doc.concepts.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select>
                <input aria-label="Relationship" value={r.label} onChange={(e) => edit((d) => { d.relations[i]!.label = e.target.value; })} />
                <select aria-label="To" value={r.to} onChange={(e) => edit((d) => { d.relations[i]!.to = e.target.value; })}>{doc.concepts.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select>
                <button className="link" onClick={() => edit((d) => { d.relations.splice(i, 1); })}>Remove</button>
              </>
            ) : <span><b>{label(r.from)}</b> {r.label} <b>{label(r.to)}</b></span>}
          </li>
        ))}
      </ul>
      {editing && <button className="ghost" onClick={() => edit((d) => { d.relations.push({ from: "deal", to: "account", label: "" }); })}>Add a relationship</button>}
    </section>
  );
}

const ROLE_LABEL: Record<string, string> = { start: "Start", close_plan: "Close plan", won: "Won" };

/** One journey's gates. Used for the default journey and for each template; the core rules apply to both. */
function JourneyGates({ gates, editing, set }: { gates: GateDef[]; editing: boolean; set: (f: (g: GateDef[]) => void) => void }) {
  const setReq = (i: number, c: Cond[]) => set((g) => { g[i]!.requires = fromConds(c); });
  return (
    <ol className="gate-edit">
      {gates.map((g: GateDef, i) => {
        const conds = toConds(g.requires);
        const fixed = g.role === "start" || g.role === "won";
        const middle = i > 0 && i < gates.length - 1;
        return (
          <li key={g.key}>
            <div className="gnum">Gate {i + 1}{g.role ? <span className="role">{ROLE_LABEL[g.role]}</span> : null}</div>
            {editing ? (
              <>
                <input aria-label={`Gate ${i + 1} name`} value={g.label} onChange={(e) => set((d) => { d[i]!.label = e.target.value; })} />
                <input aria-label={`Gate ${i + 1} meaning`} value={g.meaning} onChange={(e) => set((d) => { d[i]!.meaning = e.target.value; })} />
                {g.role === "start" ? <p className="mute small">Always cleared.</p> : g.role === "won" ? <p className="mute small">Cleared when the deal is won.</p>
                  : conds === null ? <p className="mute small">{reqText(g.requires)} (edit in code)</p> : (
                  <div className="conds">
                    {conds.map((c, j) => (
                      <span key={j} className="cond">
                        {c.kind === "fact" ? FACTS[c.fact] : (
                          <>
                            <select aria-label="Question" value={c.question} onChange={(e) => setReq(i, conds.map((x, k) => (k === j ? { ...(x as Cond & { question: string }), question: e.target.value } : x)))}>
                              {QUESTIONS.map((q) => <option key={q.key} value={q.key}>{q.label}</option>)}
                            </select>
                            <select aria-label="How sure" value={c.kind} onChange={(e) => setReq(i, conds.map((x, k) => (k === j ? { ...(x as Cond & { question: string }), kind: e.target.value as "verified" } : x)))}>
                              <option value="verified">confirmed by the buyer</option><option value="verified_or_claimed">at least noted by the rep</option>
                            </select>
                          </>
                        )}
                        <button className="link" aria-label="Remove condition" onClick={() => setReq(i, conds.filter((_, k) => k !== j))}>×</button>
                      </span>
                    ))}
                    <select aria-label="Add a condition" value="" onChange={(e) => { const v = e.target.value; if (!v) return;
                      setReq(i, [...conds, v.startsWith("fact:") ? { kind: "fact", fact: v.slice(5) as keyof typeof FACTS } : { kind: "verified", question: v }]); }}>
                      <option value="">Add a condition…</option>
                      {QUESTIONS.map((q) => <option key={q.key} value={q.key}>{q.label}</option>)}
                      {(["buyerEvidence", "proposalSent"] as const).map((k) => <option key={k} value={`fact:${k}`}>{FACTS[k]}</option>)}
                    </select>
                  </div>
                )}
                <div className="row-ctl">
                  {middle && <label className="small mute">
                    <input type="checkbox" checked={g.role === "close_plan"} onChange={(e) => set((d) => { d.forEach((x) => { if (x.role === "close_plan") delete x.role; }); if (e.target.checked) d[i]!.role = "close_plan"; })} /> Close plan gate
                  </label>}
                  {middle && i > 1 && <button className="link" onClick={() => set((d) => { d.splice(i - 1, 0, d.splice(i, 1)[0]!); })}>Move up</button>}
                  {middle && i < gates.length - 2 && <button className="link" onClick={() => set((d) => { d.splice(i + 1, 0, d.splice(i, 1)[0]!); })}>Move down</button>}
                  {g.role !== "won" && <button className="link" onClick={() => set((d) => { const key = `gate_${Date.now().toString(36)}`;
                    d.splice(i + 1, 0, { key, label: "New gate", meaning: "", requires: { kind: "verified", question: "criteria" }, core: false }); })}>Add a gate after this</button>}
                  {!fixed && <button className="link" onClick={() => set((d) => { d.splice(i, 1); })}>Remove</button>}
                </div>
              </>
            ) : (
              <>
                <b>{g.label}</b><p>{g.meaning}</p>
                {g.role !== "start" && <span className="req">{reqText(g.requires)}</span>}
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function CoreRules() {
  return (
    <section className="panel">
      <h2>Core rules</h2>
      <p className="mute small">Selverity's rules of evidence. Every journey follows them: the default one, every template, and each customer's own. They are checked in code and by SHACL, and change only with a Selverity release.</p>
      <ul className="rules">{CORE_RULES.map((r) => <li key={r}>{r}</li>)}</ul>
    </section>
  );
}

function Gates({ doc, editing, edit }: EditProps) {
  return (
    <section className="panel">
      <h2>Default journey</h2>
      <p className="mute small">What every customer runs on until they pick a template or build their own. A deal sits at the first gate the buyer hasn't cleared. Gates carry roles the code relies on (Start, Close plan, Won), so names and definitions are free to change.</p>
      <JourneyGates gates={doc.gates} editing={editing} set={(f) => edit((d) => f(d.gates))} />
    </section>
  );
}

function Templates({ doc, editing, edit }: EditProps) {
  const list = doc.templates ?? [];
  const [pick, setPick] = useState(0);
  const t = list[Math.min(pick, list.length - 1)];
  const i = list.indexOf(t!);
  return (
    <section className="panel">
      <h2>Journey templates</h2>
      <p className="mute small">Starting points customers can copy and change in their own Selverity, within the core rules.</p>
      <div className="tabs">
        {list.map((x, k) => <button key={x.key} className={k === i ? "on" : ""} onClick={() => setPick(k)}>{x.label || x.key}</button>)}
        {editing && <button className="link" onClick={() => { edit((d) => { (d.templates ??= []).push({ key: `template_${Date.now().toString(36)}`, label: "New template", description: "", gates: structuredClone(d.gates) }); }); setPick(list.length); }}>Add a template</button>}
      </div>
      {!t ? <p className="mute small">No templates in this version.</p> : (
        <>
          {editing ? (
            <div className="tmeta">
              <input aria-label="Template name" value={t.label} onChange={(e) => edit((d) => { d.templates![i]!.label = e.target.value; })} />
              <input aria-label="Template description" value={t.description} onChange={(e) => edit((d) => { d.templates![i]!.description = e.target.value; })} />
              <button className="link" onClick={() => { edit((d) => { d.templates!.splice(i, 1); }); setPick(0); }}>Remove template</button>
            </div>
          ) : <p>{t.description}</p>}
          <JourneyGates gates={t.gates} editing={editing} set={(f) => edit((d) => f(d.templates![i]!.gates))} />
        </>
      )}
    </section>
  );
}

const num = (v: string) => (v.trim() === "" || Number.isNaN(Number(v)) ? 0 : Number(v));

function TruthWeights({ doc, editing, edit }: EditProps) {
  const names: Record<string, string> = { verified: "Confirmed", claimed: "To confirm (rep's read)", contradicted: "Contradicted", halfLifeDays: "Half-life (days)", recencyFloor: "Recency floor" };
  const keys = Object.keys(doc.truthWeights.bounds) as (keyof OntologyDoc["truthWeights"]["defaults"])[];
  return (
    <section className="panel">
      <h2>Deal Proof weights</h2>
      <p className="mute small">The default, and the range a customer may choose.</p>
      <table className="wt">
        <thead><tr><th>Weight</th><th>Default</th><th>Lowest</th><th>Highest</th></tr></thead>
        <tbody>{keys.map((k) => (
          <tr key={k}><td>{names[k] ?? k}</td>
            {editing ? (<>
              <td><input type="number" step="any" aria-label={`${k} default`} value={doc.truthWeights.defaults[k]} onChange={(e) => edit((d) => { d.truthWeights.defaults[k] = num(e.target.value); })} /></td>
              <td><input type="number" step="any" aria-label={`${k} lowest`} value={doc.truthWeights.bounds[k][0]} onChange={(e) => edit((d) => { d.truthWeights.bounds[k] = [num(e.target.value), d.truthWeights.bounds[k][1]]; })} /></td>
              <td><input type="number" step="any" aria-label={`${k} highest`} value={doc.truthWeights.bounds[k][1]} onChange={(e) => edit((d) => { d.truthWeights.bounds[k] = [d.truthWeights.bounds[k][0], num(e.target.value)]; })} /></td>
            </>) : (<><td>{doc.truthWeights.defaults[k]}</td><td>{doc.truthWeights.bounds[k][0]}</td><td>{doc.truthWeights.bounds[k][1]}</td></>)}
          </tr>
        ))}</tbody>
      </table>
    </section>
  );
}

function PulseWeights({ doc, editing, edit }: EditProps) {
  const pct = (v: number) => Math.round(v * 1000) / 10;
  const sum = doc.pulseParts.reduce((a, p) => a + p.weight, 0);
  return (
    <section className="panel">
      <h2>Pulse weights</h2>
      <p className="mute small">Share of the pulse score, in %. Defaults add up to <b className={Math.abs(sum - 1) > 0.001 ? "badnum" : undefined}>{pct(sum)}%</b>; they must add up to 100%.</p>
      <table className="wt">
        <thead><tr><th>Part</th><th>Default</th><th>Lowest</th><th>Highest</th></tr></thead>
        <tbody>{doc.pulseParts.map((p, i) => (
          <tr key={p.key}><td>{p.label}</td>
            {editing ? (<>
              <td><input type="number" step="1" aria-label={`${p.label} default`} value={pct(p.weight)} onChange={(e) => edit((d) => { d.pulseParts[i]!.weight = num(e.target.value) / 100; })} /></td>
              <td><input type="number" step="1" aria-label={`${p.label} lowest`} value={pct(p.bounds[0])} onChange={(e) => edit((d) => { d.pulseParts[i]!.bounds = [num(e.target.value) / 100, d.pulseParts[i]!.bounds[1]]; })} /></td>
              <td><input type="number" step="1" aria-label={`${p.label} highest`} value={pct(p.bounds[1])} onChange={(e) => edit((d) => { d.pulseParts[i]!.bounds = [d.pulseParts[i]!.bounds[0], num(e.target.value) / 100]; })} /></td>
            </>) : (<><td>{pct(p.weight)}%</td><td>{pct(p.bounds[0])}%</td><td>{pct(p.bounds[1])}%</td></>)}
          </tr>
        ))}</tbody>
      </table>
    </section>
  );
}
