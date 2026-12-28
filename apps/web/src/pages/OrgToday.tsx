import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, moneyK } from "../api";
import { ConfirmedRevenue } from "../components/ConfirmedRevenue";
import { Skeleton } from "../components/ui";
import { TeamMomentum } from "../components/TeamMomentum";

type Org = {
  me: { name: string; role: string }; scope: "team" | "company"; period: "q" | "next";
  quarter: { label: string; daysLeft: number }; headline: string;
  number: { quota: number; won: number; call: number; backed: number; best: number; truth: number | null; open: number; openCount: number; gap: number };
  gates: { gate: number; name: string; count: number; amount: number; medianDays: number | null }[];
  pattern: { gate: string; count: number; amount: number } | null;
  coach: { repId: string; rep: string; deal: string; stake: number; title: string; why: string; ask: string }[];
  reps: { id: string; name: string; role: string; call: number; backed: number; truth: number | null; pace: { meetings: number; goal: number } | null; needs: string }[];
  others: { id: string; name: string; role: string; text: string }[];
  approvals: { proposalId: string; title: string; why: string }[];
  beyond: { seOpen: number; renewalsArr: number; renewalsN: number; expansionHanded: number };
  teams: { id: string; name: string; lead: string; quota: number; call: number; backed: number; coverage: number | null; truth: number | null }[];
  biggest: { id: string; name: string; owner: string; amount: number; truth: number; gate: string }[];
};

const greet = () => { const h = new Date().getHours(); return h < 12 ? "Morning" : h < 17 ? "Afternoon" : "Evening"; };

/** Today for leaders: managers see their team, VPs, RevOps and admins see the whole company. Same evidence rules as the rep's day. */
export function OrgToday() {
  const [period, setPeriod] = useState<"q" | "next">("q");
  const q = useQuery({ queryKey: ["home-org", period], queryFn: () => api<Org>(`/home/org?period=${period}`) });
  if (q.isLoading) return <><Skeleton height={160} /><Skeleton height={420} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const d = q.data;
  const n = d.number;
  const company = d.scope === "company";
  const max = Math.max(1, ...d.gates.map((g) => g.amount));
  const pct = (v: number) => (n.quota ? Math.round((v / n.quota) * 100) : null);
  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">{greet()}, {d.me.name.split(" ")[0]} · {company ? "the whole company" : "your team"} · {d.quarter.label}, {d.quarter.daysLeft} days left</div>
          <h1>{company ? "How the company is doing" : d.coach.length ? `${d.coach.length === 1 ? "One conversation" : `${d.coach.length} conversations`} to have today` : "Your team\u2019s calls match the evidence"}</h1>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <div className="seg" role="tablist" aria-label="Quarter">
            <button role="tab" aria-selected={period === "q"} onClick={() => setPeriod("q")}>This quarter</button>
            <button role="tab" aria-selected={period === "next"} onClick={() => setPeriod("next")}>Next quarter</button>
          </div>
          <Link to="/today/mine" className="btn">My own deals</Link>
          <Link to="/monday" className="btn primary">Monday review</Link>
        </div>
      </div>

      <ConfirmedRevenue scope="team" />

      <div className="row">
        <div className="col" style={{ flex: "2 1 520px" }}>
          {!company && (
            <div className="card">
              <div className="lbl">Coach today</div>
              <div className="note" style={{ marginBottom: 10 }}>The conversations that move the most money. Each comes with the question to ask.</div>
              {d.coach.length === 0 && <div className="empty">No coaching moments today. The team’s calls match the evidence.</div>}
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {d.coach.map((c) => (
                  <div key={c.repId} className="tile" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><span className="lbl">{c.rep}</span><span className="worth">{moneyK(c.stake)}</span></div>
                    <div style={{ fontWeight: 600 }}>{c.title}</div>
                    <div className="note">{c.why}</div>
                    <div className="quote">Ask: {c.ask}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {company && d.teams.length > 0 && (
            <div className="card">
              <div className="lbl" style={{ marginBottom: 8 }}>Teams</div>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
                <thead><tr style={{ textAlign: "left" }}><th>Team</th><th>Quota</th><th>Call</th><th>Evidence backs</th><th>Next quarter coverage</th><th>Proof</th></tr></thead>
                <tbody>
                  {d.teams.map((t) => (
                    <tr key={t.id} style={{ borderTop: "1px solid var(--line)" }}>
                      <td style={{ padding: "9px 0" }}><b>{t.name}</b></td>
                      <td>{t.quota ? moneyK(t.quota) : "—"}</td>
                      <td>{moneyK(t.call)}</td>
                      <td style={{ color: t.backed < t.call * 0.8 ? "#b91c1c" : "#0f766e", fontWeight: 600 }}>{moneyK(t.backed)}</td>
                      <td>{t.coverage === null ? "—" : `${t.coverage}×`}</td>
                      <td>{t.truth ?? "—"}{t.truth !== null ? "%" : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {company && d.biggest.length > 0 && (
            <div className="card">
              <div className="lbl" style={{ marginBottom: 8 }}>Biggest deals this quarter</div>
              {d.biggest.map((b) => (
                <Link key={b.id} to={`/deals/${b.id}`} style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 12, padding: "9px 0", borderBottom: "1px solid var(--line)", color: "inherit" }}>
                  <span><b>{b.name}</b><div className="note">{b.owner} · at {b.gate}</div></span>
                  <span className="note">Proof {b.truth}%</span>
                  <span style={{ fontWeight: 600 }}>{moneyK(b.amount)}</span>
                </Link>
              ))}
            </div>
          )}

          <div className="card">
            <div className="lbl" style={{ marginBottom: 8 }}>{company ? "Everyone who sells" : "The team"}</div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
              <thead><tr style={{ textAlign: "left" }}><th>Person</th><th>Call</th><th>Evidence</th><th>Meetings this week</th><th>Needs</th></tr></thead>
              <tbody>
                {d.reps.map((r) => (
                  <tr key={r.id} style={{ borderTop: "1px solid var(--line)" }}>
                    <td style={{ padding: "9px 0" }}><b>{r.name}</b><div className="note">{r.role}{r.truth !== null ? ` · open deals ${r.truth}% proof` : ""}</div></td>
                    <td>{moneyK(r.call)}</td>
                    <td style={{ color: r.backed < r.call * 0.8 ? "#b91c1c" : undefined, fontWeight: 600 }}>{moneyK(r.backed)}</td>
                    <td>{r.pace ? (r.pace.goal ? (r.pace.meetings >= r.pace.goal ? <>{r.pace.meetings} <span className="note">(goal {r.pace.goal}, met)</span></> : `${r.pace.meetings} of ${r.pace.goal}`) : <>{r.pace.meetings} <span className="note">(no goal set)</span></>) : "—"}</td>
                    <td className="note">{r.needs}</td>
                  </tr>
                ))}
                {d.others.map((o) => (
                  <tr key={o.id} style={{ borderTop: "1px solid var(--line)" }}>
                    <td style={{ padding: "9px 0" }}><b>{o.name}</b><div className="note">{o.role}</div></td>
                    <td colSpan={4} className="note">{o.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="col" style={{ flex: "1 1 280px" }}>
          <TeamMomentum limit={8} />
          <div className="card">
            <div className="lbl" style={{ marginBottom: 8 }}>Waiting on you</div>
            {d.approvals.length === 0 && <div className="note">Nothing to approve.</div>}
            {d.approvals.map((a) => (
              <Link key={a.proposalId} to={`/proposals/${a.proposalId}`} style={{ display: "block", padding: "9px 0", borderBottom: "1px solid var(--line)", color: "inherit" }}>
                <b>{a.title}</b><div className="note">{a.why}</div>
              </Link>
            ))}
          </div>
          <div className="card">
            <div className="lbl" style={{ marginBottom: 8 }}>Beyond new deals</div>
            <Line k="SE requests open" v={String(d.beyond.seOpen)} to="/se" />
            <Line k="Renewals in 90 days" v={`${moneyK(d.beyond.renewalsArr)} (${d.beyond.renewalsN})`} to="/csm" />
            <Line k="Expansion handed to reps" v={moneyK(d.beyond.expansionHanded)} to="/csm" />
          </div>
          <div className="card">
            <div className="lbl" style={{ marginBottom: 6 }}>Go deeper</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <Link to="/team-forecast" className="linkish">Team forecast</Link>
              <Link to="/csm" className="linkish">CSM Workbench</Link>
            </div>
            {company && <div className="note" style={{ marginTop: 10 }}>Forecast accuracy by quarter appears once a full quarter has closed in Selverity.</div>}
          </div>
        </div>
      </div>

      <details className="card fold">
        <summary><h2>Quota, the call and where deals are</h2> <span className="note">{moneyK(n.call)} called, {moneyK(n.won)} won{n.quota ? `, quota ${moneyK(n.quota)}` : ""}</span></summary>
        <div className="col" style={{ marginTop: 14 }}>
      <div className="hero" style={{ alignItems: "stretch" }}>
        <div style={{ flex: "1 1 260px", display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="hero-sub">{company ? "Company number" : "Team number"}{n.quota ? ` · quota ${moneyK(n.quota)}` : ""}</div>
          <Bar label="The call" value={n.call} of={n.quota || n.best} color="#7fa1c9" note={pct(n.call) !== null ? `${pct(n.call)}%` : ""} />
          <Bar label="Evidence backs" value={n.backed} of={n.quota || n.best} color="#c6de80" note={pct(n.backed) !== null ? `${pct(n.backed)}%` : ""} />
          <Bar label="Won so far" value={n.won} of={n.quota || n.best} color="#ffffff" note="" />
        </div>
        <div className="streak" style={{ flex: "1 1 220px" }}>
          <div className="hero-sub">The gap</div>
          <div style={{ fontFamily: "var(--display)", fontSize: 30, fontWeight: 700 }}>{moneyK(Math.max(0, n.gap))}</div>
          <div className="hero-sub">{n.gap > 0 ? "is in Commit without a buyer-confirmed close plan. That’s where to coach." : "Every Commit dollar has buyer evidence behind it."}</div>
          <div className="hero-sub">Average proof on open deals: <b style={{ color: "#fff" }}>{n.truth ?? "—"}{n.truth !== null ? "%" : ""}</b> across {n.openCount} deals</div>
        </div>
      </div>
          <div className="card">
            <div className="lbl">Where deals are</div>
            <div className="note" style={{ marginBottom: 10 }}>By the buyer step each open deal hasn&rsquo;t cleared yet, not the CRM stage.</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {d.gates.map((g) => (
                <div key={g.gate} style={{ display: "grid", gridTemplateColumns: "140px 1fr 150px", gap: 10, alignItems: "center", fontSize: 13 }}>
                  <span><b>{g.gate}. {g.name}</b></span>
                  <div className="bar"><div style={{ width: `${(g.amount / max) * 100}%`, background: "#0f2a4a" }} /></div>
                  <span className="note">{g.count} · {moneyK(g.amount)}{g.medianDays !== null ? ` · ${g.medianDays}d` : ""}</span>
                </div>
              ))}
            </div>
            {d.pattern && <div className="note" style={{ marginTop: 10 }}>Most money is waiting at <b>{d.pattern.gate}</b>: {d.pattern.count} deal{d.pattern.count === 1 ? "" : "s"}, {moneyK(d.pattern.amount)}.</div>}
          </div>
        </div>
      </details>
    </>
  );
}

function Bar({ label, value, of, color, note }: { label: string; value: number; of: number; color: string; note: string }) {
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}><span>{label}</span><b>{moneyK(value)} <span className="hero-sub">{note}</span></b></div>
      <div style={{ height: 8, background: "#1e4976", borderRadius: 4, overflow: "hidden", marginTop: 4 }}><div style={{ width: `${Math.min(100, (value / Math.max(1, of)) * 100)}%`, height: "100%", background: color }} /></div>
    </div>
  );
}

function Line({ k, v, to }: { k: string; v: string; to: string }) {
  return <Link to={to} style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid var(--line)", color: "inherit", fontSize: 14 }}><span>{k}</span><b>{v}</b></Link>;
}
