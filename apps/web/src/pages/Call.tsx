import { Fragment, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { nextFriday, QUESTIONS, readBackLine, type QuestionKey, type SortedPerson } from "@verity/core";
import { api, money, QUESTION_LABELS, type MeetingBriefData, type SortResult } from "../api";
import { Avatar, Icon, Pill, ScoreRing, shortDate, Skeleton } from "../components/ui";
import { BuyerConfirmCard } from "../components/BuyerConfirm";
import { Dictate } from "../components/Dictate";
import { today } from "../components/Promises";
import { useSide } from "../components/Side";
import { RecapDraft } from "./FollowUp";

type Brief = NonNullable<MeetingBriefData["brief"]>;
const MINUTES = 45;

/** One call, before and after: what to leave knowing, then one note that updates everything it touches. */
export function Call({ by }: { by: "meeting" | "deal" }) {
  const { id } = useParams(), [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ["brief", by, id], queryFn: () => api<MeetingBriefData>(`/${by === "deal" ? "deals" : "meetings"}/${id}/brief`) });
  if (q.isLoading) return <><Skeleton height={80} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const { meeting, brief: b } = q.data;
  const over = meeting ? Date.parse(meeting.at) + MINUTES * 60_000 <= Date.now() : true;
  const view = params.get("view") === "after" || (params.get("view") !== "before" && over) ? "after" : "before";
  const show = (v: "before" | "after") => setParams({ view: v }, { replace: true });
  const when = meeting && new Date(meeting.at).toLocaleString("en-US", { weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <>
      <div className="callhead">
        <div>
          <div className="crumb"><Link to="/today">Today</Link>{b && <> / <Link to={`/deals/${b.deal.id}`}>{b.deal.name}</Link></>}</div>
          <div className="note">{meeting ? `${meeting.title ?? "Meeting"}. ${when}` : "A call or conversation"}{b ? `. ${money(b.deal.amount)}` : ""}</div>
        </div>
        {b && <div className="seg" role="group" aria-label="Before or after the call">{(["before", "after"] as const).map((v) => <button key={v} type="button" aria-pressed={view === v} className={view === v ? "on" : undefined} onClick={() => show(v)}>{v === "before" ? "Before" : "After"}</button>)}</div>}
      </div>
      {!b ? <section className="card"><h1>{meeting?.title ?? "Meeting"}</h1><p>This meeting isn&rsquo;t on a deal, so there&rsquo;s nothing to get ready from. Open the company to see what we know.</p><Link className="btn primary" to="/accounts">Open Accounts</Link></section>
        : view === "before" ? <Before b={b} onOver={() => show("after")} /> : <After key={b.deal.id} data={q.data} b={b} />}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ before

function Before({ b, onOver }: { b: Brief; onOver: () => void }) {
  const theirs = useSide() === "buyer", [all, setAll] = useState(false), first = b.questions[0];
  const seats = all ? b.seats : b.seats.slice(0, 3);
  return (
    <>
      <section className="chero callgoal" aria-label="What to leave with">
        <div className="head">{theirs && b.asking && <div className="sub">They may be asking</div>}<h1>{theirs && b.asking ? `\u201c${b.asking}\u201d` : b.leave}</h1></div>
        {first ? <p><span className="sub">Ask</span>&ldquo;{first.ask}&rdquo;</p> : <p>{b.isClosed ? "Go back to what they said they wanted, and ask what changed." : "Every question is confirmed. Settle the dates together."}</p>}
      </section>
      {seats.length ? (
        <section aria-label="The people">
          <div className="seats">{seats.map((s) => (
            <div key={s.name} className="card">
              <div className="who"><Avatar name={s.name} size={40} /><div><b>{s.name}</b><div className="note">{s.title ?? "Title not known"}</div></div></div>
              <div><div className="note">{s.changed ? "May be back to asking" : "Is probably thinking"}</div><div className="big2">{s.thinking}</div></div>
              <div className="leave"><div className="note">Needs to leave with</div><div>{s.leavesWith}</div></div>
              {s.matters && <div><div className="note">{s.matters.confirmed ? "Told us what matters most" : "What matters most, to confirm"}</div><div>{s.matters.quoted ? <>&ldquo;{s.matters.text}&rdquo;</> : s.matters.text}</div></div>}
            </div>
          ))}</div>
          {b.seats.length > 3 && <button className="btn link" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${b.seats.length - 3} more`}</button>}
        </section>
      ) : <section className="card"><b>Nobody on their side has a name here yet.</b><div className="note">Ask who else should be on the call. Name them in your note afterwards and they&rsquo;ll be here next time.</div></section>}
      {b.toConfirm.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>Check these with them</h2><span className="note">Say each one back. A plain yes on a recorded call confirms it.</span></div>
          {b.toConfirm.map((x, i) => <div key={i} className="sayback"><div>&ldquo;{readBackLine(x.statement)}&rdquo;</div><div className="note">{x.label}{x.sentAt ? `. Sent to them ${shortDate(x.sentAt)}, no answer yet` : ""}</div></div>)}
        </section>
      )}
      <details className="card fold">
        <summary><h2>More to have ready</h2> <span className="note">{[b.questions.length > 1 && "another question", b.risks.length > 0 && `${b.risks.length} risk${b.risks.length === 1 ? "" : "s"}`, b.lastHeard.length > 0 && "what they said last", b.steps.length > 0 && "the plan"].filter(Boolean).join(", ") || "the Proof score"}</span></summary>
        <div className="callmore">
          {b.questions.slice(1).map((x) => <div key={x.key}><h3>Ask as well</h3><p>&ldquo;{x.ask}&rdquo;</p></div>)}
          {b.risks.length > 0 && <div><h3>Risks to watch</h3><ul>{b.risks.map((r) => <li key={r}>{r}</li>)}</ul></div>}
          {b.lastHeard.length > 0 && <div><h3>What they said last</h3>{b.lastHeard.map((x, i) => <p key={i}>&ldquo;{x.quote}&rdquo;<span className="note"> {x.speaker ? `${x.speaker}, ` : ""}{shortDate(x.at)}</span></p>)}</div>}
          {b.steps.length > 0 && <div><h3>The plan</h3><ul>{b.steps.map((s) => <li key={s.text}>{s.text}{s.owner_name && <span className="note"> {s.owner_name}</span>}{s.committed && <span className="note">, agreed</span>}</li>)}</ul></div>}
          <div><h3>Proof score</h3><div className="who"><ScoreRing score={b.deal.truthScore} size={64} stroke={7} /><span className="note">Each answer you get from the buyer raises it.</span></div>{b.deal.nextStep && <p className="note">Next step on record: {b.deal.nextStep}</p>}{b.deal.closeDate && <p className="note">Closes {shortDate(b.deal.closeDate)}</p>}</div>
        </div>
      </details>
      <div><button className="btn primary" onClick={onOver}>The call is over</button></div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ after

interface Item { on: boolean }
interface Draft {
  points: (Item & { summary: string; question: string; who: string | null })[];
  promises: (Item & { text: string; buyer: string | null; due: string })[];
  closeDate: (Item & { value: string; was: string | null }) | null;
  people: (Item & SortedPerson)[];
  lead: boolean; risk: boolean; known: string[]; rules: boolean;
}
const toDraft = (r: SortResult): Draft => ({
  points: r.points.map((p) => ({ on: true, summary: p.summary, question: p.questionKey ?? "", who: p.who })),
  promises: r.promises.map((p) => ({ on: true, text: p.text, buyer: p.buyer, due: p.due && p.due >= today() ? p.due : nextFriday(today()) })),
  closeDate: r.closeDate ? { on: true, value: r.closeDate, was: r.wasCloseDate } : null,
  people: r.people.map((p) => ({ on: true, ...p })), lead: true, risk: false, known: r.known, rules: r.by === "rules",
});
type Saved = { saved: { points: number; promises: number; people: number; changed: string[] }; atRisk: { questionKey: string; speaker: string | null; said: string }[]; heardFrom: string | null };

/** What happened? One note, sorted into what it changes. The person keeps, fixes or leaves out each line before anything is saved. */
function After({ data, b }: { data: MeetingBriefData; b: Brief }) {
  const qc = useQueryClient(), nav = useNavigate(), id = b.deal.id, meeting = data.meeting;
  const [note, setNote] = useState(""), [problem, setProblem] = useState<string | null>(null), [draft, setDraft] = useState<Draft | null>(null);
  const [call, setCall] = useState<Upload | null>(null);
  const sort = useMutation({ mutationFn: () => api<SortResult>(`/deals/${id}/sort`, { method: "POST", body: JSON.stringify({ note, today: today() }) }), onSuccess: (r) => setDraft(toDraft(r)) });
  const refresh = () => { for (const k of ["today", "home", "company", "deal", "deals", "deals-home", "accounts-home", "promises", "confirm", "forecast", "brief", "home-org"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const save = useMutation({
    mutationFn: (d: Draft) => {
      const promises = d.promises.filter((p) => p.on), mine = promises.find((p) => !p.buyer);
      return api<Saved>(`/deals/${id}/after`, { method: "POST", body: JSON.stringify({
        meetingId: meeting?.mine ? meeting.id : null, risk: d.risk,
        points: d.points.filter((p) => p.on).map((p) => ({ questionKey: p.question, summary: p.summary.trim(), who: p.who })),
        promises: promises.map(({ text, buyer, due }) => ({ text: text.trim(), buyer, due })),
        closeDate: d.closeDate?.on ? d.closeDate.value : null,
        nextStep: mine && d.lead && b.mine && !b.isClosed ? `${mine.text.trim()}, by ${shortDate(mine.due)}` : null,
        people: d.people.filter((p) => p.on).map(({ name, title }) => ({ name, title })),
      }) });
    },
    onSuccess: refresh,
  });
  const nothing = useMutation({ mutationFn: () => api(`/meetings/${meeting!.id}/debrief`, { method: "POST", body: JSON.stringify({ outcome: "not_yet", questionKey: b.questions[0]?.key ?? null }) }), onSuccess: () => { refresh(); nav("/today"); } });

  if (save.data) return <Done r={save.data} b={b} refresh={refresh} again={() => { save.reset(); setDraft(null); setNote(""); }} />;
  const n = draft ? draft.points.filter((p) => p.on).length + draft.promises.filter((p) => p.on).length + draft.people.filter((p) => p.on).length + (draft.closeDate?.on ? 1 : 0) : 0;
  const missing = !draft ? null : draft.points.some((p) => p.on && !p.question) ? "Choose what each thing they said answers." : draft.points.some((p) => p.on && p.summary.trim().length < 3) || draft.promises.some((p) => p.on && p.text.trim().length < 3) ? "Fill in the empty line, or leave it out." : null;
  const recapId = call?.followUpId ?? data.recorded?.followUpId ?? null;
  return (
    <>
      <h1 className="what">What happened?</h1>
      {meeting?.done && !draft && <div className="note">You already logged this meeting. Anything you add here is saved too.</div>}
      {data.recorded && !call && <section className="card heard"><b>We have the recording of this one.</b><div className="note">{data.recorded.heard ? `${data.recorded.heard} thing${data.recorded.heard === 1 ? "" : "s"} the buyer said ${data.recorded.heard === 1 ? "is" : "are"} already on the deal.` : "Nothing the buyer said in it answers a question yet."} Add only what it missed.</div></section>}
      <form className="card callnote" onSubmit={(e: FormEvent) => { e.preventDefault(); if (note.trim().length >= 3) sort.mutate(); }}>
        <label htmlFor="note">{data.canReadPhotos ? "Say it, type it, or add a photo of your notes." : "Say it or type it."} We&rsquo;ll sort it out.</label>
        <textarea id="note" rows={4} maxLength={8000} value={note} onChange={(e) => setNote(e.target.value)} placeholder={`Marcus said legal takes about a month. I\u2019ll send Kevin the security answers by Wednesday.`} />
        <div className="g-btns">
          <button className={`btn${draft ? "" : " light"}`} disabled={note.trim().length < 3 || sort.isPending}>{sort.isPending ? "Sorting\u2026" : draft ? "Sort it again" : "Sort it for me"}</button>
          <Dictate label="Talk" onText={(t) => { setProblem(null); setNote((x) => `${x}${x && !x.endsWith(" ") ? " " : ""}${t}`); }} onProblem={setProblem} />
          {data.canReadPhotos && <PhotoButton dealId={id} onText={(t) => { setProblem(null); setNote((x) => (x.trim() ? `${x.trim()}\n${t}` : t)); }} onProblem={setProblem} />}
          <TranscriptButton dealId={id} onDone={(r) => { setProblem(null); setCall(r); refresh(); }} onProblem={setProblem} />
          {meeting?.mine && !meeting.done && !draft && <button type="button" className="btn link" disabled={nothing.isPending} onClick={() => nothing.mutate()}>Nothing new came up</button>}
        </div>
        {(problem || sort.error || nothing.error) && <div className="error" role="alert">{problem ?? ((sort.error ?? nothing.error) as Error).message}</div>}
      </form>
      {call && <section className="card heard" role="status"><b>We read {call.lines} line{call.lines === 1 ? "" : "s"} of the call.</b><div>{call.evidenceStored === null ? "The transcript is saved. Finding the buyer\u2019s answers in it isn\u2019t available right now." : `${call.evidenceStored} thing${call.evidenceStored === 1 ? "" : "s"} the buyer said went on the deal.`}{call.readBack.length > 0 && ` They agreed to ${call.readBack.length} thing${call.readBack.length === 1 ? "" : "s"} you read back.`}</div>{call.crmProposals > 0 && <Link to="/today#paperwork">{call.crmProposals} CRM change{call.crmProposals === 1 ? "" : "s"} to approve</Link>}</section>}
      {recapId && <details className="card fold" open={call ? true : undefined}><summary><h2>Send the recap</h2> <span className="note">Drafted from the recording</span></summary><div style={{ marginTop: 14 }}><RecapDraft id={recapId} onDone={refresh} /></div></details>}
      {draft && <Sorted d={draft} set={setDraft} b={b} hasMeeting={!!meeting?.mine} />}
      {draft && (
        <div className="callsave">
          <button className="btn primary" disabled={!!missing || save.isPending || (!n && !draft.risk)} onClick={() => save.mutate(draft)}>{save.isPending ? "Saving\u2026" : n ? `Save ${n === 1 ? "it" : `these ${n}`}` : "Save"}</button>
          <span className="note">{missing ?? "Nothing is saved until you say so, and nothing goes to the buyer."}</span>
          {save.error && <div className="error" role="alert">{(save.error as Error).message}</div>}
        </div>
      )}
    </>
  );
}

function Card({ kind, on, flip, foot, children }: { kind: string; on: boolean; flip: () => void; foot?: ReactNode; children: ReactNode }) {
  return (
    <div className={`card sorted${on ? "" : " off"}`}>
      <div className="top"><span className="note">{kind}</span><button type="button" className="keep" aria-pressed={on} onClick={flip}>{on ? <><Icon name="check" size={14} />Keep</> : "Left out"}</button></div>
      <fieldset disabled={!on}>{children}</fieldset>
      {foot && <div className="note foot">{foot}</div>}
    </div>
  );
}

function Sorted({ d, set, b, hasMeeting }: { d: Draft; set: (d: Draft) => void; b: Brief; hasMeeting: boolean }) {
  const put = <K extends "points" | "promises" | "people">(k: K, i: number, x: Partial<Draft[K][number]>) => set({ ...d, [k]: d[k].map((y, j) => (j === i ? { ...y, ...x } : y)) });
  const lead = d.promises.findIndex((p) => p.on && !p.buyer), canChange = b.mine && !b.isClosed;
  const names = [...new Set([...d.known, ...d.points.map((p) => p.who), ...d.promises.map((p) => p.buyer), ...d.people.map((p) => p.name)].filter((x): x is string => !!x))];
  const people = names.map((x) => <option key={x} value={x}>{x}</option>);
  const none = !d.points.length && !d.promises.length && !d.people.length && !d.closeDate;
  return (
    <section aria-label="What this changes">
      <h2 className="big2">{none ? "Nothing to sort yet. Add a line below." : "Here\u2019s what that changes"}</h2>
      <div className="sortgrid">
        {d.points.map((p, i) => (
          <Card key={`p${i}`} kind="What they said" on={p.on} flip={() => put("points", i, { on: !p.on })} foot="To confirm, until they say it in an email or on a recorded call.">
            <textarea rows={2} maxLength={2000} value={p.summary} aria-label="What they said" onChange={(e) => put("points", i, { summary: e.target.value })} />
            <select value={p.question} aria-label="What it answers" onChange={(e) => put("points", i, { question: e.target.value })}><option value="" disabled>What does it answer?</option>{QUESTIONS.map((q) => <option key={q.key} value={q.key}>{q.label}</option>)}</select>
            <select value={p.who ?? ""} aria-label="Who said it" onChange={(e) => put("points", i, { who: e.target.value || null })}><option value="">Who said it?</option>{people}</select>
          </Card>
        ))}
        {d.closeDate && (
          <Card kind="Signing date" on={d.closeDate.on} flip={() => set({ ...d, closeDate: { ...d.closeDate!, on: !d.closeDate!.on } })} foot="Changes here, on your forecast and in your CRM.">
            <div className="say">{d.closeDate.was ? `Moves from ${shortDate(d.closeDate.was)} to` : "They\u2019ll sign by"}</div>
            <input type="date" value={d.closeDate.value} aria-label="Signing date" onChange={(e) => e.target.value && set({ ...d, closeDate: { ...d.closeDate!, value: e.target.value } })} />
          </Card>
        )}
        {d.promises.map((p, i) => (
          <Card key={`n${i}`} kind={p.buyer ? `${p.buyer.split(" ")[0]} promised` : "Your next step"} on={p.on} flip={() => put("promises", i, { on: !p.on })}
            foot={i === lead && canChange ? <label className="notecheck"><input type="checkbox" checked={d.lead} onChange={(e) => set({ ...d, lead: e.target.checked })} /> Also the deal&rsquo;s next step, here and in your CRM</label> : "Shows on Today and in the Monday review."}>
            <textarea rows={2} maxLength={300} value={p.text} aria-label="What happens next" onChange={(e) => put("promises", i, { text: e.target.value })} />
            <select value={p.buyer ?? ""} aria-label="Who does it" onChange={(e) => put("promises", i, { buyer: e.target.value || null })}><option value="">You</option>{people}</select>
            <label className="by">By <input type="date" min={today()} value={p.due} onChange={(e) => e.target.value && put("promises", i, { due: e.target.value })} /></label>
          </Card>
        ))}
        {d.people.map((p, i) => (
          <Card key={`w${i}`} kind="Someone new" on={p.on} flip={() => put("people", i, { on: !p.on })} foot="Added to the company page.">
            <input value={p.name} maxLength={120} aria-label="Name" onChange={(e) => put("people", i, { name: e.target.value })} />
            <input value={p.title ?? ""} maxLength={200} aria-label="Title" placeholder="Title, if you know it" onChange={(e) => put("people", i, { title: e.target.value || null })} />
          </Card>
        ))}
      </div>
      <div className="g-btns">
        {d.points.length < 8 && <button type="button" className="btn" onClick={() => set({ ...d, points: [...d.points, { on: true, summary: "", question: "", who: null }] })}><Icon name="plus" />They said something else</button>}
        {d.promises.length < 6 && <button type="button" className="btn" onClick={() => set({ ...d, promises: [...d.promises, { on: true, text: "", buyer: null, due: nextFriday(today()) }] })}><Icon name="plus" />A next step</button>}
        {hasMeeting && <label className="notecheck"><input type="checkbox" checked={d.risk} onChange={(e) => set({ ...d, risk: e.target.checked })} /> A new risk came up</label>}
      </div>
    </section>
  );
}

/** Saved. The one thing left is getting the buyer to say yes to it. */
function Done({ r, b, refresh, again }: { r: Saved; b: Brief; refresh: () => void; again: () => void }) {
  const { saved } = r, [sent, setSent] = useState(false);
  const list = [saved.points && `${saved.points} thing${saved.points === 1 ? "" : "s"} they said`, saved.changed.includes("close_date") && "the new signing date", saved.promises && `${saved.promises} next step${saved.promises === 1 ? "" : "s"}`, saved.people && `${saved.people} new ${saved.people === 1 ? "person" : "people"}`].filter(Boolean) as string[];
  const crm = saved.changed.length > 0;
  return (
    <>
      <section className="chero callgoal" role="status">
        <div className="head"><div className="sub">Saved to {b.deal.name}</div><h1>{saved.points && b.mine && !sent ? "Now get their yes." : "You\u2019re done."}</h1></div>
        <p>{list.length ? `We saved ${list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0]}.` : "We logged the meeting."}{crm ? " The deal\u2019s changes go to your CRM too." : ""}</p>
        <div className="g-btns"><Link className="btn light" to="/today">Back to Today</Link><Link className="btn" to={`/deals/${b.deal.id}`}>Open {b.deal.name}</Link><button className="btn" onClick={again}>Add more</button></div>
      </section>
      {r.atRisk.map((x) => <section key={x.questionKey} className="card warm"><b>&ldquo;{QUESTION_LABELS[x.questionKey as QuestionKey]}&rdquo; still shows At risk.</b><div className="note">{x.speaker ?? "The buyer"} last said &ldquo;{x.said.replace(/[.\s]+$/, "")}&rdquo;. It changes when they confirm your update.</div></section>)}
      {saved.points > 0 && b.mine && <Fragment><BuyerConfirmCard dealId={b.deal.id} startWith={{ name: r.heardFrom ?? "" }} recap onAnswered={refresh} onSent={() => setSent(true)} onCancel={() => setSent(true)} /></Fragment>}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ ways in

/** Phone photos are several megabytes. A smaller copy is just as readable. */
async function shrink(file: File): Promise<{ type: string; data: string }> {
  const img = await createImageBitmap(file), k = Math.min(1, 1800 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return { type: "image/jpeg", data: c.toDataURL("image/jpeg", 0.85).split(",")[1]! };
}
function PhotoButton({ dealId, onText, onProblem }: { dealId: string; onText: (t: string) => void; onProblem: (m: string) => void }) {
  const m = useMutation({
    mutationFn: async (f: File) => { const photo = await shrink(f).catch(() => { throw new Error("That file can\u2019t be opened as a photo. Use a JPG or PNG."); }); return api<{ text: string }>(`/deals/${dealId}/read-photo`, { method: "POST", body: JSON.stringify(photo) }); },
    onSuccess: (r) => onText(r.text), onError: (e: Error) => onProblem(e.message),
  });
  return <label className={`btn filebtn${m.isPending ? " busy" : ""}`}>{m.isPending ? "Reading\u2026" : "Add a photo"}<input type="file" accept="image/*" disabled={m.isPending} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) m.mutate(f); }} /></label>;
}
interface Upload { lines: number; evidenceStored: number | null; readBack: string[]; followUpId: string | null; crmProposals: number }
/** The .vtt file Zoom, Teams and Meet save beside a recording. The buyer's words in it count as theirs. */
function TranscriptButton({ dealId, onDone, onProblem }: { dealId: string; onDone: (r: Upload) => void; onProblem: (m: string) => void }) {
  const m = useMutation({
    mutationFn: async (f: File) => api<Upload>(`/deals/${dealId}/calls`, { method: "POST", body: JSON.stringify({ source: "upload", title: f.name.replace(/\.vtt$/i, ""), occurredAt: new Date(f.lastModified).toISOString(), vtt: await f.text() }) }),
    onSuccess: onDone, onError: (e: Error) => onProblem(e.message),
  });
  return <label className={`btn filebtn${m.isPending ? " busy" : ""}`} title="A .vtt transcript from Zoom, Teams or Google Meet">{m.isPending ? "Reading\u2026" : "Add a transcript"}<input type="file" accept=".vtt,text/vtt" disabled={m.isPending} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) m.mutate(f); }} /></label>;
}
