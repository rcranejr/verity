import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, moneyK, type CompanyHome } from "../api";

/** A deal or customer changes nearly every number in the app. */
const useRefresh = () => { const qc = useQueryClient(); return () => void qc.invalidateQueries(); };
const inDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const number = (s: string) => { const m = /^\$?\s*([\d,]*\.?\d+)\s*([km])?$/i.exec(s.trim()); return m ? Math.round(Number(m[1]!.replace(/,/g, "")) * ({ k: 1e3, m: 1e6 }[m[2]?.toLowerCase() ?? ""] ?? 1)) : null; };

/** Three fields and the deal exists, here and in the CRM. */
export function StartDeal({ h, close, from }: { h: CompanyHome; close: () => void; /** The play it grows from. */ from?: { title: string; amount: number | null; date: string; betId: string | null; square: { unit: string; productId: string | null; product: string } | null } }) {
  const nav = useNavigate(), refresh = useRefresh();
  const [name, setName] = useState(from ? from.title : h.deals.length ? "" : h.name), [amount, setAmount] = useState(from?.amount ? `$${from.amount.toLocaleString("en-US")}` : ""), [date, setDate] = useState(from && from.date > inDays(0) ? from.date : inDays(75));
  const value = number(amount);
  const m = useMutation({ mutationFn: () => api<{ id: string }>(`/accounts/${h.account!.id}/deals`, { method: "POST", body: JSON.stringify({ name: name.trim(), amount: value, closeDate: date, ...(from ? { betId: from.betId, square: from.square } : {}) }) }),
    onSuccess: (r) => { refresh(); close(); nav(`/deals/${r.id}`); } });
  return (
    <form className="card startdeal" onSubmit={(e: FormEvent) => { e.preventDefault(); m.mutate(); }} aria-label="Start a deal">
      <h2>{from ? "Start a deal from this play" : `Start a deal with ${h.name}`}</h2>
      <label>What is it for?<input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder={`${h.name}, second site`} /></label>
      <label>How much?<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="text" placeholder="$120K" /></label>
      <label>When could they sign?<input type="date" value={date} min={inDays(0)} onChange={(e) => setDate(e.target.value)} /></label>
      <div className="g-btns"><button className="btn primary" disabled={name.trim().length < 2 || value === null || !date || m.isPending}>{m.isPending ? "Starting\u2026" : "Start the deal"}</button><button type="button" className="btn" onClick={close}>Cancel</button></div>
      <p className="note">{h.crm ? `It\u2019s created in ${h.crm} too.` : "No CRM is connected, so it stays in Selverity for now."}</p>
      {m.error && <div className="error" role="alert">{(m.error as Error).message}</div>}
    </form>
  );
}

/** Won or lost, for a deal no CRM keeps. It asks once, because a won deal also makes the customer. */
export function CloseDeal({ id, crm }: { id: string; crm: string | null }) {
  const nav = useNavigate(), refresh = useRefresh(), [pick, setPick] = useState<"won" | "lost" | null>(null);
  const m = useMutation({ mutationFn: () => api<{ accountId: string | null }>(`/deals/${id}/close`, { method: "POST", body: JSON.stringify({ won: pick === "won" }) }),
    onSuccess: (r) => { refresh(); setPick(null); if (r.accountId) nav(`/accounts/${r.accountId}?view=customer`); } });
  return (
    <div className="closedeal">
      <div className="lbl">How did it end?</div>
      {!pick ? <div className="g-btns"><button className="btn" onClick={() => setPick("won")}>We won it</button><button className="btn" onClick={() => setPick("lost")}>We lost it</button></div> : <>
        <div>{pick === "won" ? `They become a customer today, and what you promised carries over.${crm ? ` ${crm} gets it too.` : ""}` : "It leaves your forecast. Everything you learned stays."}</div>
        <div className="g-btns"><button className="btn primary" disabled={m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving\u2026" : pick === "won" ? "Yes, we won it" : "Yes, we lost it"}</button><button className="btn" onClick={() => setPick(null)}>Not yet</button></div></>}
      {m.error && <div className="error" role="alert">{(m.error as Error).message}</div>}
    </div>
  );
}

/** A won deal fills these in by itself. This is where a person corrects them. */
export function EditCustomer({ h, close }: { h: CompanyHome; close: () => void }) {
  const c = h.customer!, refresh = useRefresh();
  const [amount, setAmount] = useState(String(Math.round(c.arr))), [renews, setRenews] = useState(c.renewalDate ?? ""), [csm, setCsm] = useState(c.csmId ?? "");
  const value = number(amount);
  const m = useMutation({ mutationFn: () => api(`/customers/${h.account!.id}`, { method: "PUT", body: JSON.stringify({ arr: value, renewalDate: renews || null, ...(c.csms.length ? { csmId: csm || null } : {}) }) }), onSuccess: () => { refresh(); close(); } });
  return (
    <form className="card startdeal" onSubmit={(e: FormEvent) => { e.preventDefault(); m.mutate(); }} aria-label="Change the details">
      <h2>{h.name}, {moneyK(c.arr)} a year</h2>
      <label>What they pay a year<input value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
      <label>Renews on<input type="date" value={renews} onChange={(e) => setRenews(e.target.value)} /></label>
      {c.csms.length > 0 && <label>Who looks after them<select value={csm} onChange={(e) => setCsm(e.target.value)}><option value="">Nobody yet</option>{c.csms.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>}
      <div className="g-btns"><button className="btn primary" disabled={value === null || m.isPending}>Save</button><button type="button" className="btn" onClick={close}>Cancel</button></div>
      {m.error && <div className="error" role="alert">{(m.error as Error).message}</div>}
    </form>
  );
}
