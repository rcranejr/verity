import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { dealRoad } from "@verity/core";
import { api, type CompanyHome, type DealRoom } from "../api";
import { today, type Promised } from "./Promises";

const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
/** The dated road from the first call to a signature. A date counts as agreed only when the buyer agreed it. */
export function Road({ room, home }: { room: DealRoom; home: CompanyHome }) {
  const { deal, calls } = room, p = useQuery({ queryKey: ["promises", "deal", deal.id], queryFn: () => api<Promised[]>(`/deals/${deal.id}/promises`) });
  const stops = dealRoad({ today: today(), closeDate: deal.close_date?.slice(0, 10) ?? null, closed: deal.is_closed ? (deal.is_won ? "won" : "lost") : null, steps: home.dates?.dealId === deal.id ? home.dates.steps : [],
    promises: (p.data ?? []).map((x) => ({ text: x.text, due: x.due, keptOn: x.keptOn, who: x.who, buyer: x.buyer })), talks: calls.map((c) => ({ text: c.title, date: c.occurred_at.slice(0, 10) })) });
  const open = stops.filter((s) => s.state === "open").length;
  return (
    <section className="card road" aria-label="The road to signing">
      <ol style={{ ["--n" as string]: stops.length }}>{stops.map((s, i) => <li key={i} className={s.state} aria-current={s.state === "today" ? "step" : undefined}><i aria-hidden="true" /><b>{s.state === "today" ? "Today" : s.signing && s.state === "late" ? "New date needed" : s.date ? day(s.date) : "No date"}</b>{s.state !== "today" && <span>{s.text}</span>}{s.note && <em>{s.signing && s.state === "late" ? `${day(s.date!)} has passed` : s.note}</em>}</li>)}</ol>
      {!deal.is_closed && deal.account_id && <Link className="btn link" to={`/accounts/${deal.account_id}/mutual-plan`}>{open ? "Agree the open dates with them" : "Change the shared dates"}</Link>}
    </section>
  );
}
