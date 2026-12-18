import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, money, type DealSummary } from "../api";
import { ScoreBadge } from "../components/ScoreBadge";

export function Deals() {
  const { data, error, isLoading } = useQuery({ queryKey: ["deals"], queryFn: () => api<DealSummary[]>("/deals") });
  return (
    <>
      <div><div className="crumb">Deals you can see</div><h1>Deals</h1></div>
      {error && <div className="error">{(error as Error).message}</div>}
      <section className="card" style={{ overflowX: "auto" }}>
        {isLoading ? <div className="note">Loading…</div> : (
          <table style={{ minWidth: 640 }}>
            <thead><tr><th>Deal</th><th>Owner</th><th>Amount</th><th>Stage</th><th>Close</th><th>Truth score</th></tr></thead>
            <tbody>
              {data?.map((d) => (
                <tr key={d.id}>
                  <td><Link to={`/deals/${d.id}`}><b>{d.name}</b></Link></td>
                  <td>{d.owner_name}</td>
                  <td>{money(d.amount)}</td>
                  <td style={{ textTransform: "capitalize" }}>{d.is_closed ? (d.is_won ? "Closed won" : "Closed lost") : d.stage.replace("_", " ")}</td>
                  <td>{d.close_date?.slice(0, 10) ?? "—"}</td>
                  <td>{d.is_closed ? "—" : <ScoreBadge score={d.truthScore} />}</td>
                </tr>
              ))}
              {data?.length === 0 && <tr><td colSpan={6} className="note">No deals yet. They appear here once the CRM is connected.</td></tr>}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
