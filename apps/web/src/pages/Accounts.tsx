import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, moneyK, type AccountsToday } from "../api";
import { NewAccountForm } from "../components/PlanBuilder";
import { Skeleton } from "../components/ui";

type Row = AccountsToday["accounts"][number];
const NUMBER = ["No", "One", "Two", "Three"];
const stageText = (a: Row) => a.parked ? "Parked" : a.stage === "confirmed" ? "Confirmed: they agree it's a problem" : a.stage === "heard" ? "Heard: a buyer has talked" : a.stage === "hunch" ? "Hunch: no reply yet" : a.client ? "Client: next team not chosen" : "Cold: no contact yet";

function Move({ a, showOwner }: { a: Row; showOwner: boolean }) {
  return (
    <li className="g-move">
      <div><Link to={`/accounts/${a.id}`} className="g-name">{a.name}</Link><span className="g-small">{stageText(a)}</span>{showOwner && a.owner && <span className="g-small">{a.owner}</span>}</div>
      <div><Link to={`/accounts/${a.id}`} className="g-do">{a.move}</Link><span className="g-why">{a.why}</span></div>
    </li>
  );
}

/** One move for each account that needs the rep today, and why. Everything else is one click away. */
export function Accounts() {
  const nav = useNavigate(), qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const [find, setFind] = useState("");
  const [scope, setScope] = useState<"mine" | "all" | null>(null);
  const q = useQuery({ queryKey: ["accounts-today", scope], queryFn: () => api<AccountsToday>(`/accounts/today${scope ? `?scope=${scope}` : ""}`) });
  const park = useMutation({ mutationFn: (id: string) => api(`/accounts/${id}/guide`, { method: "PATCH", body: JSON.stringify({ parked: true }) }), onSuccess: () => qc.invalidateQueries({ queryKey: ["accounts-today"] }) });
  if (q.isLoading) return <><Skeleton height={120} /><Skeleton height={360} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const h = q.data, total = h.accounts.length;
  const today = h.today.map((id) => h.accounts.find((a) => a.id === id)!);
  const rest = total - today.length;
  const let1 = h.accounts.find((a) => a.id === h.letGo);
  const team = h.isLead && h.scope === "all";
  // The list leaves out what's already above, but a search looks everywhere.
  const word = find.trim().toLowerCase();
  const shown = h.accounts.filter((a) => (word ? a.name.toLowerCase().includes(word) : !h.today.includes(a.id)));
  return (
    <div className="guide">
      <header className="g-head">
        <h1>{!total ? "Let's start your first account" : today.length ? `${NUMBER[today.length]} account${today.length === 1 ? " needs" : "s need"} ${team ? "your team" : "you"} today` : "Nothing needs you today"}</h1>
        <p>{!total ? "Give me a company's website. I'll read up on them and suggest where to start." : today.length ? `One move for each, and the reason for it.${rest ? ` The other ${rest} can wait.` : ""}` : "Every account is waiting on someone else, or resting. It's a good day to start a new one."}</p>
      </header>
      {h.isLead && <div className="seg" role="group" aria-label="Whose accounts" style={{ alignSelf: "flex-start" }}>{([["all", "My team"], ["mine", "Mine"]] as const).map(([k, l]) => <button key={k} aria-pressed={h.scope === k} aria-selected={h.scope === k} onClick={() => setScope(k)}>{l}</button>)}</div>}
      {today.length > 0 && <ul className="g-moves">{today.map((a) => <Move key={a.id} a={a} showOwner={team} />)}</ul>}
      {adding ? <NewAccountForm onCancel={() => setAdding(false)} onCreated={(id, existing) => nav(`/accounts/${id}${existing ? "" : "?start=1"}`)} /> : (
        <div className="g-btns">
          <button className="btn primary" onClick={() => setAdding(true)}>Start a new account</button>
          {rest > 0 && <button className="btn" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Hide the others" : today.length ? `See the other ${rest}` : `See all ${total} accounts`}</button>}
        </div>
      )}
      {let1 && (
        <section className="g-card">
          <div><h2>Consider letting one go</h2>
            <p>{let1.name}. {let1.letGo!.tries} tries, {let1.letGo!.people} people, no reply. I can park it and bring it back if something changes there.</p></div>
          <div className="g-btns"><button className="btn" disabled={park.isPending} onClick={() => park.mutate(let1.id)}>Park it</button><Link className="btn" to={`/accounts/${let1.id}`}>Try something else first</Link></div>
          {park.error && <div className="error">{(park.error as Error).message}</div>}
        </section>
      )}
      {all && (
        <section aria-label="Other accounts">
          {total > 8 && <input aria-label="Find an account" placeholder="Find an account" value={find} onChange={(e) => setFind(e.target.value)} style={{ width: "100%", marginBottom: 12 }} />}
          <ul className="g-moves">{shown.map((a) => <Move key={a.id} a={a} showOwner={team} />)}</ul>
          {!shown.length && <p className="g-small">No account matches that.</p>}
          {h.isLead && <p className="g-small">{moneyK(h.accounts.reduce((s, a) => s + a.openAmount, 0))} in open deals across all of them.</p>}
        </section>
      )}
    </div>
  );
}
