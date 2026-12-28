import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { nextFriday, PROMISE_LABELS, promiseState } from "@verity/core";
import { api } from "../api";
import { Pill } from "./ui";

export interface Promised {
  id: string; dealId: string | null; deal: string | null; ownerId: string | null; who: string; buyer: boolean; withId: string | null; text: string;
  due: string; firstDue: string; keptOn: string | null; keptBy: "us" | "buyer" | null; onPage: boolean; canChange: boolean; createdAt: string;
}
/** Today where the person is, as YYYY-MM-DD. */
export const today = () => new Date().toLocaleDateString("en-CA");
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const KIND = { open: "commit", due: "claimed", late: "at_risk", kept: "verified", kept_late: "claimed" } as const;

export function usePromiseChange() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...x }: { id: string; kept?: boolean; due?: string; onPage?: boolean; dropped?: true }) => api(`/promises/${id}`, { method: "POST", body: JSON.stringify(x) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["promises"] }); },
  });
}

/** One promise: who, what, by when, and whether it was kept. */
export function PromiseRow({ p, showDeal }: { p: Promised; showDeal?: boolean }) {
  const change = usePromiseChange();
  const [moving, setMoving] = useState(false);
  const state = promiseState(p, today());
  const small = { padding: "4px 10px", fontSize: 13 };
  return (
    <div className="paper">
      <div style={{ flex: "1 1 240px", minWidth: 0 }}>
        <div style={{ fontSize: 14, lineHeight: 1.45 }}><b>{p.who}</b>: {p.text}</div>
        <div className="note">{p.keptOn ? `Done ${day(p.keptOn)}` : `By ${day(p.due)}`}{p.due !== p.firstDue ? `, first promised for ${day(p.firstDue)}` : ""}{showDeal && p.deal && <> · <Link to={`/deals/${p.dealId}`}>{p.deal}</Link></>}{p.onPage ? " · on the buyer's page" : ""}</div>
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <Pill kind={KIND[state]}>{PROMISE_LABELS[state]}</Pill>
        {p.canChange && !p.keptOn && (moving
          ? <input type="date" autoFocus aria-label="New date" min={today()} defaultValue={p.due} onBlur={() => setMoving(false)} onChange={(e) => { if (e.target.value > today() || e.target.value === today()) { change.mutate({ id: p.id, due: e.target.value }); setMoving(false); } }} />
          : <><button className="btn" style={small} disabled={change.isPending} onClick={() => change.mutate({ id: p.id, kept: true })}>Done</button>
              <button className="btn" style={small} disabled={change.isPending} onClick={() => setMoving(true)}>Move</button></>)}
      </div>
      {change.error && <div className="error">{(change.error as Error).message}</div>}
    </div>
  );
}

/** What one person will do, by when. */
export function PromiseForm({ fixed, suggest = "", label, placeholder, onAdded }: { /** Who it's from and what it's about. */ fixed: { dealId?: string | null; ownerId?: string; buyerName?: string; withId?: string; onPage?: boolean }; suggest?: string; label: string; placeholder?: string; onAdded?: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState(suggest);
  const [due, setDue] = useState(nextFriday(today()));
  const add = useMutation({ mutationFn: () => api("/promises", { method: "POST", body: JSON.stringify({ ...fixed, text: text.trim(), due }) }), onSuccess: () => { setText(""); void qc.invalidateQueries({ queryKey: ["promises"] }); onAdded?.(); } });
  return (
    <form style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }} onSubmit={(e) => { e.preventDefault(); if (text.trim().length >= 3) add.mutate(); }}>
      <label className="field" style={{ flex: "3 1 220px", minWidth: 0 }}>{label}<input value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder={placeholder} /></label>
      <label className="field" style={{ flex: "0 1 150px" }}>By<input type="date" required min={today()} value={due} onChange={(e) => setDue(e.target.value)} /></label>
      <button className="btn primary" disabled={add.isPending || text.trim().length < 3}>Promise</button>
      {add.error && <div className="error">{(add.error as Error).message}</div>}
    </form>
  );
}

/** On the deal: who said they'd do what, on both sides. */
export function DealPromises({ dealId, people, isOwner }: { dealId: string; people: string[]; isOwner: boolean }) {
  const q = useQuery({ queryKey: ["promises", "deal", dealId], queryFn: () => api<Promised[]>(`/deals/${dealId}/promises`) });
  const [who, setWho] = useState("");
  const [other, setOther] = useState("");
  const [show, setShow] = useState(false);
  const name = who === "?" ? other.trim() : who;
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }} aria-label="Promises">
      <h2>Who&rsquo;s doing what</h2>
      <div className="note">One sentence, one person, one date. The buyer sees the ones on their page and can mark their own done.</div>
      {q.data?.length === 0 && <div className="note">No promises yet.</div>}
      {q.data?.map((p) => <PromiseRow key={p.id} p={p} />)}
      {isOwner && <div style={{ borderTop: "1px solid var(--line)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select aria-label="Who promised" value={who} onChange={(e) => { setWho(e.target.value); setShow(e.target.value !== ""); }} style={{ flex: "1 1 140px", minWidth: 0 }}><option value="">I will</option>{people.map((x) => <option key={x} value={x}>{x} will</option>)}<option value="?">Someone else on their side</option></select>
          {who === "?" && <input aria-label="Buyer's name" placeholder="Their name" value={other} onChange={(e) => setOther(e.target.value)} maxLength={120} style={{ flex: "1 1 140px", minWidth: 0 }} />}
        </div>
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show it on the buyer&rsquo;s page</label>
        {(who !== "?" || name) && <PromiseForm fixed={{ dealId, onPage: show, ...(name ? { buyerName: name } : {}) }} label="What" placeholder="e.g. Send the security form" />}
      </div>}
    </section>
  );
}

/** On Today: what this person owes, and what they're owed. */
export function MyPromises({ meId }: { meId: string }) {
  const q = useQuery({ queryKey: ["promises", "mine"], queryFn: () => api<Promised[]>("/promises/mine") });
  if (!q.data?.length) return null;
  const mine = q.data.filter((p) => p.ownerId === meId), theirs = q.data.filter((p) => p.ownerId !== meId);
  return (
    <section className="card">
      <div className="card-head"><h2>Promises</h2><span className="note">What you said you&rsquo;d do, and what others said they&rsquo;d do for you</span></div>
      {[...mine, ...theirs].map((p) => <PromiseRow key={p.id} p={p} showDeal />)}
    </section>
  );
}
