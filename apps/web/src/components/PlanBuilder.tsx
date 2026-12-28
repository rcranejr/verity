import { useEffect, useState, useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Fit, FitReason, Misfit, Motion, PathStep, SpaceStatus } from "@verity/core";
import { api, moneyK } from "../api";
import { Icon, Pill, shortDate } from "./ui";

export interface SpaceCell {
  unit: string; productId: string; product: string; status: SpaceStatus; amount: number; setByHand: boolean; fit: Fit; points: number; found: number; of: number;
  signals: { text: string; weight: number; found: FitReason | null }[]; misfit: Misfit | null; useCase: string | null; question: string | null; coveredBy: string | null;
}
export interface Build {
  account: { id: string; name: string; website: string | null }; hasPlan: boolean; motion: Motion; motionSet: boolean;
  profile: { id: string; name: string; products: { id: string; name: string; about: string; buyers: string[]; proof: { text: string; url: string | null }[] }[] } | null;
  profiles: { id: string; name: string }[]; research: Partial<Record<"company" | "people" | "signals" | "pasted", { at: string; sources: number }>>; pasted: string;
  fitCheckedAt: string | null; fitStale: boolean; units: { name: string; note: string | null }[]; cells: SpaceCell[]; plays: { unit: string; productId: string }[]; path: PathStep[];
  canEdit: boolean; claude: boolean;
}

/* ---- Running the build ----
 * Kept outside the page, so a build carries on (and can't be started twice) while the person looks at other screens. */
type Phase = "company" | "people" | "signals" | "draft" | "fit" | "path";
type State = "waiting" | "running" | "done" | "failed" | "skipped";
interface Run { active: boolean; phases: Partial<Record<Phase, { state: State; error?: string }>> }
const PHASES: [Phase, string][] = [["company", "Read their website, filings and news"], ["people", "Find the people who'd own this"], ["signals", "Look for signs they need what you sell"],
  ["draft", "Write the plan"], ["fit", "Match what you sell to what was found"], ["path", "Choose the right next steps"]];
const IDLE: Run = { active: false, phases: {} };
const runs = new Map<string, Run>();
const listeners = new Set<() => void>();
const setRun = (id: string, r: Run) => { runs.set(id, r); listeners.forEach((l) => l()); };
export const useRun = (id: string) => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => runs.get(id) ?? IDLE);

export async function runBuild(id: string, which: Phase[], refresh: () => void) {
  if (runs.get(id)?.active) return;
  setRun(id, { active: true, phases: Object.fromEntries(which.map((p) => [p, { state: "waiting" }])) });
  const mark = (p: Phase, state: State, error?: string) => { const r = runs.get(id)!; setRun(id, { ...r, phases: { ...r.phases, [p]: { state, error } } }); };
  const go = async (p: Phase) => {
    mark(p, "running");
    try { await api(`/accounts/${id}/build/${["company", "people", "signals"].includes(p) ? `research/${p}` : p}`, { method: "POST" }); mark(p, "done"); refresh(); return true; }
    catch (e) { mark(p, "failed", (e as Error).message); return false; }
  };
  const research = which.filter((p) => ["company", "people", "signals"].includes(p));
  const found = await Promise.all(research.map(go));
  // One good pass is enough to go on; with none, the rest would only guess.
  let ok = !research.length || found.some(Boolean);
  for (const p of (["draft", "fit", "path"] as const).filter((x) => which.includes(x))) {
    if (!ok) { mark(p, "skipped"); continue; }
    const done = await go(p);
    if (p === "fit") ok = done;
  }
  setRun(id, { ...runs.get(id)!, active: false });
}

const ALL: Phase[] = ["company", "people", "signals", "draft", "fit", "path"];
const LOOK: Record<State, [string, string]> = { waiting: ["dot", "#7fa1c9"], running: ["spark", "#fff"], done: ["check", "#afce53"], failed: ["alert", "#fca5a5"], skipped: ["dash", "#7fa1c9"] };

/** Research, writing and matching, with each part's progress. Also where a person pastes what they found themselves. */
export function BuildCard({ b, refresh, wide }: { b: Build; refresh: () => void; wide?: boolean }) {
  const run = useRun(b.account.id);
  const [paste, setPaste] = useState(false);
  const [notes, setNotes] = useState(b.pasted);
  useEffect(() => setNotes(b.pasted), [b.pasted]);
  const save = useMutation({ mutationFn: () => api(`/accounts/${b.account.id}/build/notes`, { method: "PUT", body: JSON.stringify({ notes }) }),
    onSuccess: () => { refresh(); if (notes.trim() && b.claude) void runBuild(b.account.id, ["draft", "fit", "path"], refresh); } });
  const researched = b.research.company?.at ?? b.research.signals?.at ?? b.research.people?.at;
  const sources = (["company", "people", "signals"] as const).reduce((a, k) => a + (b.research[k]?.sources ?? 0), 0);
  const failed = PHASES.filter(([p]) => run.phases[p]?.state === "failed").map(([p]) => p);
  // A research pass that failed needs everything after it done again.
  const retry: Phase[] = failed.some((p) => ["company", "people", "signals"].includes(p)) ? [...failed.filter((p) => ["company", "people", "signals"].includes(p)), "draft", "fit", "path"] : ALL.slice(ALL.indexOf(failed[0] ?? "path"));
  const people = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(b.account.name)}`;
  const company = `https://www.linkedin.com/search/results/companies/?keywords=${encodeURIComponent(b.account.name)}`;
  return (
    <section className="card dark builder" style={wide ? { flex: "1 1 100%" } : undefined}>
      <div className="lbl" style={{ color: "#7fa1c9" }}>Build from their website</div>
      {Object.keys(run.phases).length === 0 ? <>
        <div className="builder-text">Selverity reads {b.account.website ?? "their website"} and the public web, finds the people to know, matches {b.profile ? <b>{b.profile.name}</b> : "what you sell"} to what it finds, and works out your next steps. Every fact links to its source, and nothing you wrote is changed.</div>
        {researched && <div className="builder-dim">Last researched {shortDate(researched)} · {sources} sources</div>}
      </> : (
        <ol className="phases-list" aria-live="polite">
          {PHASES.filter(([p]) => run.phases[p]).map(([p, label]) => { const s = run.phases[p]!; return (
            <li key={p} style={{ color: LOOK[s.state][1] }} className={s.state}><Icon name={LOOK[s.state][0]} size={16} /><span>{label}{s.state === "failed" && <span className="builder-err">{s.error}</span>}{s.state === "skipped" && " (skipped)"}</span></li>
          ); })}
        </ol>
      )}
      {run.active && <div className="builder-dim">This takes a few minutes. You can use other screens, but keep this tab open.</div>}
      {b.canEdit && b.claude && !run.active && <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {failed.length > 0 && <button className="btn light" onClick={() => void runBuild(b.account.id, retry, refresh)}>Try the failed parts again</button>}
        <button className={`btn ${failed.length ? "" : "light"}`} onClick={() => void runBuild(b.account.id, ALL, refresh)}><Icon name="spark" />{researched ? "Research again" : "Build the plan"}</button>
      </div>}
      {!b.claude && <div className="builder-dim">Claude is turned off on this server, so research can't run. You can fill in the plan and white space yourself.</div>}
      {b.canEdit && <>
        <button type="button" className="builder-link" aria-expanded={paste} onClick={() => setPaste(!paste)}>{paste ? "Hide" : b.pasted ? "Edit the LinkedIn and other notes you added" : "Add what you see on LinkedIn"}</button>
        {paste && <>
          <div className="builder-dim">LinkedIn doesn't let apps read it for you. Open <a href={company} target="_blank" rel="noreferrer">the company</a> or <a href={people} target="_blank" rel="noreferrer">its people</a>, then paste what matters here: profiles, posts, a Sales Navigator list, or your own notes.</div>
          <textarea rows={6} value={notes} maxLength={30000} onChange={(e) => setNotes(e.target.value)} aria-label="LinkedIn and other notes" />
          <button className="btn" disabled={save.isPending || run.active || notes === b.pasted} onClick={() => save.mutate()}>{b.claude ? "Save and update the plan" : "Save the notes"}</button>
        </>}
        {save.error && <div className="error">{(save.error as Error).message}</div>}
      </>}
    </section>
  );
}

type Save = (path: string, method: string, body?: unknown) => Promise<unknown>;

/** Win or expand, and which line of business this plan sells. */
export function MotionBar({ b, save }: { b: Build; save: Save }) {
  const m = useMutation({ mutationFn: (body: unknown) => save("", "PATCH", body) });
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
      <div className="seg" role="group" aria-label="What this plan is for">
        {(["win", "expand"] as const).map((k) => <button key={k} aria-pressed={b.motion === k} aria-selected={b.motion === k} disabled={!b.canEdit || m.isPending} onClick={() => m.mutate({ motion: k })}>{k === "win" ? "Win a new client" : "Expand a client"}</button>)}
      </div>
      {b.profiles.length > 1 ? (
        <label className="note" style={{ display: "flex", gap: 8, alignItems: "center" }}>Selling
          <select value={b.profile?.id} disabled={!b.canEdit || m.isPending} onChange={(e) => m.mutate({ profileId: e.target.value })}>{b.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      ) : b.profile && <span className="note">Selling <b style={{ color: "var(--ink)" }}>{b.profile.name}</b></span>}
      <Link to="/what-we-sell" className="note" style={{ textDecoration: "underline" }}>{b.profile ? "See or change what you sell" : "Set up what you sell"}</Link>
      {m.error && <span className="error">{(m.error as Error).message}</span>}
    </div>
  );
}

/** The path: what to do now, then everything after it, and what already happened. */
export function PathTab({ b, save, openTab }: { b: Build; save: Save; openTab: (t: "space") => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const mark = useMutation({ mutationFn: (v: { key: string; done: boolean }) => save("", "PATCH", { mark: v }) });
  const commit = useMutation({ mutationFn: (key: string) => save(`/path/${key}/commit`, "POST"), onSuccess: (_r, key) => setAdded((s) => new Set(s).add(key)) });
  const now = b.path.find((s) => s.state === "now");
  const done = b.path.filter((s) => s.state === "done").length;
  const play = b.plays[0] && b.cells.find((c) => c.unit === b.plays[0]!.unit && c.productId === b.plays[0]!.productId);
  const actions = (s: PathStep) => b.canEdit && (
    <div className="evbtns">
      {s.state !== "done" && <button className={`btn ${s.state === "now" ? "primary" : ""}`} disabled={commit.isPending || added.has(s.key)} onClick={() => commit.mutate(s.key)}>{added.has(s.key) ? "Added to your plan of attack" : "Add to my plan of attack"}</button>}
      {!s.buyerProof && <button className="btn" disabled={mark.isPending} onClick={() => mark.mutate({ key: s.key, done: s.state !== "done" })}>{s.state === "done" ? "Not done yet" : "Mark as done"}</button>}
    </div>
  );
  const body = (s: PathStep) => <>
    <p>{s.action}</p>
    {s.who && <p className="note">Who: <b style={{ color: "var(--ink)" }}>{s.who}</b></p>}
    {s.say && <div className="quote">{s.say}</div>}
    <p className="note">Done when: {s.doneWhen.replace(/^./, (c) => c.toLowerCase())}{s.buyerProof && " Only the buyer's own words clear this step."}</p>
  </>;
  return <>
    {(mark.error || commit.error) && <div className="error">{((mark.error ?? commit.error) as Error).message}</div>}
    {now ? (
      <section className="card path-now">
        <div className="lbl" style={{ color: "var(--green)" }}>Do this next · step {b.path.indexOf(now) + 1} of {b.path.length}</div>
        <h2>{now.title}</h2>{body(now)}<p className="note">{now.why}</p>{actions(now)}
      </section>
    ) : <div className="success">Every step on this path is done.</div>}
    {play && (
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div className="card-head" style={{ marginBottom: 0 }}><h2>Lead with {play.product}</h2><FitPill c={play} /></div>
        <div className="note">{play.unit}{play.useCase ? `. ${play.useCase}` : ""}</div>
        <Reasons c={play} foundOnly />
        <button className="linkbtn" style={{ alignSelf: "flex-start" }} onClick={() => openTab("space")}>See all the white space</button>
      </section>
    )}
    <section className="card">
      <div className="card-head"><h2>{b.motion === "win" ? "From prospect to client" : "From first purchase to the next"}</h2><span className="note">{done} of {b.path.length} done</span></div>
      <ol className="path">
        {b.path.map((s, i) => (
          <li key={s.key} className={s.state}>
            <button aria-expanded={open === s.key} onClick={() => setOpen(open === s.key ? null : s.key)}>
              <span className="path-dot" aria-hidden="true">{s.state === "done" ? <Icon name="check" size={14} /> : i + 1}</span>
              <span className="path-title">{s.title}</span>
              {s.state === "done" ? <Pill kind="verified">Done</Pill> : s.state === "now" ? <Pill kind="commit">Now</Pill> : null}
            </button>
            {open === s.key && <div className="path-body">{body(s)}{actions(s)}</div>}
          </li>
        ))}
      </ol>
    </section>
  </>;
}

const FIT_LABEL: Record<Fit, [string, string]> = { strong: ["verified", "Strong fit"], possible: ["claimed", "Possible fit"], weak: ["missing", "Poor fit"], unknown: ["missing", "Nothing found yet"] };
const STATUS_LABEL: Record<SpaceStatus, string> = { open: "Open", in_pipeline: "In a deal now", owned: "They own it", not_fit: "Not a fit", unknown: "Don't know yet" };
function FitPill({ c }: { c: SpaceCell }) { return <Pill kind={FIT_LABEL[c.fit][0]}>{FIT_LABEL[c.fit][1]}</Pill>; }

function Reasons({ c, foundOnly }: { c: SpaceCell; foundOnly?: boolean }) {
  return (
    <ul className="reasons">
      {c.signals.filter((s) => s.found || !foundOnly).map((s) => (
        <li key={s.text} className={s.found ? "found" : undefined}><Icon name={s.found ? "check" : "dash"} size={15} />
          <div><span>{s.text}</span>{s.found && <div className="note">"{s.found.quote}" {s.found.url ? <a href={s.found.url} target="_blank" rel="noreferrer">{s.found.title}</a> : s.found.title}</div>}</div></li>
      ))}
      {c.misfit && <li className="against"><Icon name="alert" size={15} /><div><span>Points against it</span><div className="note">"{c.misfit.quote}" {c.misfit.url ? <a href={c.misfit.url} target="_blank" rel="noreferrer">{c.misfit.title}</a> : c.misfit.title}</div></div></li>}
    </ul>
  );
}

const cellClass = (c: SpaceCell | undefined) => (!c ? "unknown" : c.status === "open" ? (c.fit === "strong" ? "strong" : "possible") : c.status);
const cellText = (c: SpaceCell | undefined) => !c || c.status === "unknown" ? "?" : c.status === "owned" ? "Own" : c.status === "in_pipeline" ? "In deal" : c.status === "not_fit" ? "No fit" : c.fit === "strong" ? "Strong" : c.coveredBy ? "In bundle" : c.fit === "possible" ? "Possible" : "Open";

/** Business units down, what we sell across. Click a cell to see why, and to correct it. */
export function WhiteSpaceTab({ b, save, refresh }: { b: Build; save: Save; refresh: () => void }) {
  const run = useRun(b.account.id);
  const [sel, setSel] = useState<{ unit: string; productId: string } | null>(b.plays[0] ?? null);
  const [unit, setUnit] = useState("");
  const [extra, setExtra] = useState<string[]>([]);
  const units = [...b.units, ...extra.filter((e) => !b.units.some((u) => u.name === e)).map((name) => ({ name, note: null }))];
  if (!b.profile || !b.profile.products.length) return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-start" }}><h2>Say what you sell first</h2>
      <div className="note">White space is what you sell against each part of the account. Add your products, or start from a ready-made profile.</div><Link className="btn primary" to="/what-we-sell">Set up what you sell</Link></section>
  );
  const rows = units.length ? units : [{ name: "Company-wide", note: null }];
  const find = (u: string, p: string) => b.cells.find((c) => c.unit === u && c.productId === p);
  const product = sel && b.profile.products.find((p) => p.id === sel.productId);
  const open = b.cells.filter((c) => c.status === "open").reduce((a, c) => a + c.amount, 0);
  return <>
    {b.fitStale && !run.active && b.claude && b.canEdit && (
      <section className="card warm" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}><span style={{ flex: "1 1 300px", fontSize: 14 }}>{b.fitCheckedAt ? "What you sell, or the research, has changed since this was last checked." : `The research hasn't been checked against ${b.profile.name} yet.`}</span>
        <button className="btn primary" onClick={() => void runBuild(b.account.id, ["fit", "path"], refresh)}>{b.fitCheckedAt ? "Check the fit again" : "Check the fit"}</button></section>
    )}
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      <div className="card-head" style={{ marginBottom: 0 }}><h2>Where {b.profile.name} fits</h2><span className="note">{open ? `${moneyK(open)} open` : "Add typical deal sizes to see it in dollars"}</span></div>
      <div className="space-scroll"><table className="space">
        <thead><tr><th scope="col">Business unit</th>{b.profile.products.map((p) => <th key={p.id} scope="col">{p.name}</th>)}</tr></thead>
        <tbody>{rows.map((u) => (
          <tr key={u.name}><th scope="row">{u.name}{u.note && <span className="note">{u.note}</span>}</th>
            {b.profile!.products.map((p) => { const c = find(u.name, p.id); const on = sel?.unit === u.name && sel.productId === p.id; return (
              <td key={p.id}><button className={`cell ${cellClass(c)}`} aria-pressed={on} aria-label={`${u.name}, ${p.name}: ${cellText(c) === "?" ? "nothing found yet" : cellText(c)}`} onClick={() => setSel({ unit: u.name, productId: p.id })}>
                {cellText(c)}{c && c.amount > 0 && <small>{moneyK(c.amount)}</small>}</button></td>
            ); })}</tr>
        ))}</tbody>
      </table></div>
      {b.canEdit && <form className="evbtns" onSubmit={(e) => { e.preventDefault(); const n = unit.trim(); if (n) { setExtra([...extra, n]); setSel({ unit: n, productId: b.profile!.products[0]!.id }); setUnit(""); } }}>
        <input aria-label="Business unit to add" placeholder="Add a business unit" maxLength={80} value={unit} onChange={(e) => setUnit(e.target.value)} /><button className="btn" disabled={!unit.trim()}>Add</button></form>}
    </section>
    {sel && product && <CellDetail key={`${sel.unit}|${sel.productId}`} unit={sel.unit} product={product} c={find(sel.unit, sel.productId)} b={b} save={save} />}
  </>;
}

function CellDetail({ unit, product, c, b, save }: { unit: string; product: NonNullable<Build["profile"]>["products"][number]; c: SpaceCell | undefined; b: Build; save: Save }) {
  const [status, setStatus] = useState<SpaceStatus>(c?.status ?? "unknown");
  const [amount, setAmount] = useState(c?.amount ? String(c.amount) : "");
  useEffect(() => { setStatus(c?.status ?? "unknown"); setAmount(c?.amount ? String(c.amount) : ""); }, [c?.status, c?.amount]);
  const m = useMutation({ mutationFn: () => save("/cell", "PUT", { unit, productId: product.id, status, amount: amount ? Number(amount.replace(/[^0-9.]/g, "")) : null }) });
  const search = (title: string) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${title} ${b.account.name}`)}`;
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="card-head" style={{ marginBottom: 0 }}><h2>{product.name} · {unit}</h2>{c && <FitPill c={c} />}</div>
      <div className="note">{product.about}</div>
      {c?.useCase && <div style={{ fontSize: 14 }}><b>What they'd use it for:</b> {c.useCase}</div>}
      {c?.coveredBy && <div className="note">{c.coveredBy} already includes this, so its size isn't counted twice.</div>}
      {c && <div><b style={{ fontSize: 14 }}>{c.found} of {c.of} signals found</b><Reasons c={c} /></div>}
      {c?.question && <div className="quote">{c.question}</div>}
      <div style={{ fontSize: 14 }}><b>Look on LinkedIn for:</b> {product.buyers.length ? product.buyers.map((t, i) => <span key={t}>{i > 0 && ", "}<a href={search(t)} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>{t}</a></span>) : "add buyer titles to this product"}</div>
      {product.proof.length > 0 && <div style={{ fontSize: 14 }}><b>Proof you can share:</b><ul style={{ margin: "4px 0 0", paddingLeft: 18, lineHeight: 1.6 }}>{product.proof.map((x) => <li key={x.text}>{x.url ? <a href={x.url} target="_blank" rel="noreferrer">{x.text}</a> : x.text}</li>)}</ul></div>}
      {b.canEdit && <form className="cell-edit" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <label className="field">Where it stands<select value={status} onChange={(e) => setStatus(e.target.value as SpaceStatus)}>{(Object.keys(STATUS_LABEL) as SpaceStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></label>
        <label className="field">Size ($ a year)<input inputMode="numeric" value={amount} placeholder="Optional" onChange={(e) => setAmount(e.target.value)} /></label>
        <button className="btn primary" disabled={m.isPending}>{m.isPending ? "Saving…" : "Save"}</button>
        {c?.setByHand && <span className="note">Set by hand. Research won't change it.</span>}
      </form>}
      {m.error && <div className="error">{(m.error as Error).message}</div>}
    </section>
  );
}

/** Start a plan from nothing but a web address. */
export function NewPlanForm({ onCreated, onCancel }: { onCreated: (id: string, existing: boolean) => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const [website, setWebsite] = useState("");
  const m = useMutation({ mutationFn: () => api<{ id: string; existing: boolean }>("/accounts/from-website", { method: "POST", body: JSON.stringify({ website }) }),
    onSuccess: (r) => { for (const k of ["accounts", "accounts-home", "accounts-overview"]) void qc.invalidateQueries({ queryKey: [k] }); onCreated(r.id, r.existing); } });
  return (
    <form className="card" style={{ display: "flex", flexDirection: "column", gap: 12, borderColor: "#afc5e0" }} onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <div><h2>New account plan</h2><div className="note">Give their website. Selverity researches the company and builds the plan, the white space and your next steps.</div></div>
      <div className="evbtns"><input autoFocus aria-label="Their website" placeholder="company.com" maxLength={300} value={website} onChange={(e) => setWebsite(e.target.value)} style={{ flex: "1 1 260px" }} />
        <button className="btn primary" disabled={!website.trim() || m.isPending}>{m.isPending ? "Starting…" : "Build the plan"}</button><button type="button" className="btn" onClick={onCancel}>Cancel</button></div>
      {m.error && <div className="error" role="alert">{(m.error as Error).message}</div>}
    </form>
  );
}
