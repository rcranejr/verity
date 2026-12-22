import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QUESTIONS } from "@verity/core";
import { api, QUESTION_LABELS } from "../api";
import { useTyped } from "./AskForms";
import { shortDate } from "./ui";

type Req = {
  id: string; buyerName: string; buyerTitle: string | null; createdAt: string; openedAt: string | null; completedAt: string | null;
  expired: boolean; note: string | null; link: string | null;
  items: { questionKey: string; statement: string; answer: "confirmed" | "corrected" | null; correction: string | null }[];
};
type Data = { canSend: boolean; draft: { questionKey: string; statement: string }[]; requests: Req[] };
type Line = { questionKey: string; statement: string; on: boolean };

/**
 * Buyer Confirm on the Deal Room: send the buyer "here's what we heard", see what they confirmed or corrected.
 * Each answer lands as buyer evidence, so a claim turns verified in the buyer's own words.
 */
export function BuyerConfirmCard({ dealId, onAnswered, startWith, onSent }: { dealId: string; onAnswered: () => void; startWith?: { name: string }; onSent?: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["confirm", dealId], queryFn: () => api<Data>(`/deals/${dealId}/confirm`) });
  const [form, setForm] = useState<{ name: string; title: string; email: string; lines: Line[] } | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["confirm", dealId] }); onAnswered(); };
  const send = useMutation({
    mutationFn: () => api<{ link: string }>(`/deals/${dealId}/confirm`, { method: "POST", body: JSON.stringify({
      buyerName: form!.name, buyerTitle: form!.title || null, buyerEmail: form!.email || null,
      items: form!.lines.filter((l) => l.on && l.statement.trim().length >= 3).map(({ questionKey, statement }) => ({ questionKey, statement: statement.trim() })),
    }) }),
    onSuccess: (r) => { setSent(`${window.location.origin}${r.link}`); setForm(null); refresh(); onSent?.(); },
  });
  const withdraw = useMutation({ mutationFn: (id: string) => api(`/confirm/${id}/withdraw`, { method: "POST", body: "{}" }), onSuccess: refresh });
  const start = (name = "") => {
    const draft = q.data?.draft ?? [];
    setSent(null);
    setForm({ name, title: "", email: "", lines: (draft.length ? draft : [{ questionKey: "why_change", statement: "" }]).map((d) => ({ ...d, on: true })) });
  };
  // Opened from Ask: the form is open from the start, once.
  const started = useRef(false);
  useEffect(() => { if (startWith && q.data?.canSend && !started.current) { started.current = true; start(startWith.name); } });
  const ready = form?.lines.filter((l) => l.on && l.statement.trim().length >= 3).length ?? 0;
  useTyped(form ? { button: "Create link", missing: !form.name.trim() ? "Add the buyer's name first" : !ready ? "Keep at least one thing to confirm" : null, busy: send.isPending, submit: () => send.mutate() } : null);
  if (!q.data) return null;
  const { canSend, draft, requests } = q.data;
  if (!canSend && !requests.length) return null;
  const setLine = (i: number, l: Partial<Line>) => setForm((f) => f && { ...f, lines: f.lines.map((x, j) => (j === i ? { ...x, ...l } : x)) });
  const copy = (text: string) => { void navigator.clipboard?.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); };

  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }} aria-label="Buyer Confirm">
      <h2>Buyer Confirm</h2>
      <div className="note">Send the buyer what you heard. Each line they confirm, or correct in their own words, becomes buyer-confirmed evidence.</div>

      {canSend && !form && (
        <button className="btn primary" onClick={() => start()}>
          {draft.length ? `Ask the buyer to confirm ${draft.length} thing${draft.length === 1 ? "" : "s"}` : "Ask the buyer to confirm"}
        </button>
      )}

      {sent && (
        <div className="tile" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>Link ready. Send it from your own email.</div>
          <input readOnly value={sent} aria-label="Buyer Confirm link" onFocus={(e) => e.target.select()} />
          <button className="btn" onClick={() => copy(sent)}>{copied ? "Copied" : "Copy link"}</button>
        </div>
      )}

      {form && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <input placeholder="Buyer's name" aria-label="Buyer's name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <div style={{ display: "flex", gap: 8 }}>
            <input placeholder="Title (optional)" aria-label="Buyer's title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} style={{ flex: 1, minWidth: 0 }} />
            <input placeholder="Email (optional)" aria-label="Buyer's email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} style={{ flex: 1, minWidth: 0 }} />
          </div>
          <div className="lbl" style={{ marginTop: 4 }}>What we heard</div>
          {form.lines.map((l, i) => (
            <div key={i} className="tile" style={{ display: "flex", flexDirection: "column", gap: 6, opacity: l.on ? 1 : 0.55 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="checkbox" checked={l.on} onChange={(e) => setLine(i, { on: e.target.checked })} aria-label="Include" />
                <select value={l.questionKey} onChange={(e) => setLine(i, { questionKey: e.target.value })} aria-label="Question" style={{ flex: 1, minWidth: 0 }}>
                  {QUESTIONS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                </select>
              </div>
              <textarea rows={2} value={l.statement} maxLength={500} onChange={(e) => setLine(i, { statement: e.target.value })} aria-label="Statement"
                placeholder="Write it the way the buyer would say it" />
            </div>
          ))}
          {form.lines.length < 10 && <button className="btn" onClick={() => setForm({ ...form, lines: [...form.lines, { questionKey: "why_now", statement: "", on: true }] })}>Add a line</button>}
          {send.error && <div className="error">{(send.error as Error).message}</div>}
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn primary" disabled={!form.name.trim() || !ready || send.isPending} onClick={() => send.mutate()}>{send.isPending ? "Creating…" : `Create link (${ready})`}</button>
            <button className="btn" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}

      {requests.map((r) => {
        const answered = r.items.filter((i) => i.answer).length;
        const status = r.completedAt ? `answered ${shortDate(r.completedAt)}` : r.expired ? "withdrawn or expired" : r.openedAt ? `opened ${shortDate(r.openedAt)}, ${answered} of ${r.items.length} answered` : "not opened yet";
        return (
          <div key={r.id} className="confirm-req">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14 }}>
              <b>{r.buyerName}{r.buyerTitle ? `, ${r.buyerTitle}` : ""}</b><span className="note">{status}</span>
            </div>
            {r.items.map((i, n) => (
              <div key={n} className="ans">
                <span className="note">{(QUESTION_LABELS[i.questionKey] ?? i.questionKey).replace(/([^?])$/, "$1:")} </span>
                {i.answer === "confirmed" && <><span style={{ color: "#0f766e", fontWeight: 600 }}>Confirmed</span> &ldquo;{i.statement}&rdquo;</>}
                {i.answer === "corrected" && <><span style={{ color: "#92400e", fontWeight: 600 }}>Corrected</span> &ldquo;{i.correction}&rdquo; <span className="note">(we had: {i.statement})</span></>}
                {!i.answer && <>&ldquo;{i.statement}&rdquo; <span className="note">waiting</span></>}
              </div>
            ))}
            {r.note && <div className="ans">Note from {r.buyerName.split(" ")[0]}: &ldquo;{r.note}&rdquo;</div>}
            {r.link && !r.expired && !r.completedAt && (
              <div style={{ display: "flex", gap: 8 }}>
                <button className="btn" style={{ padding: "4px 10px", fontSize: 13 }} onClick={() => copy(`${window.location.origin}${r.link}`)}>{copied ? "Copied" : "Copy link"}</button>
                <button className="btn" style={{ padding: "4px 10px", fontSize: 13 }} onClick={() => withdraw.mutate(r.id)}>Withdraw</button>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
