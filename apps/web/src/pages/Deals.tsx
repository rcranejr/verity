import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, CATEGORY_LABELS, moneyK, money, type DealSummary } from "../api";
import { Avatar, Bar, Pill, Skeleton, scoreColor, shortDate } from "../components/ui";

export function Deals() {
  const { data, error, isLoading } = useQuery({ queryKey: ["deals"], queryFn: () => api<DealSummary[]>("/deals") });
  const open = data?.filter((d) => !d.is_closed) ?? [];
  const pipeline = open.reduce((s, d) => s + d.amount, 0);
  const weighted = open.reduce((s, d) => s + d.amount * (d.truthScore / 100), 0);
  const avg = open.length ? Math.round(open.reduce((s, d) => s + d.truthScore, 0) / open.length) : 0;
  const weak = open.filter((d) => d.truthScore < 25);

  return (
    <>
      <div className="page-head"><div><div className="crumb">Deals you can see</div><h1>Deals</h1></div></div>
      {error && <div className="error">{(error as Error).message}</div>}
      {isLoading ? <Skeleton height={110} /> : (
        <div className="grid4">
          <div className="card"><div className="lbl">Open pipeline</div><div className="big">{moneyK(pipeline)}</div><div className="note">{open.length} open deals</div></div>
          <div className="card"><div className="lbl">Evidence-weighted</div><div className="big">{moneyK(weighted)}</div><div className="note">{pipeline ? Math.round((weighted / pipeline) * 100) : 0}% of pipeline is backed by buyers</div></div>
          <div className="card"><div className="lbl">Average truth score</div><div className="big" style={{ color: scoreColor(avg) }}>{avg}</div><Bar value={avg} /></div>
          <div className="card"><div className="lbl">Little or no evidence</div><div className="big" style={{ color: weak.length ? "var(--red)" : "var(--green)" }}>{weak.length}</div><div className="note">{moneyK(weak.reduce((s, d) => s + d.amount, 0))} scoring under 25</div></div>
        </div>
      )}
      <section className="card" style={{ padding: 8, overflowX: "auto" }}>
        {isLoading ? <Skeleton height={300} /> : (
          <table style={{ minWidth: 720 }}>
            <thead><tr><th>Deal</th><th>Owner</th><th style={{ textAlign: "right" }}>Amount</th><th>Stage</th><th>Close</th><th>Rep call</th><th style={{ width: 200 }}>Truth score</th></tr></thead>
            <tbody>
              {data?.map((d) => (
                <tr key={d.id}>
                  <td><Link to={`/deals/${d.id}`} style={{ fontWeight: 600, color: "var(--ink)" }}>{d.name}</Link></td>
                  <td><span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><Avatar name={d.owner_name} size={26} />{d.owner_name}</span></td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{money(d.amount)}</td>
                  <td style={{ textTransform: "capitalize" }}>{d.is_closed ? (d.is_won ? "Closed won" : "Closed lost") : d.stage.replace("_", " ")}</td>
                  <td>{shortDate(d.close_date)}</td>
                  <td>{!d.is_closed && d.rep_category ? <Pill kind={d.rep_category}>{CATEGORY_LABELS[d.rep_category]}</Pill> : <span className="note">—</span>}</td>
                  <td>{d.is_closed ? <span className="note">—</span> : (
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}><b style={{ width: 26, color: scoreColor(d.truthScore) }}>{d.truthScore}</b><div style={{ flex: 1 }}><Bar value={d.truthScore} /></div></div>
                  )}</td>
                </tr>
              ))}
              {data?.length === 0 && <tr><td colSpan={7} className="empty">No deals yet. They appear here once the CRM is connected.</td></tr>}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
