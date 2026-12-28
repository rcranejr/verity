import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import logo from "../../../../packages/brand/selverity-white.svg";
import { UpdateBanner } from "./UpdateBanner";
import { Bell } from "./Bell";
import { NavLink, useLocation } from "react-router-dom";
import type { Me } from "../api";
import { Avatar, Icon } from "./ui";

type Item = { to: string; label: string; icon: string; soon?: boolean; roles?: Me["role"][]; feature?: string; /** Needs Vibe access, which no role includes. */ vibe?: boolean };
const SELL: Item[] = [
  { to: "/", label: "Ask", icon: "spark" },
  { to: "/today", label: "Today", icon: "today", roles: ["rep", "manager", "vp", "cro", "cco", "revops", "admin"] },
  { to: "/accounts", label: "Accounts", icon: "accounts" },
  { to: "/customers", label: "Customers", icon: "users", roles: ["csm", "manager", "vp", "cro", "cco", "revops", "admin"], feature: "csm_workbench" },
  { to: "/deals", label: "Deals", icon: "deals", roles: ["rep", "manager", "vp", "cro", "cco", "revops", "admin", "se"] },
  { to: "/forecast", label: "Forecast", icon: "forecast", roles: ["rep", "manager", "vp", "cro", "revops", "admin"], feature: "forecast" },
  { to: "/proposals", label: "Proposals", icon: "proposals", roles: ["rep", "manager", "vp", "cro", "cco", "revops", "admin", "se"], feature: "proposals" },
  { to: "/se", label: "SE Workbench", icon: "spark", roles: ["se", "manager", "vp", "cro", "revops", "admin"], feature: "se_workbench" },
  { to: "/csm", label: "CSM Workbench", icon: "users", roles: ["csm", "manager", "vp", "cro", "cco", "revops", "admin"], feature: "csm_workbench" },
  { to: "/settings/capture", label: "Capture", icon: "upload" },
  { to: "/knowledge", label: "Knowledge", icon: "knowledge", soon: true },
];
const ROLE_NAMES: Record<string, string> = { se: "Solutions engineer", csm: "Customer success", vp: "VP", cro: "Chief Revenue Officer", cco: "Chief Customer Officer", revops: "RevOps" };
const LEAD: Item[] = [
  { to: "/team-forecast", label: "Team forecast", icon: "team", roles: ["manager", "vp", "cro", "revops", "admin"], feature: "forecast" },
  { to: "/team-pace", label: "Team pace", icon: "forecast", roles: ["manager", "vp", "cro", "revops", "admin"] },
  { to: "/customer-health", label: "Customer health", icon: "today", roles: ["cco", "vp", "cro", "revops", "admin"], feature: "csm_workbench" },
  { to: "/coaching", label: "Weekly review", icon: "coaching", roles: ["manager", "vp", "cro", "cco", "revops", "admin"] },
  { to: "/vibe", label: "Vibe", icon: "spark", feature: "claude_builder", vibe: true },
  { to: "/admin/users", label: "Users", icon: "users", roles: ["admin"] },
  { to: "/admin/modules", label: "Methodologies", icon: "knowledge", roles: ["admin"] },
  { to: "/admin/journey", label: "Buyer journey", icon: "forecast", vibe: true },
  { to: "/what-we-sell", label: "What you sell", icon: "deals", roles: ["admin", "revops"] },
  { to: "/admin/verticals", label: "Vertical Studio", icon: "accounts", roles: ["admin", "revops"] },
  { to: "/admin/branding", label: "Proposal branding", icon: "proposals", roles: ["admin"] },
  { to: "/admin/integrations", label: "CRM connection", icon: "upload", roles: ["admin", "revops"], feature: "crm_sync" },
];

/** The app frame from the design: dark menu on the left, content on the right. Stacks on a phone. */
export function Shell({ me, onSignOut, children }: { me: Me; onSignOut: () => void; children: ReactNode }) {
  // Changes waiting for this person to publish, shown beside Vibe in the menu.
  const decides = me.vibe_access && (!me.features || me.features.includes("claude_builder"));
  const waiting = useQuery({ queryKey: ["vibe", "waiting"], queryFn: () => api<{ count: number }>("/vibe/waiting"), enabled: decides, refetchInterval: 60_000 }).data?.count ?? 0;
  const link = (i: Item) => (
    <NavLink key={i.to} to={i.to} end={i.to === "/"} className={({ isActive }) => (isActive ? "active" : undefined)}>
      <Icon name={i.icon} />{i.label}{i.soon && <span className="soon-tag">Soon</span>}{i.to === "/vibe" && waiting > 0 && <span className="navcount" aria-label={`${waiting} waiting for you`}>{waiting}</span>}
    </NavLink>
  );
  // A menu item shows when the role may use it and the customer's plan includes its feature.
  const shows = (i: Item) => (!i.roles || i.roles.includes(me.role)) && (!i.vibe || me.vibe_access) && (!i.feature || !me.features || me.features.includes(i.feature));
  const lead = LEAD.filter(shows);
  const qc = useQueryClient();
  const [rebuild, setRebuild] = useState<"idle" | "busy" | "done" | "error">("idle");
  const rebuildDemo = async () => {
    setRebuild("busy");
    try { await api("/demo/rebuild", { method: "POST" }); setRebuild("done"); await qc.invalidateQueries(); }
    catch { setRebuild("error"); }
  };
  // Ask is prompt-only: the menu steps aside there and comes back with one click.
  const { pathname } = useLocation();
  const asking = pathname === "/";
  const [menu, setMenu] = useState(false);
  useEffect(() => { setMenu(false); }, [pathname]);
  return (
    <div className={`shell${asking ? " asking" : ""}`}>
      {asking && (
        <header className="askbar">
          <button className="menubtn" aria-expanded={menu} aria-controls="main-menu" onClick={() => setMenu((m) => !m)}><Icon name={menu ? "close" : "menu"} />{menu ? "Close menu" : "Menu"}</button>
          <img className="logo" src={logo} alt="Selverity" />
          <Bell />
        </header>
      )}
      {(!asking || menu) && <nav className="nav" id="main-menu" aria-label="Main">
        {!asking && <div className="logohead"><img className="logo" src={logo} alt="Selverity" /><Bell /></div>}
        {SELL.filter(shows).map(link)}
        {lead.length > 0 && <div className="section">Leadership</div>}
        {lead.map(link)}
        {me.demo?.canRebuild && (
          <button className="rebuild" disabled={rebuild === "busy"} onClick={rebuildDemo}>
            {rebuild === "busy" ? "Rebuilding demo…" : rebuild === "done" ? "Demo rebuilt for today" : "Rebuild demo for today"}
          </button>
        )}
        <div className="me">
          <Avatar name={me.name} size={34} />
          <div><div className="who">{me.name}</div><div className="role">{ROLE_NAMES[me.role] ?? me.role}</div></div>
          <NavLink to="/settings/notifications" aria-label="Notification settings" title="Notification settings" className="mebtn"><Icon name="bell" /></NavLink>
          <button onClick={onSignOut} aria-label="Sign out" title="Sign out"><Icon name="signout" /></button>
        </div>
      </nav>}
      <main>
        <UpdateBanner />
        {me.demo?.outdated && rebuild !== "done" && (
          <div className="card" style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", background: "#fffbeb", borderColor: "#fde68a" }}>
            <div style={{ flex: "1 1 360px" }}><b>This demo was built before the latest features, so some screens are empty.</b>
              <div className="note">Rebuilding loads today's demo data: SE Workbench, customers, account signals and more. Your test company isn't touched.</div></div>
            <button className="btn primary" disabled={rebuild === "busy"} onClick={rebuildDemo}>{rebuild === "busy" ? "Rebuilding…" : "Rebuild the demo now"}</button>
            {rebuild === "error" && <span className="error">Couldn't rebuild. Try again in a minute.</span>}
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
