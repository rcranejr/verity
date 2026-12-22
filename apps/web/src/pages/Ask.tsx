import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, STATUS_LABELS } from "../api";
import { AskPanel, type OpenPanel } from "../components/AskPanels";
import { Icon, Pill, shortDate } from "../components/ui";

interface Source { ref: string; id: string; dealId: string; question: string; status: string; speaker: string | null; quote: string | null; summary: string; sourceType: string; at: string }
interface Subject { panel?: string | null; dealId?: string | null; accountId?: string | null; meetingId?: string | null }
interface Choice { label: string; prompt: string; dealId: string | null; accountId: string | null; meetingId: string | null }
interface Answer {
  by: "claude" | "app"; notice: string | null; headline: string | null; lines: { text: string; kind: "buyer" | "to_confirm" | "gap" | "note"; cites: string[] }[];
  sources: Source[]; panels: OpenPanel[]; choices: Choice[]; next: string[]; context: Subject;
}
interface Turn { id: number; prompt: string; answer?: Answer; error?: string; /** What an input panel saved, by panel, so it never saves twice. */ saved?: Record<string, string> }
/** The conversation lives with the signed-in session: it survives a trip to another page and is cleared on sign-out. */
const THREAD = ["ask", "thread"];

export function Ask() {
  const qc = useQueryClient();
  const starters = useQuery({ queryKey: ["ask", "starters"], queryFn: () => api<{ name: string; claude: boolean; starters: string[] }>("/ask/starters") });
  const thread = useQuery<Turn[]>({ queryKey: THREAD, queryFn: () => qc.getQueryData<Turn[]>(THREAD) ?? [], initialData: [], staleTime: Infinity, gcTime: Infinity });
  const turns = thread.data;
  const set = (fn: (t: Turn[]) => Turn[]) => qc.setQueryData<Turn[]>(THREAD, (t) => fn(t ?? []));
  const [text, setText] = useState("");
  const last = useRef<HTMLElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const ask = useMutation({
    mutationFn: ({ prompt, subject, before }: { id: number; prompt: string; subject?: Subject; before: Turn[] }) => {
      const answered = before.filter((t) => t.answer);
      return api<Answer>("/ask", { method: "POST", body: JSON.stringify({
        message: prompt, tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        context: subject ?? answered.at(-1)?.answer!.context ?? {},
        history: answered.slice(-4).flatMap((t) => [{ role: "user", text: t.prompt }, { role: "assistant", text: [t.answer!.headline, ...t.answer!.lines.map((l) => l.text)].filter(Boolean).join(" ").slice(0, 4000) || "(asked which record)" }]),
      }) });
    },
    onSuccess: (answer, v) => set((t) => t.map((x) => (x.id === v.id ? { ...x, answer } : x))),
    onError: (e, v) => set((t) => t.map((x) => (x.id === v.id ? { ...x, error: (e as Error).message } : x))),
  });
  const send = (raw: string, subject?: Subject) => {
    const prompt = raw.trim();
    if (!prompt || ask.isPending) return;
    const before = turns, id = (before.at(-1)?.id ?? 0) + 1;
    set((t) => [...t, { id, prompt }]);
    setText("");
    ask.mutate({ id, prompt, subject, before });
  };
  // Bring the newest prompt to the top, so its answer and panels read downward from there.
  const count = turns.length, answered = !!turns.at(-1)?.answer;
  useEffect(() => { if (count) last.current?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }, [count, answered]);

  const first = starters.data?.name.split(" ")[0];
  return (
    <div className={`ask${count ? " talking" : ""}`}>
      {!count && <h1>{first ? `What do you want to know, ${first}?` : "What do you want to know?"}</h1>}
      {turns.map((t, i) => (
        <section key={t.id} className="turn" ref={i === count - 1 ? last : undefined} aria-label={t.prompt}>
          <h2 className="prompt">{t.prompt}</h2>
          <div aria-live="polite">
            {t.answer ? <AnswerView a={t.answer} newest={i === count - 1} send={send} saved={t.saved ?? {}} onSaved={(k, m) => set((all) => all.map((x) => (x.id === t.id ? { ...x, saved: { ...x.saved, [k]: m } } : x)))} />
              : t.error ? <div className="error">{t.error}</div>
              : <div className="thinking"><Icon name="spark" size={16} />Checking the evidence…</div>}
          </div>
        </section>
      ))}
      <form className="askbox" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <textarea ref={box} autoFocus rows={1} aria-label="Ask Selverity" value={text} maxLength={2000} placeholder={count ? "Ask or tell me something else" : "Ask about a deal, or tell me what a buyer said"}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text); } }} />
        <button aria-label="Send" disabled={!text.trim() || ask.isPending}><Icon name="send" /></button>
      </form>
      {!count && <div className="starters">{starters.data?.starters.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>}
      {count > 0 && <button className="linkbtn startover" onClick={() => { if (!ask.isPending) { set(() => []); box.current?.focus(); } }}>Start over</button>}
    </div>
  );
}

function AnswerView({ a, newest, send, saved, onSaved }: { a: Answer; newest: boolean; send: (p: string, s?: Subject) => void; saved: Record<string, string>; onSaved: (key: string, message: string) => void }) {
  const cited = a.sources.map((s) => s.id);
  return (
    <>
      <div className="answer">
        {a.headline && <p className="headline">{a.headline}</p>}
        {a.choices.length > 0 && (
          <>
            <p>Which one do you mean?</p>
            <div className="starters">{a.choices.map((c) => <button key={c.dealId ?? c.accountId ?? c.meetingId} disabled={!newest} onClick={() => send(c.prompt, { dealId: c.dealId, accountId: c.accountId, meetingId: c.meetingId })}>{c.label}</button>)}</div>
          </>
        )}
        {a.lines.length > 0 && (
          <ul>{a.lines.map((l, i) => (
            <li key={i} className={`line-${l.kind}`}>
              {l.text}
              {l.kind === "to_confirm" && <> <Pill kind="claimed">To confirm</Pill></>}
              {l.cites.map((c) => { const s = a.sources.find((x) => x.ref === c); return s && <Cite key={c} s={s} />; })}
            </li>
          ))}</ul>
        )}
        {a.notice && <p className="note">{a.notice}</p>}
      </div>
      {a.panels.map((p, i) => (
        <div key={`${p.panel}${p.id}`} className="askpanel">
          {i > 0 && <p className="headline">{p.headline}</p>}
          <AskPanel p={p} cited={cited} done={saved[`${p.panel}${p.id}`]} onDone={(m) => onSaved(`${p.panel}${p.id}`, m)} />
        </div>
      ))}
      {newest && a.next.length > 0 && <div className="starters">{a.next.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>}
    </>
  );
}

/** A citation: who and when, opening to the exact words. */
function Cite({ s }: { s: Source }) {
  const who = s.sourceType === "rep_entry" ? "Rep entry" : s.speaker ?? "Buyer";
  return (
    <details className="cite">
      <summary>{who}, {shortDate(s.at)}</summary>
      <div className="citebody">
        <div>{s.quote ? <>&ldquo;{s.quote}&rdquo;</> : s.summary}</div>
        <div className="note">{s.question} <Pill kind={s.status}>{STATUS_LABELS[s.status] ?? s.status}</Pill></div>
      </div>
    </details>
  );
}
