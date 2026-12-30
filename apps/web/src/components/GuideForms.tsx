import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { BetStage } from "@verity/core";
import { api, type Guide, type GuideBet } from "../api";

export type Act = (a: { path: string; method: "POST" | "PATCH" | "DELETE"; body?: unknown }) => Promise<Guide>;
type Kind = "first" | "share" | "second" | "intro" | "after_reply";
interface Draft { subject: string; body: string; unsourced: string[]; to: { name: string; title: string | null; email: string | null } | null }

/** A short email for the rep to read, change and send from their own mailbox. Selverity never sends it. */
export function EmailDraft({ g, bet, kind, to, act, close, about }: { /** The question to ask, when it isn't the play's own. */ about?: string; g: Guide; bet: GuideBet; kind: Kind; to: string | null; act: Act; close: () => void }) {
  const [person, setPerson] = useState(to ?? "");
  const [d, setD] = useState<Draft | null>(null);
  const [ask, setAsk] = useState("");
  const [copied, setCopied] = useState(false);
  const write = useMutation({
    mutationFn: (instruction: string | null) => api<Draft>(`/accounts/${g.account.id}/guide/bets/${encodeURIComponent(bet.id)}/email`, { method: "POST", body: JSON.stringify({ kind, person: person.trim() || null, instruction, ask: about ?? null, current: d && instruction ? { subject: d.subject, body: d.body } : null }) }),
    onSuccess: (r) => { setD(r); setAsk(""); },
  });
  const sent = useMutation({ mutationFn: () => act({ path: `/bets/${encodeURIComponent(bet.id)}/touches`, method: "POST", body: { kind: "sent", person: person.trim() || null } }), onSuccess: close });
  useEffect(() => { write.mutate(null); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const copy = () => { void navigator.clipboard?.writeText(`${d!.subject}\n\n${d!.body}`); setCopied(true); setTimeout(() => setCopied(false), 1500); };
  const people = [...new Set([...bet.approach.people.map((p) => p.name), ...g.people.map((p) => p.name)])];
  return (
    <section className="g-card" aria-label="Email draft">
      <h2>{kind === "intro" ? "Ask for the introduction" : kind === "after_reply" ? "Your follow-up" : "Your email"}</h2>
      <label className="field">To<input list={`to-${bet.id}`} value={person} maxLength={120} placeholder="Their name" onChange={(e) => setPerson(e.target.value)} /><datalist id={`to-${bet.id}`}>{people.map((p) => <option key={p} value={p} />)}</datalist></label>
      {!d && write.isPending && <p className="g-small" role="status">Writing it…</p>}
      {write.error && <div className="error" role="alert">{(write.error as Error).message}{!d && <> <button className="linkbtn" onClick={() => write.mutate(null)}>Try again</button></>}</div>}
      {d && <>
        <label className="field">Subject<input value={d.subject} maxLength={200} onChange={(e) => setD({ ...d, subject: e.target.value })} /></label>
        <label className="field">Message<textarea rows={9} value={d.body} maxLength={4000} onChange={(e) => setD({ ...d, body: e.target.value })} /></label>
        {d.unsourced.length > 0 && <div className="g-warn">I can't trace {d.unsourced.join(", ")} to anything I read. Check {d.unsourced.length === 1 ? "it" : "them"} before you send this.</div>}
        {g.claude && <form className="g-btns" onSubmit={(e) => { e.preventDefault(); if (ask.trim()) write.mutate(ask.trim()); }}>
          <input aria-label="What to change" placeholder="Tell me what to change, like 'shorter'" value={ask} maxLength={500} onChange={(e) => setAsk(e.target.value)} style={{ flex: "1 1 240px" }} />
          <button className="btn" disabled={!ask.trim() || write.isPending}>{write.isPending ? "Rewriting…" : "Rewrite it"}</button></form>}
        <div className="g-btns">
          <a className="btn primary" href={`mailto:${encodeURIComponent(d.to?.name === person.trim() ? d.to?.email ?? "" : "")}?subject=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.body)}`}>Open in my email</a>
          <button className="btn" onClick={copy}>{copied ? "Copied" : "Copy it"}</button>
          <button className="btn" disabled={sent.isPending || !person.trim()} title={person.trim() ? undefined : "Add who it's for first"} onClick={() => sent.mutate()}>I sent it</button>
          <button className="btn" onClick={close}>Close</button>
        </div>
        <p className="g-small">It goes from your own mailbox. Tell me once you've sent it, and I'll keep track of when to follow up.</p>
        {sent.error && <div className="error" role="alert">{(sent.error as Error).message}</div>}
      </>}
      {!d && !write.isPending && <button className="btn" style={{ alignSelf: "flex-start" }} onClick={close}>Close</button>}
    </section>
  );
}

/** A warm way in beats any cold message, so it changes the approach. */
export function KnowSomeone({ bet, act, close }: { bet: GuideBet; act: Act; close: (who: string | null) => void }) {
  const [person, setPerson] = useState(""), [note, setNote] = useState("");
  const m = useMutation({ mutationFn: () => act({ path: `/bets/${encodeURIComponent(bet.id)}/touches`, method: "POST", body: { kind: "warm", person, note: note || null } }), onSuccess: () => close(person.trim()) });
  return (
    <form className="g-card" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <div><h2>Who can open the door?</h2><p>A colleague who knows someone, a past customer who works there now, anyone they'd answer.</p></div>
      <label className="field">Their name<input autoFocus value={person} maxLength={120} onChange={(e) => setPerson(e.target.value)} /></label>
      <label className="field">How do they know people there?<textarea rows={2} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
      {m.error && <div className="error" role="alert">{(m.error as Error).message}</div>}
      <div className="g-btns"><button className="btn primary" disabled={!person.trim() || m.isPending}>{m.isPending ? "Working out the way in…" : "Plan around them"}</button><button type="button" className="btn" onClick={() => close(null)}>Cancel</button></div>
    </form>
  );
}

const OUTCOMES = [["talked", "They talked with me"], ["referred", "They pointed me to someone else"], ["no", "They said no"]] as const;

/** What came back. The rep's note moves a bet to Heard. Only the buyer can confirm it. */
export function SomeoneReplied({ g, bet, act, close }: { g: Guide; bet: GuideBet; act: Act; close: (stage: BetStage | null) => void }) {
  const [person, setPerson] = useState(bet.person ?? ""), [outcome, setOutcome] = useState<(typeof OUTCOMES)[number][0]>("talked"), [note, setNote] = useState(""), [referredTo, setReferred] = useState("");
  const m = useMutation({ mutationFn: () => act({ path: `/bets/${encodeURIComponent(bet.id)}/touches`, method: "POST", body: { kind: "replied", person, outcome, note: note || null, referredTo: outcome === "referred" ? referredTo : null } }),
    onSuccess: (n) => close(n.bets.find((b) => b.id === n.currentId)?.stage ?? null) });
  const ready = person.trim() && (outcome !== "talked" || note.trim()) && (outcome !== "referred" || referredTo.trim());
  return (
    <form className="g-card" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <h2>What came back?</h2>
      <label className="field">Who<input autoFocus list={`who-${bet.id}`} value={person} maxLength={120} onChange={(e) => setPerson(e.target.value)} /><datalist id={`who-${bet.id}`}>{g.people.map((p) => <option key={p.name} value={p.name} />)}</datalist></label>
      <fieldset className="g-radios"><legend>What happened</legend>{OUTCOMES.map(([k, l]) => <label key={k}><input type="radio" name="outcome" checked={outcome === k} onChange={() => setOutcome(k)} />{l}</label>)}</fieldset>
      {outcome === "referred" && <label className="field">Who did they point you to?<input value={referredTo} maxLength={120} onChange={(e) => setReferred(e.target.value)} /></label>}
      <label className="field">{outcome === "talked" ? "What did they tell you?" : "Anything worth remembering?"}<textarea rows={4} value={note} maxLength={3000} onChange={(e) => setNote(e.target.value)} placeholder={outcome === "talked" ? "As close to their own words as you can" : "Optional"} /></label>
      {outcome === "talked" && <p className="g-small">This is saved as your note. It counts as confirmed only when they say so themselves.</p>}
      {m.error && <div className="error" role="alert">{(m.error as Error).message}</div>}
      <div className="g-btns"><button className="btn primary" disabled={!ready || m.isPending}>{m.isPending ? "Reading it…" : "Save it"}</button><button type="button" className="btn" onClick={() => close(null)}>Cancel</button></div>
    </form>
  );
}
