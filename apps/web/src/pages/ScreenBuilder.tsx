import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { blockName, filterText, isDealLike, rolesText, SCREEN_VIEWS, type AppBlock, type AppDef, type BuiltApp, type RecordsBlock, type ScreenField, type ScreenOf } from "@verity/core";
import { api, ApiError, type Me } from "../api";
import { AppView, partLabel } from "../components/AppView";
import { AskNote, type ShownScreen } from "../components/ScreenView";
import { Icon, Pill, Skeleton, shortDate } from "../components/ui";

interface Saved extends BuiltApp { id: string; liveVersion: number | null; liveName: string; version: number; at: string; by: string }
interface Version extends BuiltApp { version: number; at: string; by: string }
interface Source { key: ScreenOf; label: string; one: string; columns: string[]; sort: RecordsBlock["sort"]; group: string; fields: (ScreenField & { group: boolean })[] }
interface Named { key: string; label: string; about: string }
interface State { claude: boolean; examples: string[]; rules: string[]; limits: { columns: number; rowActions: number }; roles: { key: string; label: string }[]; sources: Source[]; features: Named[]; actions: Named[]; screens: Saved[] }
interface Reply { by: "claude" | "app"; notice: string | null; reply: string; rule: string | null; screen: BuiltApp | null }
interface Turn { prompt: string; reply?: Reply; error?: string }
/** What's being worked on, and the saved version it started from. */
interface Working { id: string | null; base: number; screen: BuiltApp }

const errorText = (e: unknown) => [(e as Error).message, ...((e as ApiError).problems ?? [])].join(". ").replace(/\.\. /g, ". ");

const sourceOf = (d: State, of?: ScreenOf) => d.sources.find((x) => x.key === (of ?? "deals"))!;
const recordsOf = (s: Source): RecordsBlock => ({ kind: "records", of: s.key, view: "list", filters: [], columns: [...s.columns], groupBy: null, sort: s.sort, ask: null });
const flip = (xs: string[], x: string) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

/** Changes one part by hand. */
function PartEditor({ b, d, set }: { b: AppBlock; d: State; set: (b: AppBlock) => void }) {
  const tab = <label className="field">Tab<input value={b.tab ?? ""} maxLength={30} placeholder="None" onChange={(e) => set({ ...b, tab: e.target.value || null })} /></label>;
  if (b.kind === "feature") return <div className="sedit"><label className="field">Feature<select value={b.feature} onChange={(e) => set({ ...b, feature: e.target.value })}>{d.features.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></label>{tab}</div>;
  if (b.kind === "text") return <div className="sedit"><label className="field">Text<textarea rows={4} maxLength={2000} value={b.text} onChange={(e) => set({ ...b, text: e.target.value })} /></label>{tab}</div>;
  if (b.kind === "action") return <div className="sedit"><label className="field">Does<select value={b.action} onChange={(e) => set({ ...b, action: e.target.value })}>{d.actions.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}</select></label>
    <label className="field">Button says<input value={b.label ?? ""} maxLength={60} placeholder={d.actions.find((a) => a.key === b.action)?.label} onChange={(e) => set({ ...b, label: e.target.value || null })} /></label>{tab}
    <label className="acheck"><input type="checkbox" checked={!!b.open} onChange={(e) => set({ ...b, open: e.target.checked })} />Show the form itself</label></div>;
  const src = sourceOf(d, b.of), fields = src.fields, label = (k: string) => fields.find((f) => f.key === k)?.label ?? k;
  return <>
    <div className="sedit">
      <label className="field">Title<input value={b.title ?? ""} maxLength={60} placeholder={src.label} onChange={(e) => set({ ...b, title: e.target.value || null })} /></label>
      <label className="field">Records<select value={src.key} onChange={(e) => { const n = recordsOf(sourceOf(d, e.target.value as ScreenOf)); set({ ...n, title: b.title, tab: b.tab, actions: b.actions, view: b.view, groupBy: b.view === "board" ? sourceOf(d, n.of).group : null }); }}>{d.sources.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select></label>
      <div className="seg" role="group" aria-label="Layout">{SCREEN_VIEWS.map((v) => <button key={v.key} aria-pressed={b.view === v.key} className={b.view === v.key ? "on" : undefined}
        onClick={() => set({ ...b, view: v.key, ...(v.key === "board" && !b.groupBy ? { groupBy: src.group } : {}) })}>{v.label}</button>)}</div>
      <label className="field">Group by<select value={b.groupBy ?? ""} onChange={(e) => set({ ...b, groupBy: e.target.value || null })}>{b.view !== "board" && <option value="">Nothing</option>}{fields.filter((f) => f.group).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></label>{tab}
    </div>
    <div className="schips"><span className="lbl">Shows</span>
      {isDealLike(b) ? !b.filters.some((f) => f.field === "status") && <span className="chip">{b.of === "proposals" ? "Proposals on open deals" : "Open deals"}</span> : !b.filters.length && <span className="chip">All of them</span>}
      {b.filters.map((f, i) => <span key={i} className="chip">{filterText(f, fields)}<button aria-label={`Remove ${filterText(f, fields)}`} onClick={() => set({ ...b, filters: b.filters.filter((_, j) => j !== i) })}><Icon name="close" size={12} /></button></span>)}
    </div>
    <div className="sfolds">
      {b.view !== "number" && <details><summary>Columns: {b.columns.map(label).join(", ") || "none"}</summary>
        <div className="schecks">{fields.filter((f) => !["name", "mine", "status"].includes(f.key)).map((f) => { const on = b.columns.includes(f.key); return (
          <label key={f.key}><input type="checkbox" checked={on} disabled={!on && b.columns.length >= d.limits.columns} onChange={() => set({ ...b, columns: flip(b.columns, f.key) })} />{f.label}</label>); })}</div></details>}
      {b.view !== "number" && <details><summary>Buttons on each row: {(b.actions ?? []).map((a) => d.actions.find((x) => x.key === a)?.label ?? a).join(", ") || "none"}</summary>
        <div className="schecks">{d.actions.map((a) => { const on = (b.actions ?? []).includes(a.key); return <label key={a.key} title={a.about}><input type="checkbox" checked={on} disabled={!on && (b.actions?.length ?? 0) >= d.limits.rowActions} onChange={() => set({ ...b, actions: flip(b.actions ?? [], a.key) })} />{a.label}</label>; })}</div></details>}
    </div>
    {b.ask && b.view !== "number" && <div className="saskrow"><AskNote ask={b.ask} /><button className="linkbtn" onClick={() => set({ ...b, ask: null })}>Remove the button</button></div>}
  </>;
}

/** Everything Selverity has, to add by hand. */
function AddPart({ d, add }: { d: State; add: (b: AppBlock) => void }) {
  const pick = (label: string, of: { key: string; label: string }[], make: (key: string) => AppBlock) => <label className="field">{label}<select value="" onChange={(e) => add(make(e.target.value))}><option value="" disabled>Choose</option>{of.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></label>;
  return <div className="sedit">{pick("Records", d.sources, (k) => recordsOf(sourceOf(d, k as ScreenOf)))}{pick("A feature", d.features, (feature) => ({ kind: "feature", feature }))}{pick("A button", d.actions, (action) => ({ kind: "action", action }))}
    <button className="btn" onClick={() => add({ kind: "text", text: "" })}>Text</button></div>;
}

function Versions({ s, open, onDone }: { s: Saved; open: (v: Version) => void; onDone: (msg: string) => void }) {
  const q = useQuery({ queryKey: ["screen-versions", s.id, s.version], queryFn: () => api<Version[]>(`/screens/${s.id}/versions`) });
  const live = useMutation({ mutationFn: (version: number) => api(`/screens/${s.id}/live`, { method: "POST", body: JSON.stringify({ version }) }), onSuccess: (_r, v) => onDone(`Version ${v} of ${s.name} is live.`) });
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  if (!q.data) return <Skeleton height={60} />;
  return (
    <ul className="jhist">{q.data.map((v) => (
      <li key={v.version}><b>Version {v.version}</b>{v.version === s.liveVersion ? " · live now" : ""} · {v.name}, {shortDate(v.at)} by {v.by}
        <div className="vacts"><button className="linkbtn" onClick={() => open(v)}>Look at it</button>{v.version !== s.liveVersion && <button className="linkbtn" disabled={live.isPending} onClick={() => live.mutate(v.version)}>Make it live</button>}</div></li>
    ))}{live.error && <li className="error" role="alert">{errorText(live.error)}</li>}</ul>
  );
}

/**
 * Build an app from anything Selverity has: say what you want, look at it on real records, adjust it by asking or by
 * hand, and publish it to the menu. Only for people with Vibe access, because an app reaches the whole company.
 */
export function ScreenBuilder({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ["screens-build"], queryFn: () => api<State>("/screens/build") });
  const [turns, setTurns] = useState<Turn[]>([]);
  const [work, setWork] = useState<Working | null>(null);
  const [text, setText] = useState((params.get("ask") ?? "").slice(0, 2000));
  const [done, setDone] = useState<{ text: string; id?: string } | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const screen = work?.screen ?? null;

  const start = (s: Saved, v: BuiltApp = s) => { setTurns([]); setDone(null); setWork({ id: s.id, base: s.version, screen: { name: v.name, roles: v.roles, def: v.def } }); window.scrollTo({ top: 0 }); };
  // "Change this screen" opens on that screen, once.
  const edit = params.get("edit");
  useEffect(() => { const s = edit && q.data?.screens.find((x) => x.id === edit); if (s) { start(s); setParams({}, { replace: true }); } }, [edit, q.data]);

  const preview = useQuery({ queryKey: ["screen-preview", screen?.def, screen?.roles, !!screen?.name.trim()], enabled: !!screen, placeholderData: keepPreviousData,
    queryFn: () => api<{ problems: string[]; results: (ShownScreen | null)[] | null }>("/screens/preview", { method: "POST", body: JSON.stringify(screen) }).then((r) => ({ ...r, def: screen!.def })) });
  // The last version that could be drawn, with its own results, so a change never mixes the two.
  const [shown, setShown] = useState<{ def: AppDef; results: (ShownScreen | null)[] } | null>(null);
  useEffect(() => { if (preview.data?.results) setShown({ def: preview.data.def, results: preview.data.results }); }, [preview.data]);
  useEffect(() => { if (!work) { setShown(null); setEditing(null); } }, [work]);
  const [editing, setEditing] = useState<number | null>(null);
  const last = (r: Partial<Turn>) => setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, ...r } : x)));
  const ask = useMutation({
    mutationFn: ({ message, before }: { message: string; before: Turn[] }) => api<Reply>("/screens/propose", { method: "POST", body: JSON.stringify({ message, working: screen,
      history: before.slice(-5).flatMap((t) => (t.reply ? [{ role: "user", text: t.prompt }, { role: "assistant", text: t.reply.reply }] : [])) }) }),
    onSuccess: (r) => { last({ reply: r }); if (r.screen) setWork((w) => ({ id: w?.id ?? null, base: w?.base ?? 0, screen: r.screen! })); },
    onError: (e) => last({ error: errorText(e) }),
  });
  const refresh = () => { for (const k of ["screens-build", "screens", "screen"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const finish = (msg: string, id?: string) => { setDone({ text: msg, id }); setTurns([]); setWork(null); setHistory(null); window.scrollTo({ top: 0 }); refresh(); };
  const save = useMutation({
    mutationFn: (publish: boolean) => api<{ id: string; version: number; live: boolean }>("/screens", { method: "POST", body: JSON.stringify({ ...screen, screenId: work!.id, baseVersion: work!.base, publish }) }),
    onSuccess: (r) => (r.live ? finish(`${screen!.name} is live for ${screen!.roles.length ? rolesText(screen!.roles) : "everyone"}.`, r.id) : finish(`${screen!.name} is saved as a draft. Nobody else sees it until it's published.`)),
  });
  const down = useMutation({ mutationFn: (s: Saved) => api(`/screens/${s.id}/live`, { method: "POST", body: JSON.stringify({ version: null }) }), onSuccess: (_r, s) => finish(`${s.liveName} is out of everyone's menu. You can put it back any time.`) });
  const send = (raw: string) => {
    const message = raw.trim();
    if (!message || ask.isPending) return;
    setDone(null); save.reset(); setText("");
    setTurns((t) => [...t, { prompt: message }]);
    ask.mutate({ message, before: turns });
  };

  if (q.isLoading) return <><Skeleton height={80} /><Skeleton height={240} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Couldn't open the builder"}</div>;
  const d = q.data;
  const change = (p: Partial<BuiltApp>) => { save.reset(); setWork((w) => w && { ...w, screen: { ...w.screen, ...p } }); };
  const blocks = screen?.def.blocks ?? [], setBlocks = (b: AppBlock[]) => change({ def: { blocks: b } }), toggle = flip;
  const move = (i: number, by: number) => { const b = [...blocks]; [b[i], b[i + by]] = [b[i + by]!, b[i]!]; setEditing(null); setBlocks(b); };
  const problems = preview.data?.problems ?? [];

  return (
    <div className="vibe">
      <div className="page-head"><div><h1>{work?.id ? "Change an app" : "Build an app"}</h1>
        <div className="note">Say what you want to see or do. It can use anything in Selverity. Nobody else gets it until you publish.</div></div></div>
      {done && <div className="okmsg" role="status"><Icon name="check" size={14} /> {done.text} {done.id && <Link to={`/screens/${done.id}`}>Open it</Link>}</div>}

      <section className="card builder">
        {!turns.length && !screen && <div className="vstart"><h2>What do you want to build?</h2><div className="starters">{d.examples.map((x) => <button key={x} onClick={() => send(x)}>{x}</button>)}</div></div>}
        <div aria-live="polite">{turns.slice(-3).map((t, i) => (
          <div key={turns.length - i} className="vturn"><h2 className="prompt">{t.prompt}</h2>
            {t.error ? <div className="error">{t.error}</div> : !t.reply ? <div className="thinking"><Icon name="spark" size={16} />Building it…</div>
              : <>{t.reply.notice && <div className="note">{t.reply.notice}</div>}<p className={t.reply.rule ? "ruled" : undefined}>{t.reply.rule && <Icon name="alert" size={16} />}{t.reply.reply}</p></>}
          </div>))}</div>
        <form className="chatin" onSubmit={(e) => { e.preventDefault(); send(text); }}>
          <textarea ref={box} aria-label={screen ? "Describe a change to this app" : "Describe an app"} rows={2} value={text} maxLength={2000} placeholder={screen ? "Change it: \"add my forecast\", \"only over $100k\"" : "What you want to see, and what people should be able to do there"}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text); } }} />
          <button className="btn primary" disabled={!text.trim() || ask.isPending}>{screen ? "Change it" : "Build it"}</button>
        </form>
        {!d.claude && <div className="note">Claude isn&rsquo;t connected here, so Selverity reads your words with rules. It tells you any words it didn&rsquo;t use.</div>}
      </section>

      {screen && work && (
        <section className="card sdraft" aria-label="Your app">
          <div className="sedit">
            <label className="field">Name<input value={screen.name} maxLength={60} onChange={(e) => change({ name: e.target.value })} /></label>
          </div>
          <ol className="aparts" aria-label="Parts">{blocks.map((b, i) => (
            <li key={i}>
              <div className="aphead"><b>{blockName(b)}</b><span className="note">{partLabel(b)}{b.tab ? `, on ${b.tab}` : ""}</span>
                <span className="apacts"><button className="linkbtn" aria-label={`Move ${blockName(b)} up`} disabled={i === 0} onClick={() => move(i, -1)}>Up</button><button className="linkbtn" aria-label={`Move ${blockName(b)} down`} disabled={i === blocks.length - 1} onClick={() => move(i, 1)}>Down</button><button className="linkbtn" aria-label={`Remove ${blockName(b)}`} onClick={() => { setEditing(null); setBlocks(blocks.filter((_, j) => j !== i)); }}>Remove</button><button className="linkbtn" aria-expanded={editing === i} aria-label={`Edit ${blockName(b)}`} onClick={() => setEditing(editing === i ? null : i)}>{editing === i ? "Done" : "Edit"}</button></span></div>
              {editing === i && <PartEditor b={b} d={d} set={(x) => setBlocks(blocks.map((y, j) => (j === i ? x : y)))} />}
            </li>))}</ol>
          <div className="sfolds">
            <details><summary>Add a part</summary><AddPart d={d} add={(b) => { setBlocks([...blocks, b]); setEditing(b.kind === "text" ? blocks.length : null); }} /></details>
            <details><summary>In the menu for: {rolesText(screen.roles)}</summary>
              <div className="schecks">{d.roles.map((r) => <label key={r.key}><input type="checkbox" checked={screen.roles.includes(r.key)} onChange={() => change({ roles: toggle(screen.roles, r.key) })} />{r.label}</label>)}</div>
              <div className="note">Tick nobody to give it to everyone. Each person gets only the features, buttons and records they already have.</div></details>
          </div>
          <div className="vacts">
            <button className="btn primary" disabled={save.isPending || problems.length > 0 || !preview.data} onClick={() => save.mutate(true)}>Publish</button>
            <button className="btn" disabled={save.isPending || problems.length > 0 || !preview.data} onClick={() => save.mutate(false)}>Save as a draft</button>
            <button className="btn" onClick={() => { setWork(null); setTurns([]); save.reset(); box.current?.focus(); }}>Discard</button>
          </div>
          {save.error && <div className="error" role="alert">{errorText(save.error)}</div>}
          {problems.length > 0 && <div className="error">{problems.join(" ")}</div>}
          {preview.error && <div className="error">{errorText(preview.error)}</div>}
          <div className="spreview"><div className="lbl">Preview, with what you can see. Buttons work once it&rsquo;s live.</div>
            {shown ? <AppView def={shown.def} fields={shown.def.blocks.map((b) => (b.kind === "records" ? sourceOf(d, b.of).fields : null))} results={shown.results} preview /> : preview.isLoading && <Skeleton height={200} />}</div>
        </section>
      )}

      {!screen && d.screens.length > 0 && (
        <section className="card"><div className="card-head"><h2>Your company&rsquo;s apps</h2></div>
          <ul className="vlist">{d.screens.map((s) => (
            <li key={s.id} className="vchange">
              <div className="vhead"><b>{s.liveVersion ? s.liveName : s.name}</b><span className="spills">{s.liveVersion ? <Pill kind="verified">Live</Pill> : <Pill kind="missing">Not live</Pill>}{s.liveVersion !== null && s.version > s.liveVersion && <Pill kind="claimed">Newer draft</Pill>}</span></div>
              <div className="note">For {rolesText(s.roles).replace("Everyone", "everyone")}. Last saved {shortDate(s.at)} by {s.by === me.name ? "you" : s.by}.</div>
              <div className="vacts">
                {s.liveVersion && <Link className="btn" to={`/screens/${s.id}`}>Open</Link>}
                <button className="btn" onClick={() => start(s)}>Change</button>
                <button className="btn" aria-expanded={history === s.id} onClick={() => setHistory(history === s.id ? null : s.id)}>Versions</button>
                {s.liveVersion && <button className="btn" disabled={down.isPending} onClick={() => down.mutate(s)}>Take it down</button>}
              </div>
              {history === s.id && <Versions s={s} open={(v) => start(s, v)} onDone={(m) => finish(m, s.id)} />}
            </li>))}</ul>
          {down.error && <div className="error" role="alert">{errorText(down.error)}</div>}
        </section>
      )}
      {!screen && <details className="note"><summary>The {d.rules.length} rules every app follows</summary><ul className="jrules">{d.rules.map((r) => <li key={r}><Icon name="check" size={13} /> {r}</li>)}</ul></details>}
    </div>
  );
}
