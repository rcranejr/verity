import { NavLink } from "react-router-dom";

/** For people who lead a team: the team's forecast and their own, on one screen. */
export const ForecastTabs = () => (
  <nav className="seg" aria-label="Whose forecast">
    {([["/team-forecast", "My team"], ["/forecast", "My own deals"], ["/forecast-check", "Check"]] as const).map(([to, label]) => <NavLink key={to} to={to} className={({ isActive }) => (isActive ? "on" : undefined)}>{label}</NavLink>)}
  </nav>
);
