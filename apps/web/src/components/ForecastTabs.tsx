import { NavLink } from "react-router-dom";

/** For people who lead a team: the number, the Monday review and coaching are one place. */
export const ForecastTabs = () => (
  <nav className="seg ftabs" aria-label="Forecast">
    {([["/team-forecast", "The number"], ["/monday", "Monday review"], ["/coaching", "Coaching"]] as const).map(([to, label]) => <NavLink key={to} to={to} className={({ isActive }) => (isActive ? "on" : undefined)}>{label}</NavLink>)}
  </nav>
);
