import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, moneyK, type ConfirmedHome } from "../api";
import { Skeleton } from "./ui";

/** The one number: open dollars the buyer has confirmed. The same figure on every screen, from one calculation. */
export function ConfirmedRevenue({ scope = "mine", children }: { scope?: "mine" | "team"; children?: React.ReactNode }) {
  const q = useQuery({ queryKey: ["confirmed-revenue", scope], queryFn: () => api<ConfirmedHome>(`/home/confirmed?scope=${scope}`), refetchOnMount: "always" });
  if (q.isLoading) return <Skeleton height={130} />;
  if (!q.data) return null;
  const c = q.data, next = c.next[0];
  return (
    <section className="hero confirmed-rev" aria-label="Confirmed Revenue">
      <div style={{ flex: "0 1 auto" }}>
        <div className="hero-sub">Confirmed Revenue{c.scope === "team" ? ", your team" : ""}</div>
        <div className="num">{moneyK(c.confirmed)}</div>
        <div className="hero-sub">{c.change ? <b style={{ color: c.change > 0 ? "#c6de80" : "#fca5a5" }}>{c.change > 0 ? "+" : "−"}{moneyK(Math.abs(c.change))} this week</b> : "No change this week"}</div>
      </div>
      <div style={{ flex: "1 1 320px", minWidth: 0, display: "flex", flexDirection: "column", gap: 9 }}>
        <div className="meter" role="img" aria-label={`${c.pct}% of ${moneyK(c.open)} open`}><div style={{ width: `${c.pct}%` }} /></div>
        <div style={{ fontSize: 14, color: "#cbd5e1" }}>{c.confirmedDeals} of {c.openDeals} open deals, {c.pct}% of {moneyK(c.open)}. Their buyers told you the problem, what it&rsquo;s worth and who signs.</div>
        {next && <div style={{ fontSize: 15 }}>Next to add: <Link to={`/deals/${next.id}`} style={{ color: "#fff", fontWeight: 600, textDecoration: "underline" }}>{next.name}</Link>, {moneyK(next.amount)}. {c.scope === "team" ? `${next.owner.split(" ")[0]}'s buyer` : "The buyer"} still has to confirm {next.needs}.</div>}
        {children}
      </div>
    </section>
  );
}
