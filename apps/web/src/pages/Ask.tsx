import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { replyFits, replyInWords } from "@verity/core";
import { api, STATUS_LABELS, type Me } from "../api";
import { AskPanel, screenFor, type OpenPanel } from "../components/AskPanels";
import { TypedContext, type Typed } from "../components/AskForms";
import { EvidenceActions, EvidenceMenu, StatusLabel } from "../components/EvidenceActions";
import { Icon, Pill, shortDate } from "../components/ui";
import { BuyersNow } from "../components/BuyersNow";

interface Source { ref: string; id: string; dealId: string; questionKey: string; canAct: boolean; question: string; status: string; speaker: string | null; quote: string | null; summary: string; sourceType: string; at: string }
interface Subject { panel?: string | null; dealId?: string | null; accountId?: string | null; meetingId?: string | null }
interface Choice { label: string; prompt: string; dealId: string | null; accountId: string | null; meetingId: string | null }
interface Answer {
  by: "claude" | "app"; notice: string | null; headline: string | null; lines: { text: string; kind: "buyer" | "to_confirm" | "gap" | "note"; cites: string[] }[];
  sources: Source[]; panels: OpenPanel[]; choices: Choice[]; next: string[]; context: Subject; /** The page that does what a card can't. */ go: { to: string; label: string } | null;
}
interface Turn { id: number; prompt: string; answer?: Answer; error?: string; /** What an input panel saved, by panel, so it never saves twice. */ saved?: Record<string, string>; /** Cards the person typed "cancel" on. */ dropped?: string[] }
/** The conversation lives with the signed-in session: it survives a trip to another page and is cleared on sign-out. */
const THREAD = ["ask", "thread"];

export function Ask({ me }: { me: Me }) {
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
  // Cards in the newest answer that a typed "confirm" can save. An older card keeps its own button.
  const cards = useRef(new Map<string, Typed>());
  const [open, setOpen] = useState(0);
  const waiting = () => { const say = [...cards.current.values()][0]?.say; return say ? `Type "${say}" to go ahead, or "cancel"` : `Type "confirm" to save, or "cancel"`; };
  const [hint, setHint] = useState<string | null>(null);
  const register = useCallback((key: string, t: Typed | null) => { if (t) cards.current.set(key, t); else cards.current.delete(key); setOpen(cards.current.size); }, []);
  /** "Confirm", "save it", "cancel": acts on the card on screen. Returns false when it's a new prompt after all. */
  const answerCard = (prompt: string) => {
    const r = replyInWords(prompt), all = [...cards.current.entries()], turn = turns.at(-1);
    if (!r || !all.length || !turn) return false;
    const partly = all.find(([, c]) => c.cancel)?.[1].cancel;
    if (r.kind === "no" && partly) { setHint(partly()); return true; }
    if (r.kind === "no") { set((t) => t.map((x) => (x.id === turn.id ? { ...x, dropped: [...(x.dropped ?? []), ...all.map(([k]) => k)] } : x))); setHint("Cancelled. Nothing was saved."); return true; }
    const fits = all.map(([, c]) => ({ c, fit: replyFits(r, c) })).filter((x) => x.fit !== "other");
    if (!fits.length) return false;
    if (fits.length > 1 && !r.all) { setHint(`There are ${fits.length} changes here. Type "confirm all", or use the button on the one you want.`); return true; }
    const locked = fits.find((x) => x.fit === "say");
    if (locked) { setHint(`This one needs its own word. Type "${locked.c.say}" to go ahead.`); return true; }
    const stuck = fits.find((x) => x.c.missing);
    if (stuck) { setHint(`${stuck.c.missing}.`); return true; }
    if (fits.some((x) => x.c.busy)) return true;
    fits.forEach((x) => x.c.submit());
    setHint(null);
    return true;
  };
  const send = (raw: string, subject?: Subject) => {
    const prompt = raw.trim();
    if (!prompt || ask.isPending) return;
    if (!subject && answerCard(prompt)) { setText(""); return; }
    setHint(null);
    const before = turns, id = (before.at(-1)?.id ?? 0) + 1;
    set((t) => [...t, { id, prompt }]);
    setText("");
    ask.mutate({ id, prompt, subject, before });
  };
  // A question typed on another screen arrives here with the deal or account that was open.
  const { state } = useLocation(), nav = useNavigate(), took = useRef<unknown>(null);
  useEffect(() => {
    const s = state as { prompt?: string; subject?: Subject } | null;
    if (!s?.prompt || took.current === s) return;
    took.current = s;
    nav("/ask", { replace: true, state: null });
    send(s.prompt, s.subject);
  });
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
            {t.answer ? <AnswerView a={t.answer} newest={i === count - 1} send={send} saved={t.saved ?? {}} dropped={t.dropped ?? []} register={register} onSaved={(k, m) => set((all) => all.map((x) => (x.id === t.id ? { ...x, saved: { ...x.saved, [k]: m } } : x)))} />
              : t.error ? <div className="error">{t.error}</div>
              : <div className="thinking"><Icon name="spark" size={16} />Checking the evidence…</div>}
          </div>
        </section>
      ))}
      {hint && <p className="askhint" role="status">{hint}</p>}
      <form className="askbox" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <textarea ref={box} autoFocus rows={1} aria-label="Ask Selverity" value={text} maxLength={2000} placeholder={open ? waiting() : count ? "Ask or tell me something else" : "Ask about a deal, or tell me what a buyer said"}
          onChange={(e) => { setText(e.target.value); setHint(null); }} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text); } }} />
        <Dictate onText={(t) => { setText((x) => `${x}${x && !x.endsWith(" ") ? " " : ""}${t}`); setHint(null); box.current?.focus(); }} onProblem={setHint} />
        <button aria-label="Send" disabled={!text.trim() || ask.isPending}><Icon name="send" /></button>
      </form>
      {!count && <div className="starters">{starters.data?.starters.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>}
      {!count && <BuyersNow />}
      {!count && <StartWith me={me} />}
      {count > 0 && <button className="linkbtn startover" onClick={() => { if (!ask.isPending) { set(() => []); box.current?.focus(); } }}>Start over</button>}
    </div>
  );
}

/** Each person's own choice of what Selverity opens on. */
function StartWith({ me }: { me: Me }) {
  const qc = useQueryClient();
  const pick = useMutation({ mutationFn: (startWith: Me["start_with"]) => api("/me/start", { method: "PUT", body: JSON.stringify({ startWith }) }), onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }) });
  const now = pick.isPending ? pick.variables : me.start_with;
  return (
    <div className="startwith">
      <span id="startwith">Open Selverity on</span>
      <div className="seg" role="group" aria-labelledby="startwith">
        {([["ask", "Ask"], ["menu", "Menu and Today"]] as const).map(([v, label]) => <button key={v} type="button" aria-pressed={now === v} className={now === v ? "on" : undefined} onClick={() => pick.mutate(v)}>{label}</button>)}
      </div>
      {pick.error && <span className="error">{(pick.error as Error).message}</span>}
    </div>
  );
}

interface Heard { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>; resultIndex: number }
interface Recognizer { continuous: boolean; interimResults: boolean; lang: string; onresult: (e: Heard) => void; onerror: (e: { error: string }) => void; onend: () => void; start: () => void; stop: () => void }
/** Speak instead of typing, where the browser can turn speech into text. The words go in the box to check; nothing is sent. */
function Dictate({ onText, onProblem }: { onText: (t: string) => void; onProblem: (m: string) => void }) {
  const w = window as unknown as { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };
  const Speech = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  const [on, setOn] = useState(false);
  const rec = useRef<Recognizer | null>(null);
  const tell = useRef({ onText, onProblem });
  tell.current = { onText, onProblem };
  useEffect(() => () => rec.current?.stop(), []);
  if (!Speech) return null;
  const toggle = () => {
    if (on) { rec.current?.stop(); return; }
    const r = new Speech();
    r.continuous = true; r.interimResults = false; r.lang = navigator.language || "en-US";
    r.onresult = (e) => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i]!.isFinal) tell.current.onText(e.results[i]![0]!.transcript.trim()); };
    r.onerror = (e) => { if (!["aborted", "no-speech"].includes(e.error)) tell.current.onProblem(e.error === "not-allowed" ? "Allow the microphone in your browser to dictate." : "Dictation stopped. You can type instead."); };
    r.onend = () => setOn(false);
    rec.current = r; r.start(); setOn(true);
  };
  return <button type="button" className={`mic${on ? " on" : ""}`} aria-label={on ? "Stop dictating" : "Dictate"} aria-pressed={on} title={on ? "Stop dictating" : "Dictate. Your browser turns the speech into text."} onClick={toggle}><Icon name="mic" /></button>;
}

function AnswerView({ a, newest, send, saved, dropped, register, onSaved }: { dropped: string[]; register: (key: string, t: Typed | null) => void; a: Answer; newest: boolean; send: (p: string, s?: Subject) => void; saved: Record<string, string>; onSaved: (key: string, message: string) => void }) {
  const cited = a.sources.map((s) => s.id);
  /** A card's "check this" goes once it's saved or cancelled. */
  const only = a.panels[0] && ["change", "log"].includes(a.panels[0].panel) ? `${a.panels[0].panel}${a.panels[0].id}` : null;
  const screen = a.go ? null : screenFor(a.panels[0]);
  const finished = !!only && (only in saved || dropped.includes(only));
  return (
    <>
      <div className="answer">
        {a.headline && !finished && <p className="headline">{a.headline}</p>}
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
              <Typeable id={`line${i}`} on={newest} register={register}>
                <LineProof id={`line${i}`} toConfirm={l.kind === "to_confirm"} sources={l.cites.flatMap((c) => a.sources.find((x) => x.ref === c) ?? [])} dealName={a.panels.find((p) => p.name && p.id === a.context.dealId)?.name ?? "the deal"} />
              </Typeable>
            </li>
          ))}</ul>
        )}
        {a.go && <Link className="btn" to={a.go.to}>Open {a.go.label}</Link>}
        {a.notice && <p className="note">{a.notice}</p>}
      </div>
      {a.panels.map((p, i) => (
        <div key={`${p.panel}${p.id}`} className="askpanel">
          {i > 0 && <p className="headline">{p.headline}</p>}
          {dropped.includes(`${p.panel}${p.id}`) ? <p className="note">Cancelled. Nothing was saved.</p> : (
            <Typeable id={`${p.panel}${p.id}`} on={newest} register={register}>
              <AskPanel p={p} cited={cited} done={saved[`${p.panel}${p.id}`]} onDone={(m) => onSaved(`${p.panel}${p.id}`, m)} />
            </Typeable>
          )}
        </div>
      ))}
      {screen && <Link className="btn primary askopen" to={screen.to}>Open {screen.label}</Link>}
      {newest && a.next.length > 0 && <div className="starters" aria-label="What to ask next">{a.next.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>}
    </>
  );
}

/** Connects a card in the newest answer to the prompt box. */
function Typeable({ id, on, register, children }: { id: string; on: boolean; register: (key: string, t: Typed | null) => void; children: ReactNode }) {
  const mine = useMemo(() => (on ? (t: Typed | null) => register(id, t) : null), [id, on, register]);
  return <TypedContext.Provider value={mine}>{children}</TypedContext.Provider>;
}

/** What a line rests on. Its label opens what the rep can do about the first piece that isn't confirmed. */
function LineProof({ id, toConfirm, sources, dealName }: { id: string; toConfirm: boolean; sources: Source[]; dealName: string }) {
  const s = sources.find((x) => x.status !== "verified");
  const label = toConfirm ? "claimed" : s?.status;
  return (
    <EvidenceActions deal={s?.canAct ? { id: s.dealId, name: dealName } : null}>
      {label && <> <StatusLabel id={id} status={label} /></>}
      {sources.map((x) => <Cite key={x.ref} s={x} />)}
      {s && <EvidenceMenu id={id} about={{ questionKey: s.questionKey, status: s.status, summary: s.summary, fromRep: s.sourceType === "rep_entry", speaker: s.speaker }} />}
    </EvidenceActions>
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
