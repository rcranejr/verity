import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BUYER_PATH } from "@verity/core";
import { api, dateLabel, moneyK, type CompanyHome, type Guide, type Me } from "../api";
import { EditCustomer, StartDeal } from "../components/DealStart";
import { Hero, type HeroStep } from "../components/Hero";
import { useSide } from "../components/Side";
import { Pill, Skeleton } from "../components/ui";
import { DealView } from "./DealRoom";

const LIFE = ["Research", "In a deal", "Customer", "Renewal"];
const line = (names: { key: string; label: string }[], at: number): HeroStep[] => names.map((n, i) => ({ ...n, state: i < at ? "past" : i === at ? "now" : "next" }));
const life = (at: number) => line(LIFE.map((l) => ({ key: l, label: l })), at);
const questions = (at: number) => line(BUYER_PATH.map((s) => ({ key: s.key, label: s.question })), at);

/**
 * One company, from first research to renewal. Opens on its biggest open deal, else on the customer, else on the research.
 * A deal's own address opens the same page with that deal picked.
 */
export function Company({ me, by }: { me: Me; by: "account" | "deal" }) {
  const { id = "" } = useParams(), [params] = useSearchParams(), [starting, setStarting] = useState(false);
  const q = useQuery({ queryKey: ["company", by, id], queryFn: () => api<CompanyHome>(`/${by === "deal" ? "deals" : "accounts"}/${id}/company`) });
  // Older links to the account plan carried its step here.
  if (by === "account" && (params.get("step") || params.get("start") || params.get("move"))) return <Navigate to={`/accounts/${id}/plan?${params}`} replace />;
  if (q.isLoading) return <><Skeleton height={60} /><Skeleton height={220} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Company not found"}</div>;
  const h = q.data, open = h.deals.filter((d) => !d.isClosed), asked = params.get("view");
  const view = by === "deal" ? "deal" : asked === "research" || (asked === "customer" && h.customer) ? asked : open.length ? "deal" : h.customer ? "customer" : "research";
  const dealId = view === "deal" ? (by === "deal" ? id : open[0]!.id) : null;
  const shown = h.deals.filter((d) => !d.isClosed || d.id === dealId), past = h.deals.filter((d) => d.isClosed && d.id !== dealId);
  const tab = (on: boolean) => ({ className: on ? "on" : undefined, "aria-current": on ? ("page" as const) : undefined });
  return (
    <>
      <nav className="cobar" aria-label={h.name}>
        <Link to="/accounts" className="back">All accounts</Link>
        <b>{h.name}</b>
        {h.account && <Link to={`/accounts/${h.account.id}?view=research`} {...tab(view === "research")}>Research</Link>}
        {shown.map((d) => <Link key={d.id} to={`/deals/${d.id}`} {...tab(d.id === dealId)}>{d.name === h.name ? "Deal" : d.name}, {moneyK(d.amount)}</Link>)}
        {h.account && h.customer && <Link to={`/accounts/${h.account.id}?view=customer`} {...tab(view === "customer")}>Customer</Link>}
        {h.canStart && <button className="btn" aria-expanded={starting} onClick={() => setStarting(!starting)}>Start a deal</button>}
      </nav>
      {starting && h.account && <StartDeal h={h} close={() => setStarting(false)} />}
      {h.canLink && <SetUp dealId={h.deals[0]!.id} />}
      {dealId ? <DealView key={dealId} id={dealId} me={me} home={h} /> : view === "customer" ? <CustomerView h={h} /> : <ResearchView h={h} />}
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

/** What we know from the outside, before anyone there has confirmed it. */
function ResearchView({ h }: { h: CompanyHome }) {
  const id = h.account!.id, theirs = useSide() === "buyer";
  const q = useQuery({ queryKey: ["guide", id], queryFn: () => api<Guide>(`/accounts/${id}/guide`) });
  const g = q.data, bet = g?.bets.find((b) => b.id === g.currentId), found = g?.learned?.found ?? [];
  const deals = h.deals.filter((d) => !d.isClosed).length;
  return (
    <>
      <Hero label="Where this company is" eyebrow={h.customer ? "Where else you could help them" : deals ? "What we knew before the deal" : "No deal yet"} title={theirs ? `“${BUYER_PATH[0]!.question}”` : "Research"}
        amount={h.account!.website ?? "No website yet"} amountNote={h.account!.owner ? `${h.account!.owner}’s account` : null} steps={theirs ? questions(0) : life(0)} />
      {q.isLoading ? <Skeleton height={220} /> : q.error || !g ? <div className="error">{(q.error as Error)?.message}</div> : <>
        <div className="cotwo">
          <section className="card conext">
            <div className="note">Do this next</div>
            <h2>{g.move.move}</h2><p>{g.move.why}</p>
            <div className="g-btns"><Link className="btn light" to={`/accounts/${id}/plan`}>Open the plan</Link><Link className="btn" to={`/accounts/${id}/details`}>Everything behind it</Link></div>
          </section>
          <section className="card copeople">
            <h2>People there</h2>
            {g.people.length ? g.people.slice(0, 5).map((p) => <div key={p.name}><b>{p.name}</b> <span className="note">{p.title}</span><div className="note">{p.contacted ? "Contacted" : "Not spoken to yet"}</div></div>) : <div className="note">Nobody has a name here yet. The plan suggests who to look for.</div>}
          </section>
        </div>
        <section className="card">
          <div className="card-head"><h2>What we found</h2><span className="note">From public sources. Nobody there has confirmed it.</span></div>
          {found.length || (bet && !bet.deal) ? <div className="story">
            {bet && !bet.deal && <div><span className="note">Where we&rsquo;d start</span><p>{bet.statement}</p><Pill kind={bet.stage === "confirmed" ? "verified" : bet.stage === "heard" ? "claimed" : "missing"}>{bet.stage === "confirmed" ? "Confirmed" : bet.stage === "heard" ? "Heard" : "Our hunch"}</Pill></div>}
            {found.slice(0, 5).map((f) => <div key={f.text}><p>{f.text}</p>{f.url ? <a className="note" href={f.url} target="_blank" rel="noreferrer">{f.title ?? "Source"}</a> : <span className="note">{f.title}</span>}</div>)}
          </div> : <div className="note">Nothing yet. Open the plan and Selverity reads up on them for you.</div>}
        </section>
        <Docs>
          <Link to={`/accounts/${id}/plan?step=choose`}>Where to start</Link><Link to={`/accounts/${id}/details?section=white-space`}>Where we fit</Link>
          <Link to={`/accounts/${id}/details?section=people`}>Buying group</Link><Link to={`/accounts/${id}/mutual-plan`}>Shared dates</Link>
        </Docs>
      </>}
    </>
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
