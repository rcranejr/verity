import { createContext, useContext, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QUESTIONS, type ActionField, type AskFill } from "@verity/core";
import { api, ApiError, money, QUESTION_LABELS, type CurrentForecast, type DealRoom } from "../api";
import { BuyerConfirmCard } from "./BuyerConfirm";
import { shortDate, Skeleton } from "./ui";

/** An input panel: open with what the prompt gave, saved only by its button. `done` is what was saved, so it can't save twice. */
interface FormProps { id: string; name: string; fill: AskFill; done?: string; onDone: (message: string) => void; /** Closes a card opened by hand, so "cancel" closes only it. */ onCancel?: () => void }

/** What a card on screen offers to a typed "confirm": how to save it, or what's still missing. */
export interface Typed { button: string; say?: string | null; missing: string | null; busy: boolean; submit: () => void; /** When part of the card is already saved: closes the rest, and says what didn't happen. */ cancel?: () => string }
export const TypedContext = createContext<((t: Typed | null) => void) | null>(null);
/** Lets the prompt box save this card. Does nothing where there is no prompt box, such as the Deal Room. */
export function useTyped(t: Typed | null) {
  const register = useContext(TypedContext);
  useEffect(() => { register?.(t); });
  useEffect(() => () => register?.(null), [register]);
}

const Saved = ({ text }: { text: string }) => <div className="success" role="status">{text}</div>;
/** Anything on screen may show what just changed. */
const useRefresh = () => { const qc = useQueryClient(); return () => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "ask" && q.queryKey[0] !== "me" }); };

interface Point { summary: string; question: string; on: boolean }

/** What was heard, one row per thing, saved together. Then the recap for the buyer, ready to send. */
export function LogForm(p: FormProps) {
  return p.done ? <AfterNote {...p} done={p.done} /> : <NoteForm {...p} />;
}

function NoteForm({ id, name, fill, onDone, onCancel }: FormProps) {
  const refresh = useRefresh();
  const [points, setPoints] = useState<Point[]>(() => (fill.points?.length ? fill.points : [{ summary: fill.summary ?? "", questionKey: fill.questionKey }])
    .map((x) => ({ summary: x.summary, question: x.questionKey ?? "", on: true })));
  const [moveDate, setMoveDate] = useState(true);
  const deal = useQuery({ queryKey: ["deal", id], queryFn: () => api<DealRoom>(`/deals/${id}`), enabled: !!fill.closeDate });
  const was = deal.data?.deal.close_date?.slice(0, 10) ?? null;
  const newDate = fill.closeDate && deal.data && fill.closeDate !== was ? fill.closeDate : null;
  const kept = points.filter((x) => x.on), many = points.length > 1;
  const set = (i: number, x: Partial<Point>) => setPoints((all) => all.map((y, j) => (j === i ? { ...y, ...x } : y)));
  const save = useMutation({
    mutationFn: async () => {
      const { atRisk } = await api<{ atRisk: { questionKey: string; speaker: string | null; said: string }[] }>(`/deals/${id}/note`, { method: "POST", body: JSON.stringify({ heardFrom: fill.buyerName ?? null, points: kept.map((x) => ({ questionKey: x.question, summary: x.summary.trim() })) }) });
      const why = atRisk.map((r) => `. ${kept.length === 1 ? "That question" : `"${QUESTION_LABELS[r.questionKey]}"`} still shows At risk, because ${r.speaker ?? "the buyer"} last said "${r.said.replace(/[.\s]+$/, "")}". It changes when the buyer confirms your update`).join("");
      if (!newDate || !moveDate) return why;
      // The note is saved by now, so a refused date is reported beside it and not as a failure of the note.
      return api(`/deals/${id}/basics`, { method: "PUT", body: JSON.stringify({ closeDate: newDate }) }).then(() => `, and moved the close date to ${shortDate(newDate)}${why}`, (e: Error) => `${why}. The close date didn't change: ${e.message}`);
    },
    onSuccess: (also) => { onDone(`Saved ${kept.length > 1 ? `${kept.length} points ` : ""}on ${name} as "To confirm"${kept.length === 1 ? `, under "${QUESTION_LABELS[kept[0]!.question]}"` : ""}${also}`); void refresh(); },
  });
  const missing = !kept.length ? "Keep at least one point" : kept.some((x) => x.summary.trim().length < 3) ? "Write what you heard first" : kept.some((x) => !x.question) ? (many ? "Choose what each point answers first" : "Choose what it answers first") : null;
  useTyped({ button: "Save to the deal", missing, busy: save.isPending, submit: () => save.mutate(), ...(onCancel ? { cancel: () => { onCancel(); return "Cancelled. Nothing was saved."; } } : {}) });
  return (
    <form className="card askform" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      {points.map((x, i) => (
        <div key={i} className={many ? "notepoint" : "askform"} style={{ opacity: x.on ? 1 : 0.5 }}>
          {many && <input type="checkbox" checked={x.on} aria-label={`Keep point ${i + 1}`} onChange={(e) => set(i, { on: e.target.checked })} />}
          <label className="field">{many ? <span className="sr-only">Point {i + 1}</span> : "What you heard"}<textarea rows={many ? 2 : 3} maxLength={2000} value={x.summary} onChange={(e) => set(i, { summary: e.target.value })} /></label>
          <label className="field">{many ? <span className="sr-only">What point {i + 1} answers</span> : "What it answers"}
            <select value={x.question} onChange={(e) => set(i, { question: e.target.value })}>
              <option value="" disabled>Choose a question</option>
              {QUESTIONS.map((q) => <option key={q.key} value={q.key}>{q.label}</option>)}
            </select>
          </label>
        </div>
      ))}
      {newDate && <label className="notecheck"><input type="checkbox" checked={moveDate} onChange={(e) => setMoveDate(e.target.checked)} /> Also move the close date from {shortDate(was)} to {shortDate(newDate)}, here and in your CRM</label>}
      {save.error && <div className="error">{(save.error as Error).message}</div>}
      <div className="evbtns"><button className="btn primary" disabled={!!missing || save.isPending}>{save.isPending ? "Saving…" : "Save to the deal"}</button>{onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}</div>
    </form>
  );
}

/** The note is saved. The recap opens filled in, and nothing goes to the buyer until the person sends it. */
function AfterNote({ id, fill, done }: FormProps & { done: string }) {
  const refresh = useRefresh();
  const [closed, setClosed] = useState(false);
  return (
    <>
      <Saved text={done} />
      {!closed && <BuyerConfirmCard dealId={id} startWith={{ name: fill.buyerName ?? "" }} recap onAnswered={refresh} onCancel={() => setClosed(true)} />}
    </>
  );
}

export function UpdateForm({ id, name, fill, done, onDone }: FormProps) {
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ["deal", id], queryFn: () => api<DealRoom>(`/deals/${id}`) });
  const [next, setNext] = useState<string | null>(fill.nextStep ?? null);
  const [closes, setCloses] = useState<string | null>(fill.closeDate ?? null);
  const [category, setCategory] = useState<string | null>(fill.category ?? null);
  const deal = q.data?.deal;
  const was = { nextStep: deal?.next_step ?? "", closeDate: deal?.close_date?.slice(0, 10) ?? "", category: deal?.rep_category ?? "" };
  const now = { nextStep: (next ?? was.nextStep).trim(), closeDate: closes ?? was.closeDate, category: category ?? was.category };
  const changes = Object.fromEntries((Object.keys(now) as (keyof typeof now)[]).filter((k) => now[k] && now[k] !== was[k]).map((k) => [k, now[k]]));
  const save = useMutation({
    mutationFn: () => api(`/deals/${id}/basics`, { method: "PUT", body: JSON.stringify(changes) }),
    onSuccess: () => {
      const label: Record<string, string> = { nextStep: "next step", closeDate: "close date", category: "forecast category" };
      onDone(`Saved the ${Object.keys(changes).map((k) => label[k]).join(" and ")} on ${name}`); void refresh();
    },
  });
  useTyped(done || !deal ? null : { button: "Save the change", missing: !Object.keys(changes).length ? "Nothing is different yet. Change something first" : now.nextStep.length < 3 && "nextStep" in changes ? "Write the next step first" : null, busy: save.isPending, submit: () => save.mutate() });
  if (done) return <Saved text={done} />;
  if (q.isLoading) return <Skeleton height={160} />;
  if (!deal) return <div className="error">{(q.error as Error)?.message ?? "Couldn't load this deal"}</div>;
  const before = (k: keyof typeof was, text: string) => k in changes && <span className="note">Now: {text || "not set"}</span>;
  return (
    <form className="card askform" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className="field">Next step<input maxLength={500} value={next ?? was.nextStep} onChange={(e) => setNext(e.target.value)} />{before("nextStep", was.nextStep)}</label>
      <div className="askcols">
        <label className="field">Close date<input type="date" value={closes ?? was.closeDate} onChange={(e) => setCloses(e.target.value)} />{before("closeDate", shortDate(was.closeDate || null))}</label>
        <label className="field">Forecast category
          <select value={category ?? was.category} onChange={(e) => setCategory(e.target.value)}>
            <option value="" disabled>Not set</option><option value="commit">Commit</option><option value="best_case">Best case</option><option value="pipeline">Pipeline</option><option value="omit">Omit</option>
          </select>{before("category", was.category.replace("_", " "))}
        </label>
      </div>
      {save.error && <div className="error">{(save.error as Error).message}</div>}
      <button className="btn primary" disabled={!Object.keys(changes).length || (now.nextStep.length < 3 && "nextStep" in changes) || save.isPending}>{save.isPending ? "Saving…" : "Save the change"}</button>
    </form>
  );
}

export function ConfirmForm({ id, fill, done, onDone }: FormProps) {
  const refresh = useRefresh();
  return <BuyerConfirmCard dealId={id} startWith={done ? undefined : { name: fill.buyerName ?? "" }} onAnswered={refresh} onSent={() => onDone("sent")} />;
}

export function CallForm({ fill, done, onDone }: Omit<FormProps, "id" | "name">) {
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ["forecast"], queryFn: () => api<CurrentForecast>("/forecast/current") });
  const [mine, setMine] = useState({ worst: fill.worst?.toString() ?? "", commit: fill.commit?.toString() ?? "", best: fill.best?.toString() ?? "" });
  const [note, setNote] = useState(fill.note ?? "");
  const num = (s: string) => Number(s.replace(/[$,\s]/g, ""));
  const send = useMutation({
    mutationFn: () => api<{ checkpoint: number }>("/forecast/submissions", { method: "POST", body: JSON.stringify({ worst: num(mine.worst), commit: num(mine.commit), best: num(mine.best), note: note.trim() || undefined }) }),
    onSuccess: (r) => { onDone(`Your week ${r.checkpoint} forecast is submitted and locked`); void refresh(); },
  });
  const filled = (["worst", "commit", "best"] as const).every((k) => mine[k].trim() && Number.isFinite(num(mine[k])) && num(mine[k]) >= 0);
  const ordered = num(mine.worst) <= num(mine.commit) && num(mine.commit) <= num(mine.best);
  const d = q.data;
  const needsNote = !!d && filled && num(mine.commit) - d.evidence.commit > d.noteThreshold;
  useTyped(done || !d ? null : { button: "Submit your forecast", say: "submit", missing: !filled ? "Fill in worst case, commit and best case first" : !ordered ? "Put the three numbers in order first" : needsNote && !note.trim() ? "Say why your commit is above the evidence first" : null, busy: send.isPending, submit: () => send.mutate() });
  if (done) return <Saved text={done} />;
  if (q.isLoading) return <Skeleton height={200} />;
  if (!d) return <div className="error">{(q.error as Error)?.message ?? "Couldn't load your forecast"}</div>;
  const err = send.error as ApiError | null;
  return (
    <form className="card askform" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
      <div className="grid3">
        {([["worst", "Worst case"], ["commit", "Commit"], ["best", "Best case"]] as const).map(([k, label]) => (
          <label key={k} className="field">{label}
            <input inputMode="numeric" placeholder="$" value={mine[k]} onChange={(e) => setMine({ ...mine, [k]: e.target.value })} />
            <span className="note">CRM {money(d.crm[k])}<br />Evidence {money(d.evidence[k])}</span>
          </label>
        ))}
      </div>
      {filled && !ordered && <div className="error">Worst case can't be above commit, and commit can't be above best case.</div>}
      {needsNote && <label className="field">Why is your commit more than {money(d.noteThreshold)} above the evidence?<input value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} /></label>}
      {err && <div className="error">{err.problems?.join(" ") ?? err.message}</div>}
      <button className="btn primary" disabled={!filled || !ordered || (needsNote && !note.trim()) || send.isPending}>{send.isPending ? "Submitting…" : `Submit week ${d.checkpoint} call`}</button>
    </form>
  );
}

export interface Change {
  action: string; label: string; button: string; note: string | null; say: string | null; sayFor: [string, string] | null; pick: string | null; many: boolean; fields: ActionField[];
  targets: { id: string; label: string; detail: string | null; was: Record<string, string | number | null>; fields: ActionField[] | null }[]; chosen: string[]; values: Record<string, string | number>;
  scope: { dealId: string | null; accountId: string | null };
}

/** Any other change in the app, on one card: which record, what's there now, what it becomes. */
export function ChangeForm({ c, done, onDone }: { c: Change; done?: string; onDone: (message: string) => void }) {
  const refresh = useRefresh();
  const [chosen, setChosen] = useState(c.chosen);
  const [values, setValues] = useState<Record<string, string | number>>(c.values);
  const [link, setLink] = useState<{ label: string; url: string; copy?: boolean } | null>(null);
  const first = c.targets.find((t) => t.id === chosen[0]);
  const fields = (c.many ? null : first?.fields) ?? c.fields;
  const was = c.many ? {} : first?.was ?? {};
  const has = Object.keys(was).length > 0;
  const now = (f: ActionField) => String(values[f.key] ?? was[f.key] ?? "");
  const same = (f: ActionField) => now(f).trim() === String(was[f.key] ?? "") || (f.type === "number" && now(f).trim() !== "" && was[f.key] != null && Number(now(f)) === Number(was[f.key]));
  const changes = Object.fromEntries(fields.filter((f) => !same(f)).map((f) => [f.key, now(f).trim() === "" ? null : now(f).trim()]));
  const read = (f: ActionField, v: unknown) => f.options?.find(([k]) => k === v)?.[1] ?? (f.type === "date" ? shortDate(String(v)) : String(v));
  const empty = fields.find((f) => !f.optional && !now(f).trim());
  const missing = c.pick && !chosen.length ? `Choose one first: ${c.pick.toLowerCase()}` : empty ? `Fill this in first: ${empty.label.toLowerCase()}` : fields.length && has && !Object.keys(changes).length && c.action !== "ask_send" ? "Nothing is different yet. Change something first" : null;
  const say = c.say && (!c.sayFor || values[c.sayFor[0]] === c.sayFor[1]) ? c.say : null;
  const save = useMutation({
    mutationFn: () => api<{ saved: string; link: typeof link }>("/ask/do", { method: "POST", body: JSON.stringify({ action: c.action, targetIds: chosen, values: changes, scope: c.scope, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }) }),
    onSuccess: (r) => { setLink(r.link); onDone(r.saved); void refresh(); },
  });
  useTyped(done ? null : { button: c.button, say, missing, busy: save.isPending, submit: () => save.mutate() });
  if (done) return <><Saved text={done} />{link && (link.copy ? <LinkOut url={`${window.location.origin}${link.url}`} label={link.label} /> : <Link className="more" to={link.url}>{link.label}</Link>)}</>;
  const err = save.error as ApiError | null;
  return (
    <form className="card askform" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      {c.pick && (c.many || c.targets.length === 1 ? (
        <fieldset className="askpicks"><legend>{c.pick}</legend>
          {c.targets.map((t) => {
            const text = <span>{t.label}{t.detail && <span className="note">{t.detail}</span>}</span>;
            return c.many ? <label key={t.id}><input type="checkbox" checked={chosen.includes(t.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, t.id] : chosen.filter((x) => x !== t.id))} />{text}</label> : <div key={t.id}>{text}</div>;
          })}
        </fieldset>
      ) : (
        <label className="field">{c.pick}
          <select value={chosen[0] ?? ""} onChange={(e) => setChosen([e.target.value])}>
            <option value="" disabled>Choose one</option>
            {c.targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
          {first?.detail && <span className="note">{first.detail}</span>}
        </label>
      ))}
      {fields.map((f) => {
        const on = { value: now(f), onChange: (e: { target: { value: string } }) => setValues({ ...values, [f.key]: e.target.value }) };
        return (
          <label key={f.key} className="field">{f.label}{f.optional && <span className="note"> (optional)</span>}
            {f.type === "choice" ? <select {...on}><option value="" disabled={!f.optional}>{f.optional ? "Not set" : "Choose one"}</option>{f.options?.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              : f.type === "long" ? <textarea rows={3} maxLength={f.max} {...on} />
              : <input type={f.type === "date" ? "date" : "text"} inputMode={f.type === "number" ? "decimal" : undefined} maxLength={f.type === "text" ? f.max : undefined} {...on} />}
            {has && f.key in changes && f.type !== "long" && <span className="note">Now: {was[f.key] == null || was[f.key] === "" ? "not set" : read(f, was[f.key])}</span>}
          </label>
        );
      })}
      {c.note && <p className="note">{c.note}</p>}
      {err && <div className="error" role="alert">{[err.message, ...(err.problems ?? [])].join(". ").replace(/\.\. /g, ". ")}</div>}
      <button className="btn primary" disabled={!!missing || save.isPending}>{save.isPending ? "Saving…" : c.many && chosen.length > 1 ? `${c.button} ${chosen.length}` : c.button}</button>
    </form>
  );
}

function LinkOut({ url, label }: { url: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return <div className="linkout"><input readOnly value={url} aria-label={label} onFocus={(e) => e.target.select()} /><button type="button" className="btn" onClick={() => { void navigator.clipboard?.writeText(url); setCopied(true); }}>{copied ? "Copied" : "Copy link"}</button></div>;
}
