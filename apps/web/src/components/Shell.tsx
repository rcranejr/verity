import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import type { Me } from "../api";
import { Avatar, Icon } from "./ui";

type Item = { to: string; label: string; icon: string; soon?: boolean; roles?: Me["role"][] };
const SELL: Item[] = [
  { to: "/today", label: "Today", icon: "today" },
  { to: "/accounts", label: "Accounts", icon: "accounts" },
  { to: "/deals", label: "Deals", icon: "deals" },
  { to: "/forecast", label: "Forecast", icon: "forecast" },
  { to: "/proposals", label: "Proposals", icon: "proposals", soon: true },
  { to: "/knowledge", label: "Knowledge", icon: "knowledge", soon: true },
];
const LEAD: Item[] = [
  { to: "/team-forecast", label: "Team forecast", icon: "team", roles: ["manager", "vp", "revops", "admin"] },
  { to: "/team-pace", label: "Team pace", icon: "forecast", roles: ["manager", "vp", "revops", "admin"] },
  { to: "/coaching", label: "Manager Hub", icon: "coaching", soon: true, roles: ["manager", "vp", "revops", "admin"] },
  { to: "/admin/users", label: "Users", icon: "users", roles: ["admin"] },
  { to: "/admin/modules", label: "Methodologies", icon: "knowledge", roles: ["admin"] },
  { to: "/admin/integrations", label: "CRM connection", icon: "upload", roles: ["admin", "revops"] },
];

/** The app frame from the design: dark menu on the left, content on the right. Stacks on a phone. */
export function Shell({ me, onSignOut, children }: { me: Me; onSignOut: () => void; children: ReactNode }) {
  const link = (i: Item) => (
    <NavLink key={i.to} to={i.to} className={({ isActive }) => (isActive ? "active" : undefined)}>
      <Icon name={i.icon} />{i.label}{i.soon && <span className="soon-tag">Soon</span>}
    </NavLink>
  );
  const lead = LEAD.filter((i) => !i.roles || i.roles.includes(me.role));
  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <div className="logo">verity<span>.</span></div>
        {SELL.map(link)}
        {lead.length > 0 && <div className="section">Leadership</div>}
        {lead.map(link)}
        <div className="me">
          <Avatar name={me.name} size={34} />
          <div><div className="who">{me.name}</div><div className="role">{me.role}</div></div>
          <button onClick={onSignOut} aria-label="Sign out" title="Sign out"><Icon name="signout" /></button>
        </div>
      </nav>
      <main>{children}</main>
    </div>
  );
}
