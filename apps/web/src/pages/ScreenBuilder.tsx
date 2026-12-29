import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { filterText, PROPOSAL_COLUMNS, rolesText, DEFAULT_COLUMNS, SCREEN_OF, SCREEN_VIEWS, type Screen, type ScreenField } from "@verity/core";
import { api, ApiError, type Me } from "../api";
import { AskNote, ScreenView, type ShownScreen } from "../components/ScreenView";
import { Icon, Pill, Skeleton, shortDate } from "../components/ui";

interface Saved extends Screen { id: string; liveVersion: number | null; liveName: string; version: number; at: string; by: string }
interface Version extends Screen { version: number; at: string; by: string }
interface State { claude: boolean; examples: string[]; rules: string[]; limits: { columns: number }; roles: { key: string; label: string }[]; fields: (ScreenField & { group: boolean })[]; screens: Saved[] }
interface Reply { by: "claude" | "app"; notice: string | null; reply: string; rule: string | null; screen: Screen | null }
interface Turn { prompt: string; reply?: Reply; error?: string }
/** What's being worked on, and the saved version it started from. */
interface Working { id: string | null; base: number; screen: Screen }

const errorText = (e: unknown) => [(e as Error).message, ...((e as ApiError).problems ?? [])].join(". ").replace(/\.\. /g, ". ");

function Versions({ s, open, onDone }: { s: Saved; open: (v: Version) => void; onDone: (msg: string) => void }) {
  const q = useQuery({ queryKey: ["screen-versions", s.id, s.version], queryFn: () => api<Version[]>(`/screens/${s.id}/versions`) });
  const live = useMutation({ mutationFn: (version: number) => api(`/screens/${s.id}/live`, { method: "POST", body: JSON.stringify({ version }) }), onSuccess: (_r, v) => onDone(`Version ${v} of ${s.name} is live.`) });
  if (!q.data) return <Skeleton height={60} />;
  return (
    <ul className="jhist">{q.data.map((v) => (
      <li key={v.version}><b>Version {v.version}</b>{v.version === s.liveVersion ? " · live now" : ""} · {v.name}, {shortDate(v.at)} by {v.by}
        <div className="vacts"><button className="linkbtn" onClick={() => open(v)}>Look at it</button>{v.version !== s.liveVersion && <button className="linkbtn" disabled={live.isPending} onClick={() => live.mutate(v.version)}>Make it live</button>}</div></li>
    ))}{live.error && <li className="error" role="alert">{errorText(live.error)}</li>}</ul>
  );
}

/**
 * Build a screen: say what you want to see, look at it on real deals, adjust it by asking or by hand, and publish it to
 * the menu. Only for people with Vibe access, because a screen reaches the whole company.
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

  const start = (s: Saved, v: Screen = s) => { setTurns([]); setDone(null); setWork({ id: s.id, base: s.version, screen: { name: v.name, roles: v.roles, def: v.def } }); window.scrollTo({ top: 0 }); };
  // "Change this screen" opens on that screen, once.
  const edit = params.get("edit");
  useEffect(() => { const s = edit && q.data?.screens.find((x) => x.id === edit); if (s) { start(s); setParams({}, { replace: true }); } }, [edit, q.data]);

  const preview = useQuery({ queryKey: ["screen-preview", screen?.def, screen?.roles, !!screen?.name.trim()], enabled: !!screen, placeholderData: keepPreviousData,
    queryFn: () => api<{ problems: string[]; result: ShownScreen | null }>("/screens/preview", { method: "POST", body: JSON.stringify(screen) }) });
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
  const change = (p: Partial<Screen>) => { save.reset(); setWork((w) => w && { ...w, screen: { ...w.screen, ...p } }); };
  const def = (p: Partial<Screen["def"]>) => change({ def: { ...screen!.def, ...p } });
  const toggle = (xs: string[], x: string) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);
  const problems = preview.data?.problems ?? [];

  return (
    <div className="vibe">
      <div className="page-head"><div><h1>{work?.id ? "Change a screen" : "Build a screen"}</h1>
        <div className="note">Say what you want to see. You get it on real deals, and nobody else does until you publish it.</div></div></div>
      {done && <div className="okmsg" role="status"><Icon name="check" size={14} /> {done.text} {done.id && <Link to={`/screens/${done.id}`}>Open it</Link>}</div>}

      <section className="card builder">
        {!turns.length && !screen && <div className="vstart"><h2>What do you want to see?</h2><div className="starters">{d.examples.map((x) => <button key={x} onClick={() => send(x)}>{x}</button>)}</div></div>}
        <div aria-live="polite">{turns.slice(-3).map((t, i) => (
          <div key={turns.length - i} className="vturn"><h2 className="prompt">{t.prompt}</h2>
            {t.error ? <div className="error">{t.error}</div> : !t.reply ? <div className="thinking"><Icon name="spark" size={16} />Building it…</div>
              : <>{t.reply.notice && <div className="note">{t.reply.notice}</div>}<p className={t.reply.rule ? "ruled" : undefined}>{t.reply.rule && <Icon name="alert" size={16} />}{t.reply.reply}</p></>}
          </div>))}</div>
        <form className="chatin" onSubmit={(e) => { e.preventDefault(); send(text); }}>
          <textarea ref={box} aria-label={screen ? "Describe a change to this screen" : "Describe a screen"} rows={2} value={text} maxLength={2000} placeholder={screen ? "Change it: \"only over $100k\", \"make it a board by owner\"" : "Which deals or proposals, and how you'd like to see them"}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text); } }} />
          <button className="btn primary" disabled={!text.trim() || ask.isPending}>{screen ? "Change it" : "Build it"}</button>
        </form>
        {!d.claude && <div className="note">Claude isn&rsquo;t connected here, so Selverity reads your words with rules. It tells you any words it didn&rsquo;t use.</div>}
      </section>

      {screen && work && (
        <section className="card sdraft" aria-label="Your screen">
          <div className="sedit">
            <label className="field">Name<input value={screen.name} maxLength={60} onChange={(e) => change({ name: e.target.value })} /></label>
            <div className="seg" role="group" aria-label="Rows">{SCREEN_OF.map((o) => { const on = (screen.def.of ?? "deals") === o.key; return <button key={o.key} aria-pressed={on} className={on ? "on" : undefined}
              onClick={() => !on && def({ of: o.key, columns: o.key === "proposals" ? [...PROPOSAL_COLUMNS, "p.summary"] : [...DEFAULT_COLUMNS], sort: null })}>{o.label}</button>; })}</div>
            <div className="seg" role="group" aria-label="Layout">{SCREEN_VIEWS.map((v) => <button key={v.key} aria-pressed={screen.def.view === v.key} className={screen.def.view === v.key ? "on" : undefined}
              onClick={() => def({ view: v.key, ...(v.key === "board" && !screen.def.groupBy ? { groupBy: screen.def.of === "proposals" ? "p.status" : "stage" } : {}) })}>{v.label}</button>)}</div>
            <label className="field">Group by<select value={screen.def.groupBy ?? ""} onChange={(e) => def({ groupBy: e.target.value || null })}>{screen.def.view !== "board" && <option value="">Nothing</option>}{d.fields.filter((f) => f.group).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></label>
          </div>
          <div className="schips"><span className="lbl">Shows</span>
            {!screen.def.filters.some((f) => f.field === "status") && <span className="chip">{screen.def.of === "proposals" ? "Proposals on open deals" : "Open deals"}</span>}
            {screen.def.filters.map((f, i) => <span key={i} className="chip">{filterText(f, d.fields)}<button aria-label={`Remove ${filterText(f, d.fields)}`} onClick={() => def({ filters: screen.def.filters.filter((_, j) => j !== i) })}><Icon name="close" size={12} /></button></span>)}
          </div>
          <div className="sfolds">
            {screen.def.view !== "number" && <details><summary>Columns: {screen.def.columns.map((c) => d.fields.find((f) => f.key === c)?.label ?? c).join(", ") || "none"}</summary>
              <div className="schecks">{d.fields.filter((f) => !["name", "mine", "status"].includes(f.key)).map((f) => { const on = screen.def.columns.includes(f.key); return (
                <label key={f.key}><input type="checkbox" checked={on} disabled={!on && screen.def.columns.length >= d.limits.columns} onChange={() => def({ columns: toggle(screen.def.columns, f.key) })} />{f.label}</label>); })}</div></details>}
            <details><summary>In the menu for: {rolesText(screen.roles)}</summary>
              <div className="schecks">{d.roles.map((r) => <label key={r.key}><input type="checkbox" checked={screen.roles.includes(r.key)} onChange={() => change({ roles: toggle(screen.roles, r.key) })} />{r.label}</label>)}</div>
              <div className="note">Tick nobody to give it to everyone. Each person still sees only their own deals, and leaders their team&rsquo;s.</div></details>
          </div>
          {screen.def.ask && screen.def.view !== "number" && <div className="saskrow"><AskNote ask={screen.def.ask} /><button className="linkbtn" onClick={() => def({ ask: null })}>Remove the button</button></div>}
          <div className="vacts">
            <button className="btn primary" disabled={save.isPending || problems.length > 0 || !preview.data} onClick={() => save.mutate(true)}>Publish</button>
            <button className="btn" disabled={save.isPending || problems.length > 0 || !preview.data} onClick={() => save.mutate(false)}>Save as a draft</button>
            <button className="btn" onClick={() => { setWork(null); setTurns([]); save.reset(); box.current?.focus(); }}>Discard</button>
          </div>
          {save.error && <div className="error" role="alert">{errorText(save.error)}</div>}
          {problems.length > 0 && <div className="error">{problems.join(" ")}</div>}
          {preview.error && <div className="error">{errorText(preview.error)}</div>}
          <div className="spreview"><div className="lbl">Preview, on the deals you can see</div>
            {preview.data?.result ? <ScreenView def={screen.def} fields={d.fields} s={preview.data.result} preview /> : preview.isLoading && <Skeleton height={200} />}</div>
        </section>
      )}

      {!screen && d.screens.length > 0 && (
        <section className="card"><div className="card-head"><h2>Your company&rsquo;s screens</h2></div>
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
      {!screen && <details className="note"><summary>The {d.rules.length} rules every screen follows</summary><ul className="jrules">{d.rules.map((r) => <li key={r}><Icon name="check" size={13} /> {r}</li>)}</ul></details>}
    </div>
  );
}
