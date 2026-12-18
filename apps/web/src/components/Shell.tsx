import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import type { Me } from "../api";

const MAIN = [
  ["/today", "Today"], ["/deals", "Deals"], ["/accounts", "Accounts"], ["/forecast", "Forecast"],
  ["/team-forecast", "Team forecast"], ["/proposals", "Proposals"], ["/knowledge", "Knowledge"], ["/coaching", "Coaching"],
] as const;

/** The app frame from the design: dark menu on the left, content on the right. Stacks on a phone. */
export function Shell({ me, onSignOut, children }: { me: Me; onSignOut: () => void; children: ReactNode }) {
  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <div className="logo">verity<span>.</span></div>
        {MAIN.map(([to, label]) => (
          <NavLink key={to} to={to} className={({ isActive }) => (isActive ? "active" : undefined)}>{label}</NavLink>
        ))}
        {me.role === "admin" && <NavLink to="/admin/users">Users</NavLink>}
        <div className="me">
          <div style={{ color: "#fff", fontWeight: 600 }}>{me.name}</div>
          <div style={{ textTransform: "capitalize" }}>{me.role}</div>
          <button onClick={onSignOut}>Sign out</button>
        </div>
      </nav>
      <main>{children}</main>
    </div>
  );
}
