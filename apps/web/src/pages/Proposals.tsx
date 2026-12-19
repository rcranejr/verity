import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, moneyK, type ProposalList } from "../api";
import { Skeleton } from "../components/ui";

/** Every open proposal: how much is in the buyer's words, whether it's out, and the one thing to do next. */
export function Proposals() {
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["proposals"], queryFn: () => api<ProposalList>("/proposals") });
  const start = useMutation({ mutationFn: (dealId: string) => api<{ id: string }>(`/deals/${dealId}/proposal`, { method: "POST" }), onSuccess: (r) => nav(`/proposals/${r.id}`) });
  if (q.isLoading) return <Skeleton height={300} />;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const { proposals, startable } = q.data;
  return (
    <>
      <div className="page-head"><div>
        <div className="crumb">Proposals</div>
        <h1>{proposals.length ? `${proposals.length} open proposal${proposals.length === 1 ? "" : "s"}` : "No proposals yet"}</h1>
        <div className="note">Verity drafts each one from the deal and marks what the buyer said and what we estimate.</div>
      </div></div>
      <section className="card" style={{ overflowX: "auto" }}>
        {proposals.length === 0 ? <div className="empty">Start one from a deal below.</div> : (
          <table>
            <thead><tr><th>Deal</th><th>Buyer's words</th><th>Annual</th><th>Status</th><th>Next</th></tr></thead>
            <tbody>{proposals.map((p) => (
              <tr key={p.id}>
                <td><Link to={`/proposals/${p.id}`} style={{ fontWeight: 600 }}>{p.dealName}</Link><div className="note">{p.owner}</div></td>
                <td><span className={`pill ${p.truth >= 80 ? "verified" : p.truth >= 60 ? "commit" : "claimed"}`}>{p.truth}%</span></td>
                <td style={{ fontWeight: 600 }}>{moneyK(p.annual)}</td>
                <td>{p.sent ? <>Version {p.sent.version} sent {p.sent.sentAt}<div className="note">{p.sent.opens} opens · {p.sent.people} people</div></> : <span className="note">Draft</span>}</td>
                <td style={{ maxWidth: 360 }}>{p.move}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>
      {startable.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>Start a proposal</h2><span className="note">Your open deals without one</span></div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 10 }}>
            {startable.map((d) => (
              <button key={d.id} className="tile" style={{ textAlign: "left", cursor: "pointer", font: "inherit" }} disabled={start.isPending} onClick={() => start.mutate(d.id)}>
                <b>{d.name}</b><div className="note">{moneyK(d.amount)} · draft it →</div>
              </button>
            ))}
          </div>
          {start.error && <div className="error">{(start.error as Error).message}</div>}
        </section>
      )}
    </>
  );
}
