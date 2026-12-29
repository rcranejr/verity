import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BUYER_PATH } from "@verity/core";
import { api, dateLabel, moneyK, type CompanyHome, type Me } from "../api";
import { CompanyBar } from "../components/CompanyBar";
import { EditCustomer } from "../components/DealStart";
import { Hero, type HeroStep } from "../components/Hero";
import { useSide } from "../components/Side";
import { Pill, Skeleton } from "../components/ui";
import { AccountMap } from "./AccountMap";
import { DealView } from "./DealRoom";

const LIFE = ["Research", "In a deal", "Customer", "Renewal"];
const line = (names: { key: string; label: string }[], at: number): HeroStep[] => names.map((n, i) => ({ ...n, state: i < at ? "past" : i === at ? "now" : "next" }));
const life = (at: number) => line(LIFE.map((l) => ({ key: l, label: l })), at);
const questions = (at: number) => line(BUYER_PATH.map((s) => ({ key: s.key, label: s.question })), at);

/**
 * One company. The account shows where the money is, the plan how to grow it, and each deal whether it closes.
 * They share one row at the top, so moving between them never loses the company.
 */
export function Company({ me, by }: { me: Me; by: "account" | "deal" }) {
  const { id = "" } = useParams(), [params] = useSearchParams();
  const q = useQuery({ queryKey: ["company", by, id], queryFn: () => api<CompanyHome>(`/${by === "deal" ? "deals" : "accounts"}/${id}/company`) });
  // Older links to the account plan carried its step here.
  if (by === "account" && (params.get("step") || params.get("start") || params.get("move"))) return <Navigate to={`/accounts/${id}/plan?${params}`} replace />;
  if (q.isLoading) return <><Skeleton height={60} /><Skeleton height={220} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Company not found"}</div>;
  const h = q.data, customer = by === "account" && params.get("view") === "customer" && !!h.customer;
  const past = h.deals.filter((d) => d.isClosed && !(by === "deal" && d.id === id));
  return (
    <>
      <CompanyBar h={h} on={by === "deal" ? { deal: id } : customer ? "customer" : "account"} />
      {h.canLink && <SetUp dealId={h.deals[0]!.id} />}
      {by === "deal" ? <DealView key={id} id={id} me={me} home={h} /> : customer ? <CustomerView h={h} /> : <AccountMap key={id} h={h} />}
      {past.length > 0 && <div className="note">Past deals: {past.map((d, i) => <span key={d.id}>{i > 0 && ", "}<Link to={`/deals/${d.id}`}>{d.name}</Link> ({d.isWon ? "won" : "lost"}, {moneyK(d.amount)})</span>)}</div>}
    </>
  );
}

/** A deal that isn't on a company yet can't have research, people or a plan. One field fixes that. */
function SetUp({ dealId }: { dealId: string }) {
  const qc = useQueryClient(), [website, setWebsite] = useState("");
  const m = useMutation({ mutationFn: () => api(`/deals/${dealId}/account`, { method: "POST", body: JSON.stringify({ website }) }),
    onSuccess: () => { for (const k of ["company", "deal", "accounts-home", "deals-home"]) void qc.invalidateQueries({ queryKey: [k] }); } });
  return (
    <form className="card setup" onSubmit={(e: FormEvent) => { e.preventDefault(); m.mutate(); }}>
      <div><b>This deal isn&rsquo;t on a company yet.</b><div className="note">Add their website to get research, people and a plan here.</div></div>
      <input value={website} onChange={(e) => setWebsite(e.target.value)} maxLength={300} aria-label="Their website" placeholder="company.com" />
      <button className="btn primary" disabled={!website.trim() || m.isPending}>{m.isPending ? "Saving…" : "Set up this company"}</button>
      {m.error && <div className="error" role="alert">{(m.error as Error).message}</div>}
    </form>
  );
}

const PROMISE: Record<string, [string, string]> = { proven: ["verified", "It paid off"], delivered: ["verified", "Delivered"], at_risk: ["at_risk", "At risk"], open: ["missing", "Not yet"] };

const WHY: Record<string, string> = { why_change: "Why change", criteria: "What mattered most", worth: "What it\u2019s worth" };

/** After they buy: did it pay off, and what we promised. */
function CustomerView({ h }: { h: CompanyHome }) {
  const c = h.customer!, id = h.account!.id, theirs = useSide() === "buyer", soon = c.daysToRenewal !== null && c.daysToRenewal <= 90;
  const [editing, setEditing] = useState(false);
  const when = c.daysToRenewal === null ? "Customer" : c.daysToRenewal < 0 ? "Renewal is overdue" : c.daysToRenewal < 60 ? `Customer, renews in ${c.daysToRenewal} days` : `Customer, renews in ${Math.round(c.daysToRenewal / 30)} months`;
  return (
    <>
      <Hero label="Where this customer is" eyebrow="Everything they bought" title={theirs ? `“${BUYER_PATH[6]!.question}”` : when} amount={`${moneyK(c.arr)} a year`} amountNote={c.renewalDate ? `Renews ${dateLabel(c.renewalDate, { month: "short", day: "numeric", year: "numeric" })}` : null}
        steps={theirs ? questions(6) : life(soon ? 3 : 2)} />
      {editing && <EditCustomer h={h} close={() => setEditing(false)} />}
      <div className="cotwo">
        <section className="card conext">
          <div className="note">Do this next{c.next ? `: ${c.next.title}` : ""}</div>
          <h2>{c.next ? <>Ask: &ldquo;{c.next.ask}&rdquo;</> : "Ask if it paid off."}</h2>{c.next && <p>{c.next.why}</p>}
          <div className="g-btns"><Link className="btn light" to={`/customers/${id}`}>Open the customer record</Link><Link className="btn" to={`/accounts/${id}/plan`}>Find where to grow</Link></div>
        </section>
        <section className="card copeople"><h2>Who looks after them</h2><div><b>{c.csm ?? "Nobody yet"}</b><div className="note">Customer success</div></div>{h.account!.owner && <div><b>{h.account!.owner}</b><div className="note">Account owner</div></div>}<div><b>{c.pulse}</b> <span className="note">out of 100, how it&rsquo;s going</span></div>
          {c.canEdit && !editing && <button className="btn" onClick={() => setEditing(true)}>Change the details</button>}</section>
      </div>
      {c.because.length > 0 && <section className="card">
        <div className="card-head"><h2>Why they bought</h2><span className="note">Their own confirmed words. Ask before using them in public.</span></div>
        <div className="story">{c.because.map((b) => <div key={b.question}><span className="note">{WHY[b.question] ?? "What they said"}</span><p>&ldquo;{b.quote}&rdquo;</p><span className="note">{b.who ? `${b.who}, ` : ""}{dateLabel(b.at, { month: "short", day: "numeric" })}</span></div>)}</div>
      </section>}
      <section className="card">
        <div className="card-head"><h2>What we promised</h2><span className="note">Carried over from the deal</span></div>
        {c.promises.length ? <div className="story">{c.promises.map((p) => <div key={p.text}><p>{p.text}</p><span className="note">{p.today ? `Today: ${p.today}` : p.source}</span><Pill kind={PROMISE[p.status]?.[0] ?? "missing"}>{PROMISE[p.status]?.[1] ?? p.status}</Pill></div>)}</div> : <div className="note">No promises recorded yet.</div>}
      </section>
      <Docs><Link to={`/customers/${id}`}>Results so far</Link><Link to={`/accounts/${id}/details?section=white-space`}>Where to grow</Link><Link to={`/accounts/${id}/mutual-plan`}>Shared dates</Link></Docs>
    </>
  );
}

export function Docs({ children }: { children: React.ReactNode }) {
  return <section className="codocs" aria-label="Written from this story"><span>Written from this story</span>{children}</section>;
}
