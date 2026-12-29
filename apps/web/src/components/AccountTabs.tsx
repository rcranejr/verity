import { NavLink } from "react-router-dom";

/** Accounts two ways: the map of companies, or every open deal. */
export function AccountTabs() {
  return <nav className="seg acctabs" aria-label="Accounts">{([["/accounts", "Map"], ["/deals", "All deals"]] as const).map(([to, l]) => <NavLink key={to} to={to} end className={({ isActive }) => (isActive ? "on" : undefined)}>{l}</NavLink>)}</nav>;
}
