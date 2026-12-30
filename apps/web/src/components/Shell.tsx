import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import logo from "../../../../packages/brand/selverity-white.svg";
import { UpdateBanner } from "./UpdateBanner";
import { SideSwitch } from "./Side";
import { Bell } from "./Bell";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import type { Me } from "../api";
import { Avatar, Icon } from "./ui";

type Item = { to: string; label: string; icon: string; roles?: Me["role"][]; feature?: string; /** Needs Vibe access, which no role includes. */ vibe?: boolean };
const LEADERS: Me["role"][] = ["manager", "vp", "cro", "revops", "admin"];
/** The four screens the work happens on. Solutions engineers and customer success get their workbench as Today. */
const MAIN: Item[] = [
  { to: "/today", label: "Today", icon: "today" },
  { to: "/accounts", label: "Accounts", icon: "accounts" },
  { to: "/deals", label: "Deals", icon: "deals", roles: ["rep", "manager", "vp", "cro", "revops", "admin", "se"] },
  { to: "/forecast", label: "Forecast", icon: "forecast", roles: ["rep", "manager", "vp", "cro", "revops", "admin"], feature: "forecast" },
];
/** Everything else, one click away. */
const MORE: Item[] = [
  { to: "/monday", label: "Monday review", icon: "coaching", roles: [...LEADERS, "cco"] },
  { to: "/proposals", label: "Proposals", icon: "proposals", roles: ["rep", "manager", "vp", "cro", "cco", "revops", "admin", "se"], feature: "proposals" },
  { to: "/customers", label: "Customers", icon: "users", roles: ["csm", "manager", "vp", "cro", "cco", "revops", "admin"], feature: "csm_workbench" },
  { to: "/customer-health", label: "Customer health", icon: "today", roles: ["vp", "cro", "revops", "admin"], feature: "csm_workbench" },
  { to: "/se", label: "SE Workbench", icon: "spark", roles: LEADERS, feature: "se_workbench" },
  { to: "/csm", label: "CSM Workbench", icon: "users", roles: [...LEADERS, "cco"], feature: "csm_workbench" },
];
const SETTINGS: Item[] = [
  { to: "/settings/capture", label: "Capture", icon: "upload" },
  { to: "/settings/notifications", label: "Notifications", icon: "bell" },
  { to: "/what-we-sell", label: "What you sell", icon: "deals", roles: ["admin", "revops"] },
  { to: "/admin/users", label: "Users", icon: "users", roles: ["admin"] },
  { to: "/admin/integrations", label: "CRM connection", icon: "upload", roles: ["admin", "revops"], feature: "crm_sync" },
  { to: "/admin/journey", label: "Buyer journey", icon: "forecast", vibe: true },
  { to: "/admin/modules", label: "Methodologies", icon: "knowledge", roles: ["admin"] },
  { to: "/admin/verticals", label: "Vertical Studio", icon: "accounts", roles: ["admin", "revops"] },
  { to: "/admin/branding", label: "Proposal branding", icon: "proposals", roles: ["admin"] },
  { to: "/vibe", label: "Vibe", icon: "spark", feature: "claude_builder", vibe: true },
];
const ROLE_NAMES: Record<string, string> = { se: "Solutions engineer", csm: "Customer success", vp: "VP", cro: "Chief Revenue Officer", cco: "Chief Customer Officer", revops: "RevOps" };
/** Screens that belong to one of the four, so the menu shows where you are. */
const PART_OF: Record<string, RegExp> = { "/today": /^\/(today|meetings|follow-ups|build-block)/, "/forecast": /^\/((team-)?forecast|coaching|team-pace)/ };

/** The screens that can be seen from our side or the buyer's. An app a customer built can hold any of them. */
const TWO_SIDED = /^\/(today(\/mine)?|deals(\/[0-9a-f-]{36}(\/call)?)?|meetings\/[0-9a-f-]{36}|accounts(\/[0-9a-f-]{36})?|screens\/[0-9a-f-]{36})\/?$/;

/** Ask from any screen. The deal or account that's open goes along, so "who signs?" is about that one. */
function AskBar() {
  const nav = useNavigate(), { pathname } = useLocation();
  const [text, setText] = useState("");
  const deal = /^\/deals\/([0-9a-f-]{36})(?:\/call)?$/.exec(pathname)?.[1], account = /^\/accounts\/([0-9a-f-]{36})/.exec(pathname)?.[1];
  return (
    <form className="topask" role="search" onSubmit={(e) => { e.preventDefault(); if (!text.trim()) return nav("/ask"); nav("/ask", { state: { prompt: text.trim(), ...(deal ? { subject: { dealId: deal } } : account ? { subject: { accountId: account } } : {}) } }); setText(""); }}>
      <Icon name="spark" size={16} />
      <input value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} aria-label="Ask Selverity" placeholder={deal || account ? "Ask about this company, or say what the buyer told you" : "Ask about a deal, or tell me what a buyer said"} />
      <button className="btn" aria-label="Ask">Ask</button>
    </form>
  );
}

/** The app frame from the design: dark menu on the left, content on the right. Stacks on a phone. */
export function Shell({ me, onSignOut, children }: { me: Me; onSignOut: () => void; children: ReactNode }) {
  // Changes waiting for this person to publish, shown beside Vibe in the menu.
  const decides = me.vibe_access && (!me.features || me.features.includes("claude_builder"));
  const waiting = useQuery({ queryKey: ["vibe", "waiting"], queryFn: () => api<{ count: number }>("/vibe/waiting"), enabled: decides, refetchInterval: 60_000 }).data?.count ?? 0;
  // Apps this company built, for the roles they were built for.
  const screens = useQuery({ queryKey: ["screens"], queryFn: () => api<{ id: string; name: string }[]>("/screens") }).data ?? [];
  const { pathname, search } = useLocation();
  const link = (i: Item) => (
    <NavLink key={i.to} to={i.to === "/forecast" && LEADERS.includes(me.role) ? "/team-forecast" : i.to} className={({ isActive }) => (isActive || PART_OF[i.to]?.test(pathname) ? "active" : undefined)}>
      <Icon name={i.icon} />{i.label}{i.to === "/vibe" && waiting > 0 && <span className="navcount" aria-label={`${waiting} waiting for you`}>{waiting}</span>}
    </NavLink>
  );
  // A menu item shows when the role may use it and the customer's plan includes its feature.
  const shows = (i: Item) => (!i.roles || i.roles.includes(me.role)) && (!i.vibe || me.vibe_access) && (!i.feature || !me.features || me.features.includes(i.feature));
  const qc = useQueryClient();
  const [rebuild, setRebuild] = useState<"idle" | "busy" | "done" | "error">("idle");
  const rebuildDemo = async () => {
    setRebuild("busy");
    try { await api("/demo/rebuild", { method: "POST" }); setRebuild("done"); await qc.invalidateQueries(); }
    catch { setRebuild("error"); }
  };
  // Two ways to work: ask, with nothing else on screen, or the menu. The menu comes back to the page you left.
  const asking = pathname === "/ask";
  const left = useRef("/today");
  useEffect(() => { if (!asking && pathname !== "/") left.current = pathname; }, [asking, pathname]);
  const ways = (
    <div className="ways" role="group" aria-label="How to work">
      <NavLink to="/ask"><Icon name="spark" size={15} />Ask</NavLink>
      <Link to={asking ? left.current : pathname} className={asking ? undefined : "active"} aria-current={asking ? undefined : "true"}><Icon name="menu" size={15} />Menu</Link>
    </div>
  );
  return (
    <div className={`shell${asking ? " asking" : ""}`}>
      {asking && (
        <header className="askbar">
          {ways}
          <img className="logo" src={logo} alt="Selverity" />
          <Bell />
        </header>
      )}
      {!asking && <nav className="nav" id="main-menu" aria-label="Main">
        <div className="logohead"><img className="logo" src={logo} alt="Selverity" /><Bell /></div>
        {ways}
        {MAIN.filter(shows).map(link)}
        {(screens.length > 0 || decides) && (
          <div className="ownscreens" role="group" aria-label="Your apps">
            <div className="section">Your apps</div>
            {screens.map((x) => <NavLink key={x.id} to={`/screens/${x.id}`} title={x.name}><Icon name="screen" /><span>{x.name}</span></NavLink>)}
            {decides && <NavLink to="/screens/build"><Icon name="plus" />Build an app</NavLink>}
          </div>
        )}
        {([["More", MORE], ["Settings", SETTINGS]] as const).map(([name, items]) => {
          const mine = items.filter(shows);
          return mine.length > 0 && (
            <details key={name} className="navgroup" open={mine.some((i) => pathname.startsWith(i.to)) || undefined}>
              <summary>{name}{name === "Settings" && waiting > 0 && <span className="navcount" aria-label={`${waiting} waiting for you`}>{waiting}</span>}</summary>
              {mine.map(link)}
            </details>
          );
        })}
        {me.demo?.canRebuild && (
          <button className="rebuild" disabled={rebuild === "busy"} onClick={rebuildDemo}>
            {rebuild === "busy" ? "Rebuilding demo…" : rebuild === "done" ? "Demo rebuilt for today" : "Rebuild demo for today"}
          </button>
        )}
        <div className="me">
          <Avatar name={me.name} size={34} />
          <div><div className="who">{me.name}</div><div className="role">{ROLE_NAMES[me.role] ?? me.role}</div></div>
          <button onClick={onSignOut} aria-label="Sign out" title="Sign out"><Icon name="signout" /></button>
        </div>
      </nav>}
      <main>
        <UpdateBanner />
        {!asking && <div className="topbar"><AskBar />{TWO_SIDED.test(pathname) && (!/^\/accounts\/./.test(pathname) || search.includes("view=customer")) && !(me.role === "cco" && pathname === "/today") && <SideSwitch />}</div>}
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
