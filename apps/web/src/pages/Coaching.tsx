import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, moneyK } from "../api";
import { askedLine, first, useAskRep, type Asked } from "../components/CallTop";
import { ForecastTabs } from "../components/ForecastTabs";
import { Skeleton } from "../components/ui";
import { EvidenceReview } from "./EvidenceReview";

type Rep = { id: string; name: string; deals: number; cells: { key: string; answered: number; of: number }[];
  one: { step: string; question: string; answered: number; of: number; see: string; ask: string; task: string; deal: { id: string; name: string; amount: number }; asked: Asked } | null };
type Grid = { meId: string; steps: { key: string; question: string }[]; reps: Rep[] };
const shade = (c: { answered: number; of: number }) => (!c.of ? "none" : c.answered / c.of >= 0.6 ? "good" : c.answered / c.of >= 0.35 ? "some" : "low");

/** Where each rep's buyers get stuck, then one thing to work on with one person. */
export function Coaching() {
  const q = useQuery({ queryKey: ["coaching-grid"], queryFn: () => api<Grid>("/coaching/grid"), refetchOnMount: "always" });
  const [params] = useSearchParams(), [picked, setPicked] = useState<string | null>(null), ask = useAskRep(q.data?.meId);
  if (q.isLoading) return <><Skeleton height={80} /><Skeleton height={300} /></>;
  if (!q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const { reps, steps } = q.data, share = (r: Rep) => (r.one ? r.one.answered / r.one.of : 2);
  // Opens on whoever has the most to gain.
  const rep = reps.find((r) => r.id === picked) ?? [...reps].sort((a, b) => share(a) - share(b) || b.deals - a.deals)[0], one = rep?.one;
  return (
    <>
      <div className="callhead"><h1 className="what">Where buyers get stuck</h1><ForecastTabs /></div>
      {reps.length === 0 ? <div className="card empty">No reps report to you yet.</div> : <>
        <section className="card">
          <div className="note" style={{ marginBottom: 12 }}>Open deals where the buyer has answered each question in their own words. Pick a rep to see what to work on.</div>
          <div className="cgridwrap"><table className="cgrid">
            <thead><tr><th scope="col">Rep</th>{steps.map((s) => <th key={s.key} scope="col">{s.question}</th>)}</tr></thead>
            <tbody>{reps.map((r) => (
              <tr key={r.id} className={r.id === rep?.id ? "on" : undefined}>
                <th scope="row"><button aria-pressed={r.id === rep?.id} onClick={() => setPicked(r.id)}>{r.name}</button></th>
                {r.cells.map((c) => <td key={c.key}><button tabIndex={-1} className={shade(c)} onClick={() => setPicked(r.id)} title={c.of ? undefined : "Nothing on these deals tracks this yet"}>{c.of ? `${c.answered} of ${c.of}` : "\u2013"}</button></td>)}
              </tr>
            ))}</tbody>
          </table></div>
        </section>

        {rep && (one ? <div className="coachtwo">
          <section className="card">
            <h2 className="big2">One thing to work on with {first(rep.name)}</h2>
            <p>{one.answered ? `On ${one.answered} of ${one.of} open deals, the buyer has ${one.see}.` : `On ${one.of === 1 ? "the one open deal" : `none of ${one.of} open deals`}, the buyer has${one.of === 1 ? " not" : ""} ${one.see}.`}</p>
            <div className="note">Ask {first(rep.name)}</div>
            <p className="say">{one.ask}</p>
          </section>
          <section className="card">
            <h2 className="big2">Try it on a real one</h2>
            <p><Link to={`/deals/${one.deal.id}`}><b>{one.deal.name}</b></Link>, {moneyK(one.deal.amount)}. The buyer may still be asking <b>{one.question}</b></p>
            <div className="note">{one.asked ? askedLine(rep.name, one.asked) : `${first(rep.name)} will: ${one.task}. It goes on ${first(rep.name)}\u2019s Today and your Monday review, due Friday.`}</div>
            <div className="acts">{!one.asked && <button className="btn primary" disabled={ask.isPending} onClick={() => ask.mutate({ ownerId: rep.id, dealId: one.deal.id, task: one.task })}>Agree it with {first(rep.name)}</button>}
              {one.asked && <Link className="btn primary" to="/monday">Open the Monday review</Link>}<Link className="btn" to={`/deals/${one.deal.id}`}>Open the deal</Link></div>
            {ask.error && <div className="error">{(ask.error as Error).message}</div>}
          </section>
        </div> : <section className="card"><h2 className="big2">{rep.deals ? `${first(rep.name)}\u2019s buyers have answered everything` : `${first(rep.name)} has no open deals`}</h2><p className="note">{rep.deals ? "Ask what made the difference, and share it with the team." : "Talk about where the next first meetings come from."}</p></section>)}
      </>}

      <details className="card fold" open={params.has("review") || undefined}>
        <summary><h2>This week&rsquo;s evidence review</h2> <span className="note">What buyers confirmed, every deal to review, and your notes</span></summary>
        <div className="foldin"><EvidenceReview /></div>
      </details>
      <div className="note"><Link to="/team-pace">Next quarter&rsquo;s pace</Link> shows who is building pipeline for later.</div>
    </>
  );
}
