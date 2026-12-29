import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { nextFriday, type SidesApart } from "@verity/core";
import { api, CATEGORY_LABELS, moneyK, type Category, type ConfirmedHome } from "../api";
import { Hero } from "./Hero";
import { today } from "./Promises";
import { Skeleton } from "./ui";

export type Asked = { due: string; kept: boolean; answer: string | null } | null;
export interface CallRow { id: string; name: string; amount: number; ownerId: string; owner: string; mine: boolean; call: string; truth: number; closes: string | null; /** The close date has passed. */ late: boolean; question: string; changed: boolean; who: string | null; help: string; ask: string; task: string; asked: Asked; apart: SidesApart | null }
export interface ForecastOpen {
  meId: string; scope: "mine" | "team"; lead: string | null; quota: number; won: number; call: number; backed: number; best: number; openCount: number;
  quarter: { label: string; week: number; daysLeft: number }; ourWord: CallRow[]; uncalled: CallRow[]; could: CallRow[];
}
export const first = (n: string) => n.split(" ")[0]!;
const weekday = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "long" });

export const useForecastOpen = (scope: "mine" | "team", managerId?: string) =>
  useQuery({ queryKey: ["forecast-open", scope, managerId ?? null], queryFn: () => api<ForecastOpen>(`/forecast/open?scope=${scope}${managerId ? `&managerId=${managerId}` : ""}`), refetchOnMount: "always" });

/** Asking puts one dated question on the person's own Today, and on the Monday review. */
export function useAskRep(meId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (x: { ownerId: string; dealId: string; task: string }) => api("/promises", { method: "POST", body: JSON.stringify({ ownerId: x.ownerId, dealId: x.dealId, withId: meId, text: x.task, due: nextFriday(today()) }) }),
    onSuccess: () => Promise.all(["forecast-open", "coaching-grid", "home-org", "promises"].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  });
}
/** What came of a question already asked. */
export const askedLine = (rep: string, a: NonNullable<Asked>) => a.answer ? `${first(rep)}: \u201c${a.answer}\u201d` : a.kept ? `${first(rep)} marked it done.` : a.due < today() ? `Asked. ${first(rep)}\u2019s answer is late.` : `Asked. ${first(rep)} has until ${weekday(a.due)}.`;

/** The top of the forecast and of the Monday review: what we call, and how much of it buyers back. */
export function CallTop({ scope, managerId, children }: { scope: "mine" | "team"; managerId?: string; children?: ReactNode }) {
  const q = useForecastOpen(scope, managerId);
  // One person's team, not mine: Confirmed Revenue is only worked out for the whole of what I can see.
  const conf = useQuery({ queryKey: ["confirmed-revenue", scope], queryFn: () => api<ConfirmedHome>(`/home/confirmed?scope=${scope}`), enabled: !managerId });
  if (q.isLoading) return <Skeleton height={260} />;
  if (!q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const d = q.data, backed = Math.max(0, d.backed - d.won), word = Math.max(0, d.call - Math.max(d.backed, d.won)), all = Math.max(d.quota, d.call, d.backed, 1), c = conf.data;
  const who = d.scope === "mine" ? "You\u2019re" : d.lead ? `${first(d.lead)}\u2019s team is` : "We\u2019re", w = (n: number) => `${(n / all) * 100}%`;
  return (
    <Hero label="The call" eyebrow={`${d.quarter.label}, week ${d.quarter.week}. ${d.quarter.daysLeft} day${d.quarter.daysLeft === 1 ? "" : "s"} left.${d.quota ? ` Quota ${moneyK(d.quota)}.` : ""}`}
      title={d.call || d.backed ? <>{who} calling {moneyK(d.call)}. <span className="lime">Buyers back {moneyK(d.backed)}.</span></> : "Nothing is called for this quarter yet"}>
      <div className="callbar">
        <div className="stack" aria-hidden="true">{d.won > 0 && <i style={{ width: w(d.won), background: "var(--teal)" }} />}{backed > 0 && <i style={{ width: w(backed), background: "var(--lime)" }} />}{word > 0 && <i style={{ width: w(word), background: "#f59e0b" }} />}</div>
        <div className="key">
          <span><i style={{ background: "var(--teal)" }} /><b>{moneyK(d.won)}</b> won</span>
          <span><i style={{ background: "var(--lime)" }} /><b>{moneyK(backed)}</b> buyers agreed how they&rsquo;ll sign</span>
          <span><i style={{ background: "#f59e0b" }} /><b>{moneyK(word)}</b> only our word so far</span>
        </div>
      </div>
      {c && <div className="sub">Confirmed Revenue, all open deals: <b style={{ color: "#fff" }}>{moneyK(c.confirmed)}</b>{c.change ? `, ${c.change > 0 ? "up" : "down"} ${moneyK(Math.abs(c.change))} this week` : ", no change this week"}.{c.moved.length > 0 && scope === "team" ? ` Since Monday: ${c.moved.map((m) => `${m.name} ${m.up ? "joined" : "dropped out"} (${moneyK(m.amount)})`).join(", ")}.` : ""}</div>}
      {children}
    </Hero>
  );
}

/** The deals between the call and what buyers back, each with the buyer's question and one thing to do about it. */
export function CallDeals({ scope, managerId }: { scope: "mine" | "team"; managerId?: string }) {
  const q = useForecastOpen(scope, managerId), ask = useAskRep(q.data?.meId);
  if (!q.data) return null;
  const d = q.data, list = d.ourWord.length ? d.ourWord : d.could, says = (r: CallRow) => `${r.mine ? "You call" : `${first(r.owner)} calls`} it ${CATEGORY_LABELS[r.call as Category] ?? r.call}`;
  const row = (r: CallRow, flip = false) => (
    <div key={r.id} className="callrow">
      <div className="t-num">{moneyK(r.amount)}</div>
      <div className="what"><Link to={`/deals/${r.id}`}>{r.name}</Link><span className="note">{says(r)}{r.closes ? `, ${r.late ? "was due" : "closing"} ${r.closes}` : ""}</span></div>
      <div className="asks">{flip ? <span>The buyer agreed how they&rsquo;ll sign.</span> : <><span className="note">{r.changed ? "The buyer went back to" : "The buyer may still be asking"}</span><b>{r.question}</b></>}</div>
      <div className="do">{flip ? <Link className="btn" to={`/deals/${r.id}`}>Open the deal</Link> : r.mine ? <Link className="btn primary" to={`/deals/${r.id}/call?view=before`}>Plan the talk</Link>
        : r.asked ? <span className="t-said">{askedLine(r.owner, r.asked)}</span>
        : <button className="btn primary" title={r.task} disabled={ask.isPending} onClick={() => ask.mutate({ ownerId: r.ownerId, dealId: r.id, task: r.task })}>Ask {first(r.owner)}</button>}</div>
    </div>
  );
  return (
    <>
      {ask.error && <div className="error">{(ask.error as Error).message}</div>}
      <section className="card">
        <div className="card-head"><h2 className="big2">{d.ourWord.length ? "What would close the gap" : list.length ? "What could still come in" : "Every call has the buyer behind it"}</h2>{list.length > 0 && <span className="note">{list.length} deal{list.length === 1 ? "" : "s"}, {moneyK(list.reduce((a, r) => a + r.amount, 0))}</span>}</div>
        {list.length ? list.map((r) => row(r)) : <div className="note">Nothing in Best case either. The next number to build is next quarter&rsquo;s.</div>}
      </section>
      {d.uncalled.length > 0 && <section className="card">
        <div className="card-head"><h2 className="big2">Buyers are further along than our call</h2><span className="note">{d.uncalled.length} deal{d.uncalled.length === 1 ? "" : "s"}, {moneyK(d.uncalled.reduce((a, r) => a + r.amount, 0))}</span></div>
        {d.uncalled.map((r) => row(r, true))}
      </section>}
    </>
  );
}
