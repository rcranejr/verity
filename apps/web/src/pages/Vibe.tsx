import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CustomFieldDef, GateDef, StageGates } from "@verity/core";
import { api, ApiError, money } from "../api";
import { Icon, Pill, Skeleton, shortDate } from "../components/ui";

interface Layer { gates: GateDef[]; stageGates: StageGates; fields: CustomFieldDef[] }
interface Impact {
  moves: { id: string; name: string; amount: number; from: string; to: string; direction: "back" | "forward" | "renamed" }[]; back: number; forward: number; unchanged: number;
  stageGaps: { count: number; before: number }; fields: { removed: { label: string; concept: string; values: number }[] };
}
interface Effect { changes: string[]; problems: string[]; impact: Impact | null }
interface Proposal extends Layer, Effect { summary: string; attempts?: number }
interface Reply { by: "claude" | "app"; baseVersion: number; notice: string | null; reply: string; rule: string | null; proposal: Proposal | null }
interface Change extends Effect {
  id: string; title: string; reason: string; status: "waiting" | "published" | "declined" | "withdrawn"; author: string; mine: boolean; at: string;
  reviewer: string | null; reviewedAt: string | null; reviewNote: string; version: number | null;
}
interface State {
  canPublish: boolean; claude: boolean; version: number; examples: string[]; live: { gates: string[]; stages: number; fields: string[] };
  rules: string[]; changes: Change[]; versions: { version: number; note: string; at: string; by: string | null }[];
}
interface Turn { prompt: string; reply?: Reply; error?: string }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const errorText = (e: unknown) => [(e as Error).message, ...((e as ApiError).problems ?? [])].join(". ").replace(/\.\. /g, ". ");

/** A change built up over several messages is named after everything it does, not only the last message. */
const titleOf = (p: Proposal, steps: number) =>
  steps > 1 && p.changes.length > 1 ? `${p.changes[0]!.split(". ")[0]!.replace(/\.$/, "")}, and ${p.changes.length - 1} more`.slice(0, 300) : p.summary;

/** What a change does: each difference in a sentence, then what happens to the open deals this person can see. */
function EffectView({ e }: { e: Effect }) {
  const i = e.impact;
  const moved = i?.moves.filter((m) => m.direction !== "renamed") ?? [];
  return (
    <div className="effect">
      {e.changes.length > 0 ? <ul className="changes">{e.changes.map((c) => <li key={c}>{c}</li>)}</ul> : <div className="note">Nothing changes: this is how Selverity already works.</div>}
      {e.problems.length > 0 && <div className="blocked"><b>Can't go live</b><ul>{e.problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
      {i && (
        <>
          <div className="moved">
            {i.back + i.forward === 0 ? "None of the open deals you can see change gates." : `Of the open deals you can see, ${i.back} would move back and ${i.forward} forward. The rest stay where they are.`}
            {i.stageGaps.count !== i.stageGaps.before && ` ${plural(i.stageGaps.count, "deal")} would have a CRM stage ahead of the evidence (now ${i.stageGaps.before}).`}
            {i.fields.removed.filter((f) => f.values).map((f) => ` Removing "${f.label}" hides its value on ${plural(f.values, f.concept)}. Adding it back brings them back.`)}
          </div>
          {moved.length > 0 && (
            <details open={moved.length <= 5}><summary>{moved.length < i.back + i.forward ? `The ${moved.length} largest deals that would move` : `${plural(moved.length, "deal")} that would move`}</summary>
              <ul className="movers">{moved.map((m) => (
                <li key={m.id}><Link to={`/deals/${m.id}`}>{m.name}</Link> <span className="note">{money(m.amount)}</span><span className={m.direction === "back" ? "back" : "fwd"}>{m.from} to {m.to}</span></li>
              ))}</ul>
            </details>
          )}
        </>
      )}
    </div>
  );
}

/** A change someone drafted, with the decision for whoever may make it. */
function Waiting({ c, canPublish, onDone }: { c: Change; canPublish: boolean; onDone: (msg: string) => void }) {
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const act = useMutation({
    mutationFn: (what: "publish" | "decline" | "withdraw") => api<{ status: string; version: number | null }>(`/vibe/changes/${c.id}/${what}`, { method: "POST", body: JSON.stringify({ note }) }),
    onSuccess: (r) => onDone(r.status === "published" ? `Live as version ${r.version}: ${c.title}.` : r.status === "declined" ? `Declined: ${c.title}. ${c.author} can see your note.` : `Taken back: ${c.title}.`),
  });
  return (
    <li className="vchange">
      <div className="vhead"><b>{c.title}</b><span className="note">{c.mine ? "You" : c.author}, {shortDate(c.at)}</span></div>
      {c.reason && <p className="why">{c.reason}</p>}
      <EffectView e={c} />
      <div className="vacts">
        {canPublish && !declining && <button className="btn primary" disabled={act.isPending || c.problems.length > 0} onClick={() => act.mutate("publish")}>Publish</button>}
        {canPublish && !c.mine && !declining && <button className="btn" onClick={() => setDeclining(true)}>Decline</button>}
        {c.mine && !declining && <button className="btn" disabled={act.isPending} onClick={() => act.mutate("withdraw")}>Take it back</button>}
        {!canPublish && <span className="note">Waiting for an admin or RevOps to publish it.</span>}
      </div>
      {declining && (
        <form className="vdecline" onSubmit={(e) => { e.preventDefault(); act.mutate("decline"); }}>
          <label className="field">Why not, for {c.author}<input autoFocus value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="vacts"><button className="btn primary" disabled={act.isPending || !note.trim()}>Decline</button><button type="button" className="btn" onClick={() => setDeclining(false)}>Keep it waiting</button></div>
        </form>
      )}
      {act.error && <div className="error" role="alert">{errorText(act.error)}</div>}
    </li>
  );
}

/**
 * Selverity Vibe: describe how your business works and see what it would do to real deals. Managers and other leaders
 * draft; admins and RevOps publish. Selverity's core rules check every change, whoever wrote it.
 */
export function Vibe() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["vibe"], queryFn: () => api<State>("/vibe") });
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  // The proposal being worked on: the newest reply that made one. The next message builds on it.
  const open = [...turns].reverse().find((t) => t.reply?.proposal)?.reply ?? null;
  const title = open?.proposal ? titleOf(open.proposal, turns.filter((t) => t.reply?.proposal).length) : "";
  const set = (r: Reply | undefined, error?: string) => setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, reply: r, error } : x)));
  const finish = (msg: string) => { setDone(msg); setTurns([]); setReason(""); window.scrollTo({ top: 0 }); for (const k of ["vibe", "journey", "deal", "home"]) qc.invalidateQueries({ queryKey: [k] }); };

  const ask = useMutation({
    mutationFn: ({ message, before }: { message: string; before: Turn[] }) => {
      const p = open?.proposal && !open.proposal.problems.length ? open.proposal : null;
      return api<Reply>("/builder/journey", { method: "POST", body: JSON.stringify({ message,
        history: before.slice(-5).flatMap((t) => (t.reply ? [{ role: "user", text: t.prompt }, { role: "assistant", text: t.reply.reply }] : [])),
        working: p ? { gates: p.gates, stageGates: p.stageGates, fields: p.fields } : undefined }) });
    },
    onSuccess: (r) => set(r),
    onError: (e) => set(undefined, errorText(e)),
  });
  const back = useMutation({
    mutationFn: (v: number) => api<Proposal & { baseVersion: number }>(`/vibe/versions/${v}`),
    onSuccess: ({ baseVersion, ...p }, v) => { setDone(null); setTurns([{ prompt: `Go back to version ${v}`, reply: { by: "app", baseVersion, notice: null, rule: null, reply: "Here is what going back would change.", proposal: p } }]); window.scrollTo({ top: 0 }); },
  });
  const save = useMutation({
    mutationFn: ({ publish }: { publish: boolean }) => { const p = open!.proposal!; return api<{ version: number | null }>("/vibe/changes", { method: "POST",
      body: JSON.stringify({ title, reason, gates: p.gates, stageGates: p.stageGates, fields: p.fields, baseVersion: open!.baseVersion, publish }) }); },
    onSuccess: (r, { publish }) => finish(publish ? `Live as version ${r.version}.` : q.data?.canPublish ? "Saved as a draft. Nothing is live yet." : "Sent to your admins and RevOps. Nothing is live until one of them publishes it."),
  });
  const send = (raw: string) => {
    const message = raw.trim();
    if (!message || ask.isPending || save.isPending) return;
    setDone(null); save.reset(); setText("");
    setTurns((t) => [...t, { prompt: message }]);
    ask.mutate({ message, before: turns });
  };

  if (q.isLoading) return <><Skeleton height={80} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Couldn't load Vibe"}</div>;
  const d = q.data;
  const waiting = d.changes.filter((c) => c.status === "waiting"), decided = d.changes.filter((c) => c.status !== "waiting");
  const usable = !!open?.proposal && !open.proposal.problems.length && open.proposal.changes.length > 0;

  return (
    <div className="vibe">
      <div className="page-head"><div>
        <h1>Selverity Vibe</h1>
        <div className="note">Tell Selverity how your business works. {d.canPublish ? "You see what a change does to real deals before you publish it." : "You see what a change does to real deals, then an admin or RevOps publishes it."}</div>
      </div></div>
      {done && <div className="okmsg" role="status"><Icon name="check" size={14} /> {done}</div>}

      <div className="vcols">
        <div className="vmain">
          <section className="card builder">
            {turns.length === 0 && <div className="vstart"><h2>What should work differently?</h2>
              <div className="starters">{d.examples.map((x) => <button key={x} onClick={() => send(x)}>{x}</button>)}</div></div>}
            <div aria-live="polite">
              {turns.map((t, i) => (
                <div key={i} className="vturn">
                  <h2 className="prompt">{t.prompt}</h2>
                  {t.error ? <div className="error">{t.error}</div> : !t.reply ? <div className="thinking"><Icon name="spark" size={16} />Working it out, then checking it against the core rules…</div> : (
                    <>
                      {t.reply.notice && <div className="note">{t.reply.notice}</div>}
                      <p className={t.reply.rule ? "ruled" : undefined}>{t.reply.rule && <Icon name="alert" size={16} />}{t.reply.reply}</p>
                      {t.reply.proposal && t.reply !== open && <div className="note">Carried into the change below.</div>}
                    </>
                  )}
                </div>
              ))}
              {open?.proposal && !ask.isPending && (
                <div className="vproposal">
                  <div className="vhead"><b>{title}</b><Pill kind={usable ? "verified" : "missing"}>{usable ? "Follows the core rules" : "Can't be used"}</Pill></div>
                  <EffectView e={open.proposal} />
                  {usable && (
                    <>
                      <label className="field">Why, for {d.canPublish ? "the history" : "whoever publishes it"} (optional)<input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></label>
                      <div className="vacts">
                        {d.canPublish && <button className="btn primary" disabled={save.isPending} onClick={() => save.mutate({ publish: true })}>Publish</button>}
                        <button className={`btn${d.canPublish ? "" : " primary"}`} disabled={save.isPending} onClick={() => save.mutate({ publish: false })}>{d.canPublish ? "Save as a draft" : "Send to be published"}</button>
                        <button className="btn" onClick={() => { setTurns([]); setReason(""); save.reset(); box.current?.focus(); }}>Discard</button>
                      </div>
                    </>
                  )}
                  {save.error && <div className="error" role="alert">{errorText(save.error)}</div>}
                </div>
              )}
            </div>
            <form className="chatin" onSubmit={(e) => { e.preventDefault(); send(text); }}>
              <textarea ref={box} aria-label="Describe a change" rows={2} value={text} maxLength={2000} placeholder={open ? "Adjust it, or add to it" : "Describe a change in your own words"}
                onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text); } }} />
              <button className="btn primary" disabled={!text.trim() || ask.isPending}>Send</button>
            </form>
            {!d.claude && <div className="note">Claude isn't connected here, so Selverity reads the common changes from your words: gates, fields and what a sales stage expects.</div>}
          </section>

          {waiting.length > 0 && (
            <section className="card">
              <div className="card-head"><h2>{d.canPublish ? "Waiting for you to decide" : "Waiting to be published"}</h2></div>
              <ul className="vlist">{waiting.map((c) => <Waiting key={c.id} c={c} canPublish={d.canPublish} onDone={finish} />)}</ul>
            </section>
          )}
          {decided.length > 0 && (
            <section className="card">
              <div className="card-head"><h2>Decided</h2></div>
              <ul className="jhist">{decided.map((c) => (
                <li key={c.id}><b>{c.title}</b> · {c.status === "published" ? `live as version ${c.version}` : c.status === "declined" ? "declined" : "taken back"}{c.reviewer && c.status !== "withdrawn" ? ` by ${c.reviewer}` : ""}{c.reviewedAt ? `, ${shortDate(c.reviewedAt)}` : ""}
                  <div className="note">Drafted by {c.mine ? "you" : c.author}.{c.reviewNote ? ` "${c.reviewNote}"` : ""}</div></li>
              ))}</ul>
            </section>
          )}
        </div>

        <aside className="vside">
          <section className="card">
            <div className="card-head"><h2>How it works today</h2></div>
            <ol className="vgates">{d.live.gates.map((g) => <li key={g}>{g}</li>)}</ol>
            <div className="note">{d.live.stages ? `${plural(d.live.stages, "sales stage")} checked against a gate. ` : "No sales stages are checked against a gate. "}{d.live.fields.length ? `Your fields: ${d.live.fields.join(", ")}.` : "No fields of your own yet."}</div>
            {d.canPublish && <Link to="/admin/journey">Edit it by hand</Link>}
          </section>
          <section className="card">
            <details><summary>The {d.rules.length} core rules every change must follow</summary><ul className="jrules">{d.rules.map((r) => <li key={r}><Icon name="check" size={13} /> {r}</li>)}</ul></details>
          </section>
          {d.versions.length > 0 && (
            <section className="card">
              <div className="card-head"><h2>Versions</h2></div>
              <ul className="jhist">{d.versions.map((v) => (
                <li key={v.version}><b>Version {v.version}</b>{v.version === d.version ? " · live now" : ""} · {shortDate(v.at)}{v.by ? ` by ${v.by}` : ""}
                  {v.note && <div className="note">{v.note}</div>}
                  {v.version !== d.version && <button className="linkbtn" disabled={back.isPending} onClick={() => back.mutate(v.version)} aria-label={`See going back to version ${v.version}`}>See going back to this</button>}</li>
              ))}</ul>
              {back.error && <div className="error">{(back.error as Error).message}</div>}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
