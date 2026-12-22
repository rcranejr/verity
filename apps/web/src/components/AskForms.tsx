import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QUESTIONS, type AskFill } from "@verity/core";
import { api, ApiError, money, QUESTION_LABELS, type CurrentForecast, type DealRoom } from "../api";
import { BuyerConfirmCard } from "./BuyerConfirm";
import { shortDate, Skeleton } from "./ui";

/** An input panel: open with what the prompt gave, saved only by its button. `done` is what was saved, so it can't save twice. */
interface FormProps { id: string; name: string; fill: AskFill; done?: string; onDone: (message: string) => void }

const Saved = ({ text }: { text: string }) => <div className="success" role="status">{text}</div>;
/** Anything on screen may show what just changed. */
const useRefresh = () => { const qc = useQueryClient(); return () => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "ask" && q.queryKey[0] !== "me" }); };

export function LogForm({ id, name, fill, done, onDone }: FormProps) {
  const refresh = useRefresh();
  const [question, setQuestion] = useState<string>(fill.questionKey ?? "");
  const [summary, setSummary] = useState(fill.summary ?? "");
  const save = useMutation({
    mutationFn: () => api(`/deals/${id}/entries`, { method: "POST", body: JSON.stringify({ questionKey: question, summary: summary.trim() }) }),
    onSuccess: () => { onDone(`Saved on ${name} as "To confirm", under "${QUESTION_LABELS[question]}"`); void refresh(); },
  });
  if (done) return <Saved text={done} />;
  return (
    <form className="card askform" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <label className="field">What you heard<textarea rows={3} maxLength={2000} value={summary} onChange={(e) => setSummary(e.target.value)} /></label>
      <label className="field">What it answers
        <select value={question} onChange={(e) => setQuestion(e.target.value)}>
          <option value="" disabled>Choose a question</option>
          {QUESTIONS.map((q) => <option key={q.key} value={q.key}>{q.label}</option>)}
        </select>
      </label>
      {save.error && <div className="error">{(save.error as Error).message}</div>}
      <button className="btn primary" disabled={!question || summary.trim().length < 3 || save.isPending}>{save.isPending ? "Saving…" : "Save to the deal"}</button>
    </form>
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
  if (done) return <Saved text={done} />;
  if (q.isLoading) return <Skeleton height={200} />;
  if (!q.data) return <div className="error">{(q.error as Error)?.message ?? "Couldn't load your forecast"}</div>;
  const d = q.data;
  const filled = (["worst", "commit", "best"] as const).every((k) => mine[k].trim() && Number.isFinite(num(mine[k])) && num(mine[k]) >= 0);
  const ordered = num(mine.worst) <= num(mine.commit) && num(mine.commit) <= num(mine.best);
  const needsNote = filled && num(mine.commit) - d.evidence.commit > d.noteThreshold;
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
