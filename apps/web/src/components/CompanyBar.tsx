import { Link } from "react-router-dom";
import { useState } from "react";
import { moneyK, type CompanyHome } from "../api";
import { StartDeal } from "./DealStart";

export type CompanyTab = "account" | "plan" | "customer" | { deal: string };
/** The same row on every screen of one company: the account, its plan, and each open deal. */
export function CompanyBar({ h, on }: { h: CompanyHome; on: CompanyTab }) {
  const [starting, setStarting] = useState(false), id = h.account?.id, dealId = typeof on === "object" ? on.deal : null;
  const tab = (yes: boolean) => ({ className: yes ? "on" : undefined, "aria-current": yes ? ("page" as const) : undefined });
  return (
    <>
      <nav className="cobar no-print" aria-label={h.name}>
        <b>{h.name}</b>
        {id && <><Link to={`/accounts/${id}`} {...tab(on === "account")}>Account</Link><Link to={`/accounts/${id}/plan`} {...tab(on === "plan")}>Plan</Link></>}
        {h.deals.filter((d) => !d.isClosed || d.id === dealId).map((d) => <Link key={d.id} to={`/deals/${d.id}`} {...tab(d.id === dealId)}>Deal: {d.name === h.name ? "" : `${d.name}, `}{moneyK(d.amount)}</Link>)}
        {id && h.customer && <Link to={`/accounts/${id}?view=customer`} {...tab(on === "customer")}>Customer</Link>}
        {h.canStart && <button className="btn" aria-expanded={starting} onClick={() => setStarting(!starting)}>Start a deal</button>}
      </nav>
      {starting && id && <StartDeal h={h} close={() => setStarting(false)} />}
    </>
  );
}
