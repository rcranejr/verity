import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { APP_ACTIONS, appFeature, appTabs, blockName, filterText, recordSource, type AppBlock, type AppDef, type FeatureBlock, type FeatureSubject, type ScreenField } from "@verity/core";
import { api } from "../api";
import { AskPanel, type OpenPanel } from "./AskPanels";
import { Embedded } from "./Embedded";
import { ScreenView, type ShownRecord, type ShownScreen } from "./ScreenView";
import { Skeleton } from "./ui";

interface About { dealId?: string | null; accountId?: string | null; targetId?: string | null }
interface Options { kind: "deal" | "account"; options: { id: string; label: string }[] }
type Opened = { panel: OpenPanel } | { line: string } | { choose: Options };

/** One of Selverity's actions: asks what it's about if nothing says so, then shows the same form Ask does. */
export function OpenAction({ action, about, close }: { action: string; about?: About; close?: () => void }) {
  const [on, setOn] = useState<About>(about ?? {}), [got, setGot] = useState<Opened | null>(null), [error, setError] = useState<string | null>(null), [done, setDone] = useState<string>(), [round, setRound] = useState(0);
  // Read once each time it opens. Saving refreshes everything else on screen, and must not clear what this just said.
  useEffect(() => {
    let live = true;
    setGot(null); setError(null); setDone(undefined);
    api<Opened>("/ask/open", { method: "POST", body: JSON.stringify({ action, ...on, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }) }).then((r) => live && setGot(r), (e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [action, on, round]);
  return (
    <div className="aopen">
      {error ? <div className="error" role="alert">{error}</div> : !got ? <Skeleton height={90} />
        : "line" in got ? <p className="note" role="status">{got.line}</p>
        : "choose" in got ? <Choose kind={got.choose.kind} options={got.choose.options} label={APP_ACTIONS[action]?.label ?? "Choose"} pick={(id) => setOn({ ...on, [got.choose.kind === "deal" ? "dealId" : "accountId"]: id })} />
        : <AskPanel p={got.panel} cited={[]} done={done} onDone={setDone} />}
      <div className="vacts">{done && <button className="linkbtn" onClick={() => { setOn(about ?? {}); setRound(round + 1); }}>Do another</button>}{close && <button className="linkbtn" onClick={close}>Close</button>}</div>
    </div>
  );
}

function Choose({ kind, options, label, value, pick }: { kind: string; options: { id: string; label: string }[]; label: string; value?: string; pick: (id: string) => void }) {
  return <label className="field apick">{label}: which {kind}?<select value={value ?? ""} onChange={(e) => pick(e.target.value)}><option value="" disabled>Choose {kind === "account" ? "an" : "a"} {kind}</option>{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>;
}

/** One of Selverity's features. When it's about one deal, account or meeting, a row above can choose it, or the person does. */
function Feature({ b, chosen, choose }: { b: FeatureBlock; chosen?: string; choose: (kind: FeatureSubject, id: string) => void }) {
  const f = appFeature(b.feature)!;
  const q = useQuery({ queryKey: ["screens-choices", f.subject], queryFn: () => api<{ id: string; label: string }[]>(`/screens/choices/${f.subject}`), enabled: !!f.subject });
  if (!f.subject) return <Embedded path={f.path} />;
  if (q.isLoading) return <Skeleton height={60} />;
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  const id = chosen ?? q.data?.[0]?.id;
  if (!id) return <div className="empty">{`No ${f.subject}s to show here yet.`}</div>;
  return <><Choose kind={f.subject} label={f.label} options={q.data!.some((o) => o.id === id) ? q.data! : [{ id, label: `This ${f.subject}` }, ...q.data!]} value={id} pick={(x) => choose(f.subject!, x)} />
    <Embedded key={id} path={f.path.replace(":id", id)} /></>;
}

/** Draws an app from its definition. The same parts for a preview and a live app. In a preview nothing can be saved. */
export function AppView({ def, fields, results, preview }: { def: AppDef; /** The fields each records block can show, in block order. */ fields: (ScreenField[] | null)[]; results: (ShownScreen | null)[]; preview?: boolean }) {
  const tabs = appTabs(def), [tab, setTab] = useState(tabs[0]!), [chosen, setChosen] = useState<Partial<Record<FeatureSubject, string>>>({}), [open, setOpen] = useState<string | null>(null);
  const at = tabs.includes(tab) ? tab : tabs[0]!, top = useRef<HTMLDivElement>(null);
  const subjects = def.blocks.flatMap((b) => { const f = b.kind === "feature" ? appFeature(b.feature) : undefined; return f?.subject ? [{ f, tab: b.tab?.trim() || "" }] : []; });
  const show = (kind: FeatureSubject, id: string, go = false) => {
    setChosen((c) => ({ ...c, [kind]: id }));
    const s = subjects.find((x) => x.f.subject === kind);
    if (go && s) { setTab(s.tab); setTimeout(() => top.current?.querySelector(`[data-feature="${s.f.key}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60); }
  };
  const blocks = def.blocks.map((b, i) => ({ b, i })).filter(({ b }) => (b.tab?.trim() || "") === at);
  const rowSubject = (b: AppBlock, r: ShownRecord) => subjects.map(({ f }) => ({ f, id: f.subject === "deal" ? r.dealId : f.subject === "account" ? r.accountId : b.kind === "records" && b.of === "meetings" && r.link?.startsWith("/meetings/") ? r.id : null })).filter((x) => x.id);
  const draw = (b: AppBlock, i: number) => {
    if (b.kind === "text") return <div className="atext">{b.text.split(/\n{2,}/).map((p, k) => <p key={k}>{p}</p>)}</div>;
    if (b.kind === "feature") return <div data-feature={b.feature} inert={preview}><Feature b={b} chosen={chosen[appFeature(b.feature)?.subject ?? "deal"]} choose={show} /></div>;
    if (b.kind === "action") {
      if (b.open) return <section className="card" inert={preview}><h2>{blockName(b)}</h2><OpenAction action={b.action} /></section>;
      const k = `b${i}`;
      return open === k ? <section className="card"><h2>{blockName(b)}</h2><OpenAction action={b.action} close={() => setOpen(null)} /></section> : null;
    }
    const s = results[i], fs = fields[i] ?? [];
    return (
      <section className="card">
        {(def.blocks.length > 1 || b.title) && <div className="card-head"><h2>{blockName(b)}</h2></div>}
        {b.filters.length > 0 && !preview && <div className="note">{b.filters.map((f) => filterText(f, fs).replace("The viewer's own", "Your own")).join(" · ")}</div>}
        {s ? <ScreenView def={b} fields={fs} s={s} preview={preview} more={(r) => [
          ...rowSubject(b, r).map(({ f, id }) => ({ key: f.key, label: f.label, go: () => show(f.subject!, id!, true) })),
          ...(b.actions ?? []).map((a) => ({ key: a, label: APP_ACTIONS[a]?.label ?? a, form: (close: () => void) => <OpenAction key={r.id + a} action={a} about={{ dealId: r.dealId, accountId: r.accountId, targetId: r.id }} close={close} /> })),
        ]} /> : <Skeleton height={120} />}
      </section>
    );
  };
  // Buttons next to each other share a row, and the form each opens sits below it.
  const runs: { b: AppBlock; i: number }[][] = [];
  const isButton = (b: AppBlock) => b.kind === "action" && !b.open;
  for (const x of blocks) { const last = runs.at(-1); if (last && isButton(x.b) && isButton(last[0]!.b)) last.push(x); else runs.push([x]); }
  return (
    <div className="aview" ref={top}>
      {tabs.length > 1 && <div className="seg atabs" role="tablist" aria-label="Tabs">{tabs.map((t) => <button key={t} role="tab" aria-selected={t === at} onClick={() => { setTab(t); setOpen(null); }}>{t || "Main"}</button>)}</div>}
      {runs.map((run) => <div key={run[0]!.i} className="ablock">
        {isButton(run[0]!.b) && <div className="abuttons">{run.map(({ b, i }) => <button key={i} className="btn primary" disabled={preview} aria-expanded={open === `b${i}`} onClick={() => setOpen(open === `b${i}` ? null : `b${i}`)}>{blockName(b)}</button>)}</div>}
        {run.map(({ b, i }) => <div key={i} className={isButton(b) && open !== `b${i}` ? "none" : undefined}>{draw(b, i)}</div>)}
      </div>)}
    </div>
  );
}

export const partLabel = (b: AppBlock) => b.kind === "records" ? (b.title && b.title !== recordSource(b.of).label ? recordSource(b.of).label : "Records") : b.kind === "feature" ? "Feature" : b.kind === "action" ? (b.open ? "Form" : "Button") : "Text";
