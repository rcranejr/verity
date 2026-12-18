import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, money, type AccountSummary } from "../api";
import { Avatar, Pill, Skeleton, scoreColor } from "../components/ui";

const STATUS: Record<AccountSummary["planStatus"], [string, string]> = { none: ["missing", "No plan"], draft: ["claimed", "Draft"], ready: ["verified", "Ready"] };

export function Accounts() {
  const { data, isLoading, error } = useQuery({ queryKey: ["accounts"], queryFn: () => api<AccountSummary[]>("/accounts") });
  return (
    <>
      <div className="page-head"><div><div className="crumb">Account Planning</div><h1>Accounts</h1></div></div>
      {error && <div className="error">{(error as Error).message}</div>}
      <section className="card" style={{ padding: 8, overflowX: "auto" }}>
        {isLoading ? <Skeleton height={240} /> : (
          <table style={{ minWidth: 760 }}>
            <thead><tr><th>Account</th><th>Owner</th><th style={{ textAlign: "right" }}>Open pipeline</th><th>Plan</th><th>Value</th><th>Vision</th><th>Readiness</th></tr></thead>
            <tbody>
              {data?.map((a) => (
                <tr key={a.id}>
                  <td><Link to={`/accounts/${a.id}`} style={{ fontWeight: 600, color: "var(--ink)" }}>{a.name}</Link><div className="note">{a.openDeals} open deal{a.openDeals === 1 ? "" : "s"}</div></td>
                  <td>{a.ownerName && <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><Avatar name={a.ownerName} size={26} />{a.ownerName}</span>}</td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{money(a.openAmount)}</td>
                  <td><Pill kind={STATUS[a.planStatus][0]}>{STATUS[a.planStatus][1]}</Pill></td>
                  <td>{a.value === null ? <span className="note">—</span> : <b style={{ color: scoreColor(a.value) }}>{a.value}</b>}</td>
                  <td>{a.vision === null ? <span className="note">—</span> : <b style={{ color: scoreColor(a.vision) }}>{a.vision}</b>}</td>
                  <td>{a.readiness === null ? <span className="note">—</span> : `${a.readiness}%`}</td>
                </tr>
              ))}
              {data?.length === 0 && <tr><td colSpan={7} className="empty">No accounts yet. They appear when the CRM is connected.</td></tr>}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
