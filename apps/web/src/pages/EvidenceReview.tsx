import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, CATEGORY_LABELS, moneyK } from "../api";
import { Pill, Skeleton } from "../components/ui";

type Reason = { kind: string; text: string; ask: string };
type Review = { outcome: Outcome; note: string | null; reviewer: string; mine: boolean };
type Outcome = "holds" | "coach" | "move_call";
type Item = { dealId: string; name: string; rep: string; amount: number; call: string; evidence: string; truth: number; gate: string | null; reasons: Reason[]; reviews: Review[] };
type Quote = { dealId: string; deal: string; rep: string; question: string; speaker: string | null; quote: string; at: string };
type Week = {
  week: { start: string; label: string; which: "this" | "last" };
  totals: { confirmed: number; contradicted: number; claims: number; moved: number; toReview: number; reviewed: number };
  proof: Quote[]; contradictions: Quote[];
  reps: { id: string; name: string; confirmed: number; claims: number; contradicted: number; moved: number; toReview: number }[];
  list: Item[];
};

const OUTCOMES: [Outcome, string][] = [["holds", "Evidence holds"], ["coach", "Coach the rep"], ["move_call", "Call should move"]];
const outcomeLabel = (o: Outcome) => OUTCOMES.find((x) => x[0] === o)![1];
const first = (n: string) => n.split(" ")[0];

/** Manager Hub v1: the weekly evidence review. */
export function EvidenceReview() {
  const [which, setWhich] = useState<"this" | "last">("this");
  const q = useQuery({ queryKey: ["review", which], queryFn: () => api<Week>(`/review/week?week=${which}`) });
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  if (!q.data) return <><Skeleton height={80} /><Skeleton height={300} /></>;
  const d = q.data;
  const t = d.totals;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">Manager Hub · week of {new Date(`${d.week.start}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</div>
          <h1>Weekly evidence review</h1>
          <div className="note" style={{ maxWidth: 640 }}>What buyers confirmed and contradicted, and the deals where the evidence and the call don&rsquo;t match yet. Twenty minutes, once a week.</div>
        </div>
        <div className="seg" role="tablist" aria-label="Week">
          <button role="tab" aria-selected={which === "this"} onClick={() => setWhich("this")}>This week</button>
          <button role="tab" aria-selected={which === "last"} onClick={() => setWhich("last")}>Last week</button>
        </div>
      </div>

      <div className="grid4 review-tiles">
        <div className="card"><div className="lbl">Buyer confirmations</div><div className="big" style={{ color: "#0f766e" }}>{t.confirmed}</div></div>
        <div className="card"><div className="lbl">Contradictions</div><div className="big" style={{ color: t.contradicted ? "var(--red)" : undefined }}>{t.contradicted}</div></div>
        <div className="card"><div className="lbl">Rep claims added</div><div className="big">{t.claims}</div><div className="note">Count at a quarter until a buyer confirms</div></div>
        <div className="card"><div className="lbl">Reviewed</div><div className="big">{t.reviewed} <span className="note" style={{ fontSize: 16 }}>of {t.toReview}</span></div></div>
      </div>

      <div className="row">
        <div className="col" style={{ flex: "2 1 560px", minWidth: 0 }}>
          <section className="card">
            <div className="card-head"><h2>Deals to review</h2><span className="note">Ordered by what changed and what&rsquo;s at stake</span></div>
            {d.list.length === 0 && <div className="empty">Nothing to review. Every forecast deal has recent buyer proof.</div>}
            {d.list.map((i) => <ReviewRow key={i.dealId} item={i} week={d.week.start} />)}
          </section>
        </div>
        <aside className="col" style={{ flex: "1 1 320px", minWidth: 0 }}>
          <section className="card">
            <h2 style={{ marginBottom: 8 }}>The team&rsquo;s week</h2>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
              <thead><tr style={{ textAlign: "left" }}><th>Rep</th><th title="Buyer confirmations">Proof</th><th title="Rep claims added">Claims</th><th title="Contradictions">Contra</th><th title="Evidence-backed dollars added by Today moves">Moved</th></tr></thead>
              <tbody>
                {d.reps.map((r) => (
                  <tr key={r.id} style={{ borderTop: "1px solid var(--line)" }}>
                    <td style={{ padding: "8px 0" }}><b>{r.name}</b>{r.toReview > 0 && <div className="note">{r.toReview} to review</div>}</td>
                    <td style={{ color: "#0f766e", fontWeight: 600 }}>{r.confirmed}</td>
                    <td>{r.claims}</td>
                    <td style={{ color: r.contradicted ? "var(--red)" : undefined }}>{r.contradicted}</td>
                    <td>{r.moved ? moneyK(r.moved) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="note" style={{ marginTop: 8 }}>A rep with claims and no proof is the coaching conversation. Logging activity doesn&rsquo;t count here.</div>
          </section>
          {d.contradictions.length > 0 && <Quotes title="Buyers said otherwise" items={d.contradictions} bad />}
          <Quotes title="Proof that landed" items={d.proof} empty="No buyer confirmations yet this week." />
        </aside>
      </div>
    </>
  );
}

function Quotes({ title, items, bad, empty }: { title: string; items: Quote[]; bad?: boolean; empty?: string }) {
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <h2>{title}</h2>
      {items.length === 0 && <div className="note">{empty}</div>}
      {items.map((x, i) => (
        <Link key={i} to={`/deals/${x.dealId}`} className={`quote${bad ? " bad" : ""}`} style={{ color: "inherit", display: "block" }}>
          <div>&ldquo;{x.quote}&rdquo;</div>
          <div className="note">{x.speaker ? `${x.speaker} · ` : ""}{x.deal} · {first(x.rep)} · {x.question}</div>
        </Link>
      ))}
    </section>
  );
}

function ReviewRow({ item: i, week }: { item: Item; week: string }) {
  const qc = useQueryClient();
  const mine = i.reviews.find((r) => r.mine);
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(mine?.outcome ?? "holds");
  const [note, setNote] = useState(mine?.note ?? "");
  const save = useMutation({
    mutationFn: () => api(`/review/deals/${i.dealId}`, { method: "POST", body: JSON.stringify({ week, outcome, note: note.trim() || null }) }),
    onSuccess: () => { setOpen(false); qc.invalidateQueries({ queryKey: ["review"] }); },
  });
  return (
    <div className={`review-row${mine ? " done" : ""}`}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
        <div><Link to={`/deals/${i.dealId}`} style={{ fontWeight: 600, fontSize: 15 }}>{i.name}</Link> <span className="note">· {i.rep} · {moneyK(i.amount)}{i.gate ? ` · at ${i.gate}` : ""}</span></div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
          <span className="note">Rep</span><Pill kind={i.call}>{CATEGORY_LABELS[i.call as keyof typeof CATEGORY_LABELS] ?? i.call}</Pill>
          <span className="note">Evidence</span><Pill kind={i.evidence === "commit" ? "commit-ev" : i.evidence}>{CATEGORY_LABELS[i.evidence as keyof typeof CATEGORY_LABELS] ?? i.evidence}</Pill>
          <span className="note">Truth {i.truth}%</span>
        </div>
      </div>
      <ul className="review-reasons">
        {i.reasons.map((r) => <li key={r.kind} className={r.kind}>{r.text}</li>)}
      </ul>
      <div className="quote" style={{ fontSize: 14 }}>Ask {first(i.rep)}: {i.reasons[0]!.ask}</div>
      {i.reviews.filter((r) => !r.mine).map((r, n) => <div key={n} className="note">{r.reviewer}: {outcomeLabel(r.outcome)}{r.note ? `, \u201c${r.note}\u201d` : ""}</div>)}
      {mine && !open ? (
        <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 14 }}>
          <span style={{ color: "#0f766e", fontWeight: 600 }}>✓ {outcomeLabel(mine.outcome)}</span>{mine.note && <span className="note">&ldquo;{mine.note}&rdquo;</span>}
          <button className="btn" style={{ padding: "3px 10px", fontSize: 13 }} onClick={() => setOpen(true)}>Change</button>
        </div>
      ) : open ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div className="seg" role="radiogroup" aria-label="Decision">
            {OUTCOMES.map(([k, l]) => <button key={k} role="radio" aria-checked={outcome === k} aria-selected={outcome === k} onClick={() => setOutcome(k)}>{l}</button>)}
          </div>
          <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} aria-label="Note for the rep" placeholder={`Note for ${first(i.rep)} (shows on the deal)`} />
          {save.error && <div className="error">{(save.error as Error).message}</div>}
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn primary" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save review"}</button>
            <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div><button className="btn" onClick={() => setOpen(true)}>Review</button></div>
      )}
    </div>
  );
}
