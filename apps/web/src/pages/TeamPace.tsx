import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, moneyK, type TeamPaceData } from "../api";
import { Skeleton } from "../components/ui";

const PILL: Record<string, string> = { building: "verified", behind_week: "claimed", busy_not_landing: "claimed", living_off_quarter: "at_risk" };

/** Who's building next quarter and who's living off this one. */
export function TeamPace() {
  const q = useQuery({ queryKey: ["team-pace"], queryFn: () => api<TeamPaceData>("/team-pace") });
  if (q.isLoading) return <><Skeleton height={100} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const { team, reps, coach } = q.data;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">{q.data.manager}'s team · week of {new Date(q.data.weekOf).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" })}</div>
          <h1>Who's building {team.quarterLabel ?? "next quarter"}, and who's living off this one</h1>
        </div>
      </div>
      {reps.length === 0 ? <div className="card empty">No reps with a quota for {team.quarterLabel ?? "next quarter"} yet.</div> : (
        <>
          <div className="grid4">
            <div className="card"><div className="lbl">{team.quarterLabel} coverage</div><div className="big">{team.coverage}×</div><div className="note">evidence-backed, against {team.targetCoverage}× needed</div></div>
            <div className="card"><div className="lbl">Short of target</div><div className="big" style={{ color: team.short ? "var(--red)" : "var(--green)" }}>{moneyK(team.short)}</div><div className="note">on {moneyK(team.quota)} quota, {team.weeksLeft} weeks to build</div></div>
            <div className="card"><div className="lbl">First meetings this week</div><div className="big">{team.meetings} / {team.goal}</div><div className="note">{team.onPace} of {team.reps} reps on pace</div></div>
            <div className="card"><div className="lbl">Unverified pipeline</div><div className="big" style={{ color: "var(--muted)" }}>{moneyK(team.unverified)}</div><div className="note">not counted: no buyer-stated pain or booked next step</div></div>
          </div>
          <section className="card" style={{ padding: "8px 20px 12px", overflowX: "auto" }}>
            <table>
              <thead><tr><th>Rep</th><th style={{ width: "26%" }}>{team.quarterLabel} coverage</th><th>Meetings this week</th><th>Weeks on pace</th><th>Activity that landed</th><th>Read</th></tr></thead>
              <tbody>
                {reps.map((r) => {
                  const pct = Math.min(((r.runway.coverageNow ?? 0) / r.runway.targetCoverage) * 100, 100);
                  return (
                    <tr key={r.id}>
                      <td style={{ fontWeight: 600 }}>{r.name}</td>
                      <td>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}><b>{r.runway.coverageNow}×</b><span className="note">target {r.runway.targetCoverage}×</span></div>
                        <div className="bar" style={{ marginTop: 6 }}><div style={{ width: `${pct}%`, background: pct >= 90 ? "var(--green)" : pct >= 50 ? "var(--accent)" : "var(--red)" }} /></div>
                      </td>
                      <td style={{ fontWeight: 600 }}>{r.runway.weeklyGoal ? `${r.runway.meetingsThisWeek} / ${r.runway.weeklyGoal}` : `${r.runway.meetingsThisWeek} · already covered`}</td>
                      <td>{r.runway.weeksOnPace}</td>
                      <td>{r.runway.landedRate === null ? "—" : `${r.runway.landedRate}%`}</td>
                      <td><span className={`pill ${PILL[r.status]}`}>{r.label}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
          {coach.length > 0 && (
            <div className="grid3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
              {coach.map((c) => (
                <section key={c.repId} className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div className="lbl">Coach this week · {c.name.split(" ")[0]}</div>
                  <div style={{ fontSize: 16, fontWeight: 600, lineHeight: 1.45 }}>{c.headline}</div>
                  <div className="note">{c.detail}</div>
                  <div><Link to="/team-forecast" className="btn">Open team forecast</Link></div>
                </section>
              ))}
            </div>
          )}
          <div className="note">Targets come from each rep's own win rate over the last four quarters. Coverage counts only evidence-backed pipeline.</div>
        </>
      )}
    </>
  );
}
