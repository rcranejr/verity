import { Fragment, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { forTheBuyer, QUESTIONS } from "@verity/core";
import { api, QUESTION_LABELS } from "../api";
import { useTyped } from "./AskForms";
import { QrCode } from "./QrCode";
import { shortDate } from "./ui";

type Kind = "claim" | "agreed" | "question";

type Req = {
  id: string; buyerName: string; buyerTitle: string | null; createdAt: string; openedAt: string | null; completedAt: string | null;
  expired: boolean; email: string | null; emailedAt: string | null; checked: boolean; note: string | null; link: string | null; passedFrom: string | null;
  items: { questionKey: string | null; statement: string; kind: Kind; answer: "confirmed" | "corrected" | null; correction: string | null }[];
};
type Person = { name: string; title: string | null; email: string | null };
export type ConfirmData = { canSend: boolean; canCheck: boolean; people: Person[]; draft: { questionKey: string | null; askId: string | null; statement: string }[]; agreed: { questionKey: string; statement: string; by: string | null }[]; open: { questionKey: string; statement: string }[]; requests: Req[] };
type Line = { questionKey: string | null; askId: string | null; statement: string; kind: Kind; /** Who said it, for something already agreed. */ by?: string | null; /** Unset until the rep chooses: another person's words stay out unless they tick them. */ on?: boolean };

const KIND_HEAD: Record<Kind, string> = { claim: "What we heard, for them to confirm", question: "Questions they can answer", agreed: "Already agreed, shown so it's all in one place" };

/** For a buyer sitting next to the rep: they open the page on their own phone, and the code still goes to their own inbox. */
function InPerson({ link, canCheck }: { link: string; canCheck: boolean }) {
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
      <QrCode url={link} />
      <div className="note" style={{ flex: "1 1 160px" }}>Ask them to point their phone's camera at this. They answer on their own phone{canCheck ? ", with a code sent to their work email, so it counts as theirs." : <>. Their answers stay &ldquo;To confirm&rdquo; until email is set up.</>}</div>
    </div>
  );
}

const isOn = (l: Line, name: string) => l.on ?? (!l.by || l.by.toLowerCase() === name.trim().toLowerCase());

/**
 * Buyer Confirm on the Deal Room: send the buyer "here's what we heard", see what they confirmed or corrected.
 * Each answer lands as buyer evidence, so a claim turns verified in the buyer's own words.
 */
export function BuyerConfirmCard({ dealId, onAnswered, startWith, recap, only, onSent, onCancel }: { /** Opened for one thing: just the form, not what was sent before. */ only?: boolean; /** Straight after a note: only the recap to send, not what was sent before. */ recap?: boolean; onCancel?: () => void; dealId: string; onAnswered: () => void; startWith?: { name: string; lines?: (Omit<Line, "on" | "kind"> & { /** A statement to confirm unless it says otherwise. */ kind?: "claim" | "question" })[]; emailIt?: boolean }; onSent?: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["confirm", dealId], queryFn: () => api<ConfirmData>(`/deals/${dealId}/confirm`) });
  const [form, setForm] = useState<{ name: string; title: string; email: string; emailIt: boolean; lines: Line[] } | null>(null);
  const [sent, setSent] = useState<{ link: string; to: string | null; problem: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const [scan, setScan] = useState<string | null>(null);   // the link being shown as a code, for a buyer in the room
  const refresh = () => { qc.invalidateQueries({ queryKey: ["confirm", dealId] }); onAnswered(); };
  const send = useMutation({
    mutationFn: () => api<{ link: string; emailed: boolean; emailProblem: string | null }>(`/deals/${dealId}/confirm`, { method: "POST", body: JSON.stringify({
      buyerName: form!.name, buyerTitle: form!.title || null, buyerEmail: form!.email.trim() || null, emailIt: form!.emailIt && !!q.data?.canCheck,
      items: form!.lines.filter((l) => isOn(l, form!.name) && l.statement.trim().length >= 3).map(({ questionKey, askId, statement, kind }) => ({ questionKey, askId, kind, statement: statement.trim() })),
    }) }),
    onSuccess: (r) => { setSent({ link: `${window.location.origin}${r.link}`, to: r.emailed ? form!.email.trim() : null, problem: r.emailProblem }); setForm(null); refresh(); onSent?.(); },
  });
  const withdraw = useMutation({ mutationFn: (id: string) => api(`/confirm/${id}/withdraw`, { method: "POST", body: "{}" }), onSuccess: refresh });
  /** Someone already on the account: their title and address fill in. */
  const known = (name: string) => { const n = name.trim().toLowerCase(); return n ? q.data?.people.find((p) => p.name.toLowerCase() === n) ?? q.data?.people.find((p) => p.name.toLowerCase().split(" ")[0] === n) : undefined; };
  const start = (name = "") => {
    const draft: NonNullable<NonNullable<typeof startWith>["lines"]> = startWith?.lines ?? q.data?.draft ?? [];
    // Sent for one thing, it stays about that. From the Deal Room it's the whole of what was agreed, and a question or two.
    const whole = !startWith?.lines && !recap && !only;
    const lines: Line[] = [
      ...draft.map((d) => ({ ...d, kind: d.kind ?? ("claim" as const), on: !whole || !d.questionKey || forTheBuyer(d.questionKey) })),
      ...(whole ? q.data?.open ?? [] : []).map((d, i) => ({ ...d, askId: null, kind: "question" as const, on: i < 2 })),
      ...(whole ? q.data?.agreed ?? [] : []).map((d) => ({ ...d, askId: null, kind: "agreed" as const, on: undefined })),
    ].slice(0, 16);
    setSent(null);
    const p = known(name);
    setForm({ name: p?.name ?? name, title: p?.title ?? "", email: p?.email ?? "", emailIt: startWith?.emailIt ?? true, lines: lines.some((l) => l.kind !== "agreed") ? lines : [{ questionKey: "why_change", askId: null, statement: "", kind: "claim", on: true }, ...lines] });
  };
  // Opened from Ask: the form is open from the start, once.
  const started = useRef(false);
  useEffect(() => { if (startWith && q.data?.canSend && !started.current) { started.current = true; start(startWith.name); } });
  const ready = form?.lines.filter((l) => l.on && l.kind !== "agreed" && l.statement.trim().length >= 3).length ?? 0;
  const needsEmail = !!form && !!q.data?.canCheck && !form.email.trim();
  const button = form?.emailIt && q.data?.canCheck ? "Email it to them" : "Create link";
  useTyped(form ? { button, say: button === "Create link" ? null : "send", missing: !form.name.trim() ? "Add the buyer's name first" : needsEmail ? "Add the buyer's work email first" : !ready ? "Keep at least one thing for them to answer" : null, busy: send.isPending, submit: () => send.mutate(), ...(recap || only ? { cancel: () => { setForm(null); onCancel?.(); return only ? "Cancelled. Nothing was sent." : "The recap wasn't sent. Your note is saved."; } } : {}) } : null);
  if (!q.data) return null;
  const { canSend, canCheck, people, draft, requests } = q.data;
  if (!canSend && (recap || only || !requests.length)) return null;
  const setLine = (i: number, l: Partial<Line>) => setForm((f) => f && { ...f, lines: f.lines.map((x, j) => (j === i ? { ...x, ...l } : x)) });
  const copy = (text: string) => { void navigator.clipboard?.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); };

  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }} aria-label="Buyer Confirm">
      <h2>{recap ? "Send them a recap to confirm" : only ? (startWith?.lines?.every((l) => l.kind === "question") ? "Ask the buyer" : "Ask the buyer to confirm") : "What we agreed"}</h2>
      <div className="note">Send the buyer one page of what you agreed. Each line they confirm, correct or answer in their own words becomes buyer-confirmed evidence, and they can pass it to a colleague.</div>
      {canSend && !canCheck && <div className="note" style={{ color: "#92400e" }}>Email isn't set up yet, so Selverity can't check who answered. Answers are saved &ldquo;To confirm&rdquo; until it is.</div>}

      {canSend && !form && !recap && !only && (
        <button className="btn primary" onClick={() => start()}>
          {draft.length ? `Send them ${draft.length} thing${draft.length === 1 ? "" : "s"} to confirm` : "Send them what we agreed"}
        </button>
      )}

      {sent && (
        <div className="tile" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>{sent.to ? `Sent to ${sent.to}. Replies come to you.` : "Link ready. Send it from your own email."}</div>
          {sent.problem && <div className="error">Selverity couldn't email it: {sent.problem}. You can send the link yourself, but their answers stay &ldquo;To confirm&rdquo; until email works.</div>}
          {canCheck && !sent.problem && <div className="note">{sent.to ? "This link works too. If they open it from you, they" : "They"}'ll get a code at their work address before they answer.</div>}
          <input readOnly value={sent.link} aria-label="Buyer Confirm link" onFocus={(e) => e.target.select()} />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn" onClick={() => copy(sent.link)}>{copied ? "Copied" : "Copy link"}</button>
            <button className="btn" aria-expanded={scan === sent.link} onClick={() => setScan(scan === sent.link ? null : sent.link)}>They're with me now</button>
          </div>
          {scan === sent.link && <InPerson link={sent.link} canCheck={canCheck} />}
        </div>
      )}

      {form && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <input placeholder="Buyer's name" aria-label="Buyer's name" value={form.name} list={`people-${dealId}`}
            onChange={(e) => { const p = people.find((x) => x.name === e.target.value); setForm({ ...form, name: e.target.value, ...(p ? { title: p.title ?? form.title, email: p.email ?? form.email } : {}) }); }} />
          <datalist id={`people-${dealId}`}>{people.map((p) => <option key={p.name} value={p.name} />)}</datalist>
          <div style={{ display: "flex", gap: 8 }}>
            <input placeholder="Title (optional)" aria-label="Buyer's title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} style={{ flex: 1, minWidth: 0 }} />
            <input type="email" placeholder={canCheck ? "Work email" : "Work email (optional)"} aria-label="Buyer's email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} style={{ flex: 1, minWidth: 0 }} />
          </div>
          {canCheck && (
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
              <input type="checkbox" checked={form.emailIt} onChange={(e) => setForm({ ...form, emailIt: e.target.checked })} /> Email it to them for me
            </label>
          )}
          {form.lines.map((l, i) => (
            <Fragment key={i}>
            {l.kind !== form.lines[i - 1]?.kind && <div className="lbl" style={{ marginTop: 4 }}>{KIND_HEAD[l.kind]}</div>}
            {l.kind === "agreed" ? (
              <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 14, lineHeight: 1.45 }}>
                <input type="checkbox" checked={isOn(l, form.name)} onChange={(e) => setLine(i, { on: e.target.checked })} style={{ marginTop: 3 }} />
                <span>&ldquo;{l.statement}&rdquo;{l.by && <span className="note"> {l.by}</span>}</span>
              </label>
            ) : <div className="tile" style={{ display: "flex", flexDirection: "column", gap: 6, opacity: l.on ? 1 : 0.55 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="checkbox" checked={l.on} onChange={(e) => setLine(i, { on: e.target.checked })} aria-label="Include" />
                {l.questionKey === null ? <span className="note">About the account</span> : <select value={l.questionKey} onChange={(e) => setLine(i, { questionKey: e.target.value })} aria-label="Question" style={{ flex: 1, minWidth: 0 }}>
                  {QUESTIONS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                </select>}
              </div>
              <textarea rows={2} value={l.statement} maxLength={500} onChange={(e) => setLine(i, { statement: e.target.value })} aria-label="Statement"
                placeholder="Write it the way the buyer would say it" />
            </div>}
            </Fragment>
          ))}
          {form.lines.length < 16 && <button className="btn" onClick={() => setForm({ ...form, lines: [{ questionKey: "why_now", askId: null, statement: "", kind: "claim", on: true }, ...form.lines] })}>Add a line</button>}
          {send.error && <div className="error">{(send.error as Error).message}</div>}
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn primary" disabled={!form.name.trim() || needsEmail || !ready || send.isPending} onClick={() => send.mutate()}>{send.isPending ? "Sending…" : `${button} (${ready})`}</button>
            <button className="btn" onClick={() => { setForm(null); onCancel?.(); }}>{recap ? "Not now" : "Cancel"}</button>
          </div>
        </div>
      )}

      {!recap && !only && requests.map((r) => {
        const asked = r.items.filter((i) => i.kind !== "agreed" || i.answer), answered = asked.filter((i) => i.answer).length;
        const status = r.completedAt ? `answered ${shortDate(r.completedAt)}${r.checked ? "" : ", not checked"}` : r.expired ? "withdrawn or expired" : r.openedAt ? `opened ${shortDate(r.openedAt)}, ${answered} of ${asked.length} answered` : r.emailedAt ? `emailed ${shortDate(r.emailedAt)}, not opened yet` : "not opened yet";
        return (
          <div key={r.id} className="confirm-req">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14 }}>
              <b>{r.buyerName}{r.buyerTitle ? `, ${r.buyerTitle}` : ""}</b><span className="note">{status}</span>
            </div>
            {r.email && <div className="note">{r.email}{r.passedFrom ? `, passed on by ${r.passedFrom}` : ""}</div>}
            {answered > 0 && !r.checked && <div className="note" style={{ color: "#92400e" }}>These answers didn't come from their mailbox, so they're saved &ldquo;To confirm&rdquo;.</div>}
            {asked.map((i, n) => (
              <div key={n} className="ans">
                <span className="note">{(i.questionKey ? QUESTION_LABELS[i.questionKey] ?? i.questionKey : "About the account").replace(/([^?])$/, "$1:")} </span>
                {i.answer === "confirmed" && <><span style={{ color: r.checked ? "#0f766e" : "#92400e", fontWeight: 600 }}>{r.checked ? "Confirmed" : "To confirm"}</span> &ldquo;{i.statement}&rdquo;</>}
                {i.answer === "corrected" && i.kind === "question" && <><span style={{ color: r.checked ? "#0f766e" : "#92400e", fontWeight: 600 }}>Answered</span> &ldquo;{i.correction}&rdquo;</>}
                {i.answer === "corrected" && i.kind !== "question" && <><span style={{ color: "#92400e", fontWeight: 600 }}>Corrected</span> &ldquo;{i.correction}&rdquo; <span className="note">(we had: {i.statement})</span></>}
                {!i.answer && <>{i.kind === "question" ? i.statement : <>&ldquo;{i.statement}&rdquo;</>} <span className="note">waiting</span></>}
              </div>
            ))}
            {r.note && <div className="ans">Note from {r.buyerName.split(" ")[0]}: &ldquo;{r.note}&rdquo;</div>}
            {r.link && !r.expired && !r.completedAt && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button className="btn" style={{ padding: "4px 10px", fontSize: 13 }} aria-expanded={scan === r.link} onClick={() => setScan(scan === r.link ? null : r.link)}>They're with me now</button>
                <button className="btn" style={{ padding: "4px 10px", fontSize: 13 }} onClick={() => copy(`${window.location.origin}${r.link}`)}>{copied ? "Copied" : "Copy link"}</button>
                <button className="btn" style={{ padding: "4px 10px", fontSize: 13 }} onClick={() => withdraw.mutate(r.id)}>Withdraw</button>
              </div>
            )}
            {r.link && !r.expired && !r.completedAt && scan === r.link && <InPerson link={`${window.location.origin}${r.link}`} canCheck={canCheck} />}
          </div>
        );
      })}
    </section>
  );
}
