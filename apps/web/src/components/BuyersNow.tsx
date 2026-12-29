import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, moneyK, type BuyersHome } from "../api";
import { Avatar } from "./ui";

/** Who is buying, and what they're asking themselves right now. The first thing on Ask. */
export function BuyersNow() {
  const q = useQuery({ queryKey: ["home", "buyers"], queryFn: () => api<BuyersHome>("/home/buyers"), refetchOnMount: "always" });
  if (!q.data?.buyers.length) return null;
  const { buyers, count, team } = q.data;
  return (
    <section className="card bnow" aria-label="What buyers are asking">
      <div className="card-head"><h2>{team ? "What your team's buyers may be asking" : "What your buyers may be asking"}</h2><Link to="/deals">{count > buyers.length ? `See all ${count} deals` : "All deals"}</Link></div>
      {buyers.map((b) => (
        <Link key={b.dealId} to={`/deals/${b.dealId}`}>
          <Avatar name={b.who?.name ?? b.deal} size={40} />
          <span className="who"><b>{b.who?.name ?? b.deal}</b><span className="note">{b.who ? b.deal : "No one has a name here yet"}</span></span>
          <span className="q"><b>&ldquo;{b.question}&rdquo;</b><span className="note">{b.matters ? `${b.matters.confirmed ? "Matters most" : "You heard this matters"}: ${b.matters.text}` : b.help}</span>{b.apart && <span className="note" style={{ color: "var(--amber)" }}>{b.apart.ours}</span>}</span>
          <b className="t-num">{moneyK(b.amount)}</b>
        </Link>
      ))}
    </section>
  );
}
