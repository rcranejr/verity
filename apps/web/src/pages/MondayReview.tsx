import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { promiseTally } from "@verity/core";
import { api, moneyK, type ConfirmedHome, type Me, type TeamPaceData } from "../api";
import { CallTop, useForecastOpen } from "../components/CallTop";
import { ForecastTabs } from "../components/ForecastTabs";
import { TeamStops } from "../components/Stops";
import { PromiseForm, PromiseRow, today, type Promised } from "../components/Promises";
import { Skeleton } from "../components/ui";

type Week = { week: { start: string }; reps: { id: string; name: string; confirmed: number; toReview: number }[]; list: { dealId: string; name: string; rep: string; amount: number; reasons: { kind: string; text: string; ask: string }[] }[] };
const first = (n: string) => n.split(" ")[0]!;

/** The one meeting: the number, last week's promises, then one deal and one promise per person. Fifteen minutes. */
export function MondayReview({ me }: { me: Me }) {
  const meId = me.id, open = useForecastOpen("team");
  const week = useQuery({ queryKey: ["review", "this"], queryFn: () => api<Week>("/review/week?week=this") });
  const conf = useQuery({ queryKey: ["confirmed-revenue", "team"], queryFn: () => api<ConfirmedHome>("/home/confirmed?scope=team") });
  const promises = useQuery({ queryKey: ["promises", "team"], queryFn: () => api<Promised[]>("/promises/team") });
  // Pace is extra: some leaders don't have it, and the review works without it.
  const pace = useQuery({ queryKey: ["team-pace"], queryFn: () => api<TeamPaceData>("/team-pace"), retry: false });
  const [skipped, setSkipped] = useState<Record<string, number>>({});
  if (week.error) return <div className="error">{(week.error as Error).message}</div>;
  if (!week.data || !promises.data) return <><Skeleton height={130} /><Skeleton height={300} /></>;
  const { reps, list } = week.data, day = today(), monday = week.data.week.start;
  const ours = promises.data.filter((p) => !p.buyer);
  // Made before this Monday: what we said last time. Made since: this week's.
  const isNew = (p: Promised) => p.createdAt.slice(0, 10) >= monday;
  const before = ours.filter((p) => !isNew(p)), fresh = ours.filter(isNew);
  // Agreed and finished in the same week: show it with the rest, so "Done" on a check-in counts straight away.
  const doneNow = fresh.filter((p) => p.keptOn);
  const set = reps.filter((r) => fresh.some((p) => p.ownerId === r.id));

  return (
    <>
      <div className="callhead"><div>
        <div className="note">Week of {new Date(`${monday}T12:00:00`).toLocaleDateString("en-US", { month: "long", day: "numeric" })} · 15 minutes</div>
        <h1 className="what">Monday review</h1>
      </div>{me.role !== "cco" && <ForecastTabs />}</div>

      <h2 className="stephead"><span>1</span> The number <em>2 minutes</em></h2>
      <CallTop scope="team" />

      <TeamStops />

      <h2 className="stephead"><span>2</span> What we said last time <em>3 minutes</em></h2>
      <section className="card">
        {before.length + doneNow.length === 0 ? <div className="note">No earlier promises. Make the first ones below, and this is where you&rsquo;ll check them next Monday.</div> : <>
          <div className="note">{promiseTally([...before, ...doneNow], day)}.</div>
          {[...before].sort((a, b) => Number(!!a.keptOn) - Number(!!b.keptOn) || a.due.localeCompare(b.due)).slice(0, 20).map((p) => <PromiseRow key={p.id} p={p} showDeal />)}
          {doneNow.length > 0 && <><h3 style={{ margin: "10px 0 0", fontSize: 14 }}>Agreed and done this week</h3>{doneNow.map((p) => <PromiseRow key={p.id} p={p} showDeal />)}</>}
        </>}
      </section>

      <h2 className="stephead"><span>3</span> Rep check-ins <em>10 minutes</em></h2>
      <div className="note">Ask about one deal, then agree one next step. You&rsquo;ll check it here next Monday. {set.length} of {reps.length} have a promise this week.</div>
      <div className="monday">
        {reps.map((r) => {
          const deals = list.filter((x) => x.rep === r.name), at = (skipped[r.id] ?? 0) % Math.max(deals.length, 1), d = deals[at];
          // Nothing out of line: talk about the deal closest to counting.
          const near = conf.data?.next.find((n) => n.owner === r.name);
          const about = d ? { id: d.dealId, name: d.name, amount: d.amount, why: `${d.reasons[0]!.text}.`.replace(/([.”])\.$/, "$1"), ask: d.reasons[0]!.ask, said: d.reasons[0]!.kind === "contradiction" } : near ? { id: near.id, name: near.name, amount: near.amount, why: `The buyer still has to confirm ${near.needs}.`, ask: `How will you hear ${near.needs} from the buyer this week?`, said: false } : null;
          const buyer = open.data && [...open.data.ourWord, ...open.data.uncalled, ...open.data.could].find((x) => x.id === about?.id);
          const mine = fresh.filter((p) => p.ownerId === r.id || p.withId === r.id), p = pace.data?.reps.find((x) => x.id === r.id);
          return (
            <section key={r.id} className="card" aria-label={r.name}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
                <h2>{r.name}</h2>
                <span className="note">{r.confirmed} buyer confirmation{r.confirmed === 1 ? "" : "s"} this week{p ? `, ${p.runway.meetingsThisWeek}${p.runway.weeklyGoal ? ` of ${p.runway.weeklyGoal}` : ""} first meetings` : ""}</span>
              </div>
              {about ? (
                <div className="tile" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div><Link to={`/deals/${about.id}`} style={{ fontWeight: 600 }}>{about.name}</Link> <span className="note">{moneyK(about.amount)}</span></div>
                  <div style={{ fontSize: 14 }}>{about.why}</div>
                  {buyer && <div style={{ fontSize: 14 }}>The buyer may {buyer.changed ? "be back to" : "still be"} asking <b>{buyer.question}</b></div>}
                  <div style={{ fontSize: 15, fontWeight: 600 }}>Ask {first(r.name)}: {buyer && !about.said ? buyer.ask : about.ask}</div>
                  {deals.length > 1 && <button className="btn link" onClick={() => setSkipped((s) => ({ ...s, [r.id]: at + 1 }))}>Talk about another deal ({at + 1} of {deals.length})</button>}
                </div>
              ) : <div className="note">No open deal needs a talk. Ask what would help most this week.</div>}
              {mine.map((x) => <PromiseRow key={x.id} p={x} showDeal />)}
              {!mine.some((x) => x.ownerId === r.id) && <PromiseForm key={`${about?.id ?? "none"}${buyer ? buyer.question : ""}`} suggest={buyer && !about?.said ? buyer.task : ""} fixed={{ ownerId: r.id, dealId: about?.id ?? null }} label={`${first(r.name)} will`} placeholder="e.g. Get Priya to confirm who signs" />}
              {!mine.some((x) => x.ownerId === meId) && <details><summary className="note" style={{ cursor: "pointer" }}>Promise {first(r.name)} something back</summary><div style={{ marginTop: 8 }}><PromiseForm fixed={{ withId: r.id, dealId: about?.id ?? null }} label="I will" placeholder="e.g. Call their CFO with you" /></div></details>}
            </section>
          );
        })}
        {reps.length === 0 && <div className="card empty">Nobody reports to you yet.</div>}
      </div>

      <div className="note">Need more detail? <Link to="/coaching?review=1">Every deal to review</Link>, <Link to="/team-pace">next quarter&rsquo;s pace</Link>, <Link to="/team-forecast">the team forecast</Link> or <Link to="/forecast-check">the forecast check</Link>.</div>
    </>
  );
}
