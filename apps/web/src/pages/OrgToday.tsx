import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { nextFriday } from "@verity/core";
import { api, moneyK } from "../api";
import { MyPromises, today } from "../components/Promises";
import { AllMoney, Clash, dealBars, DoneSteps, Ring, TopNumbers } from "../components/TodayParts";
import { ApartCard, useSide } from "../components/Side";
import { Avatar, Skeleton } from "../components/ui";
import { TeamMomentum } from "../components/TeamMomentum";

type Org = {
  me: { id: string; name: string; role: string }; scope: "team" | "company"; period: "q" | "next";
  quarter: { label: string; daysLeft: number }; headline: string;
  number: { quota: number; won: number; call: number; backed: number; best: number; truth: number | null; open: number; openCount: number; gap: number };
  /** Open deals by our sales stage. */ stageSteps: Org["buyerSteps"]; apart: { count: number; amount: number; deals: { id: string; name: string; amount: number; line: string }[] };
  buyerSteps: { gate: number; name: string; count: number; amount: number; medianDays: number | null; deals: { id: string; name: string; amount: number }[] }[];
  gates: { gate: number; name: string; count: number; amount: number; medianDays: number | null; deals: { id: string; name: string; amount: number }[] }[];
  pattern: { gate: string; count: number; amount: number } | null;
  coach: { repId: string; rep: string; dealId: string; deal: string; stake: number; headline: string; line: string; short: string; task: string; asked: { due: string; kept: boolean; answer: string | null } | null }[];
  reps: { id: string; name: string; role: string; call: number; backed: number; truth: number | null; pace: { meetings: number; goal: number } | null; needs: string; tag: string }[];
  others: { id: string; name: string; role: string; text: string }[];
  approvals: { proposalId: string; deal: string; owner: string; pct: number; title: string; why: string }[];
  beyond: { seOpen: number; renewalsArr: number; renewalsN: number; expansionHanded: number };
  teams: { id: string; name: string; lead: string; quota: number; call: number; backed: number; coverage: number | null; truth: number | null }[];
  biggest: { id: string; name: string; owner: string; amount: number; truth: number; gate: string }[];
};

const first = (n: string) => n.split(" ")[0]!;
const weekday = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "long" });
const TAG: Record<string, string> = { "Close plan": "at_risk", "Stuck deals": "claimed", "On track": "verified" };

/** Today for leaders: managers see their team, VPs, RevOps and admins see the whole company. One move first, then the money and the people. */
export function OrgToday() {
  const qc = useQueryClient(), side = useSide();
  const [period, setPeriod] = useState<"q" | "next">("q");
  const [skipped, setSkipped] = useState<string[]>([]);
  const q = useQuery({ queryKey: ["home-org", period], queryFn: () => api<Org>(`/home/org?period=${period}`) });
  // Asking puts it on the person's own Today, with a date. It's a promise, so it's checked in the Monday review too.
  const ask = useMutation({
    mutationFn: (c: Org["coach"][number]) => api("/promises", { method: "POST", body: JSON.stringify({ ownerId: c.repId, dealId: c.dealId, withId: q.data!.me.id, text: c.task.slice(0, 300), due: nextFriday(today()) }) }),
    onSuccess: () => Promise.all(["home-org", "promises"].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  });
  if (q.isLoading) return <><Skeleton height={120} /><Skeleton height={180} /><Skeleton height={260} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const d = q.data, n = d.number, company = d.scope === "company";
  const todo = d.coach.filter((c) => !c.asked).sort((a, b) => Number(skipped.includes(a.dealId)) - Number(skipped.includes(b.dealId)));
  const done = d.coach.filter((c) => c.asked), top = todo[0], stake = todo.reduce((a, c) => a + c.stake, 0);
  const people = company && d.teams.length > 1 ? d.teams.map((t) => ({ id: t.id, name: t.name, call: t.call, backed: t.backed, tag: null, note: "Nothing called yet" }))
    : d.reps.map((r) => ({ id: r.id, name: r.name, call: r.call, backed: r.backed, tag: r.tag, note: r.needs }));
  return (
    <>
      <AllMoney key={side} label={side === "ours" ? "Open money by stage" : "Open money by what buyers may be asking"} eyebrow={`${first(d.me.name)}, ${d.quarter.daysLeft} days left in ${d.quarter.label}. ${company ? "The whole company" : "Your team"}, ${side === "ours" ? "by stage" : "by what buyers may be asking"}`}
        title={`${moneyK(n.open)} closing ${period === "q" ? "this" : "next"} quarter across ${n.openCount} deal${n.openCount === 1 ? "" : "s"}`} bars={dealBars(side === "ours" ? d.stageSteps : d.buyerSteps)}><Clash {...d.apart} /></AllMoney>

      <div className="page-head">
        <div>
          <h2 className="big2">{stake ? `${moneyK(stake)} to move today` : d.approvals.length ? `${d.approvals.length} discount${d.approvals.length === 1 ? "" : "s"} to review` : done.length ? "Your moves are done" : "Every call matches the evidence"}</h2>
        </div>
        <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
          <DoneSteps done={done.length} of={d.coach.length + d.approvals.length} />
          <div className="seg" role="tablist" aria-label="Quarter">
            <button role="tab" aria-selected={period === "q"} onClick={() => setPeriod("q")}>This quarter</button>
            <button role="tab" aria-selected={period === "next"} onClick={() => setPeriod("next")}>Next</button>
          </div>
        </div>
      </div>

      {top && (
        <section className="t-first" aria-label="Do this first">
          <div className="who"><Avatar name={top.rep} size={60} /><div style={{ minWidth: 0 }}><div className="eyebrow">Do this first</div><h2>{top.headline}</h2><p>{top.line}</p></div></div>
          <div className="side">
            <div className="t-num">{moneyK(top.stake)}</div>
            <div className="acts">
              {todo.length > 1 && <button className="btn" onClick={() => setSkipped((s) => [...s.filter((x) => x !== top.dealId), top.dealId])}>Skip</button>}
              <Link className="btn" to={`/deals/${top.dealId}`}>Open deal</Link>
              <button className="btn light" disabled={ask.isPending} onClick={() => ask.mutate(top)}>Ask {first(top.rep)}</button>
            </div>
          </div>
        </section>
      )}
      {ask.error && <div className="error">{(ask.error as Error).message}</div>}

      {todo.length - 1 + d.approvals.length + done.length > 0 && (
        <div className="t-next">
          {todo.slice(1).map((c) => (
            <section key={c.dealId} className="card">
              <div className="head"><Avatar name={c.rep} size={44} /><div className="t-num">{moneyK(c.stake)}</div></div>
              <h3>{c.short}</h3>
              <div className="acts"><button className="btn primary" disabled={ask.isPending} onClick={() => ask.mutate(c)}>Ask {first(c.rep)}</button><Link className="btn" to={`/deals/${c.dealId}`}>Open deal</Link></div>
            </section>
          ))}
          {d.approvals.map((a) => (
            <section key={a.proposalId} className="card yes">
              <div className="head"><Avatar name={a.owner} size={44} /><div className="t-num">{a.pct}% off</div></div>
              <h3>{first(a.owner)} needs a yes for {a.deal}</h3>
              <div className="acts"><Link className="btn primary" to={`/proposals/${a.proposalId}`}>Review discount</Link></div>
            </section>
          ))}
          {done.map((c) => (
            <section key={c.dealId} className="card ok">
              <div className="head"><Avatar name={c.rep} size={44} /><div className="t-num">{moneyK(c.stake)}</div></div>
              <h3>{c.short}</h3>
              <div className="t-said">{c.asked!.answer ? <>{first(c.rep)}: &ldquo;{c.asked!.answer}&rdquo;</> : c.asked!.kept ? `${first(c.rep)} marked it done.` : c.asked!.due < today() ? `Asked. ${first(c.rep)}'s answer is late.` : `Asked. ${first(c.rep)} has until ${weekday(c.asked!.due)}.`}</div>
            </section>
          ))}
        </div>
      )}

      <TopNumbers scope="team" won={n.won} proven={n.backed} called={n.call} quota={n.quota} />
      <ApartCard {...d.apart} />
      <MyPromises owedOnly />

      {people.length > 0 && <div className="t-people">
        {people.slice(0, 12).map((p) => (
          <section key={p.id} className="card" aria-label={p.name}>
            <Ring pct={p.call ? (p.backed / p.call) * 100 : 0} size={76} stroke={7} track="#e2e8f0" color="#5b8c14" label={p.call ? `${Math.round((p.backed / p.call) * 100)}% of the call is proven` : "Nothing called yet"}><Avatar name={p.name} size={48} /></Ring>
            <b>{p.name}</b>
            <span className="note">{p.call ? `${moneyK(Math.min(p.backed, p.call))} of ${moneyK(p.call)} proven` : "Nothing called yet"}</span>
            {p.tag && <span className={`pill ${TAG[p.tag] ?? "commit"}`} title={p.note}>{p.tag}</span>}
          </section>
        ))}
      </div>}

      <details className="card fold">
        <summary><h2>All the numbers</h2> <span className="note">{company ? "Teams, deals and people" : "The team, buyer news and renewals"}</span></summary>
      <div className="row" style={{ marginTop: 16 }}>
        <div className="col" style={{ flex: "2 1 520px", minWidth: 0 }}>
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
            <div className="lbl" style={{ marginBottom: 8 }}>Beyond new deals</div>
            <Line k="SE requests open" v={String(d.beyond.seOpen)} to="/se" />
            <Line k="Renewals in 90 days" v={`${moneyK(d.beyond.renewalsArr)} (${d.beyond.renewalsN})`} to="/csm" />
            <Line k="Expansion handed to reps" v={moneyK(d.beyond.expansionHanded)} to="/csm" />
          </div>
          <div className="card">
            <div className="lbl" style={{ marginBottom: 6 }}>Go deeper</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <Link to="/monday" className="linkish">Monday review</Link>
              <Link to="/today/mine" className="linkish">My own deals</Link>
              <Link to="/team-forecast" className="linkish">Team forecast</Link>
              <Link to="/csm" className="linkish">CSM Workbench</Link>
            </div>
            {company && <div className="note" style={{ marginTop: 10 }}>Forecast accuracy by quarter appears once a full quarter has closed in Selverity.</div>}
          </div>
        </div>
      </div>
      </details>
    </>
  );
}

function Line({ k, v, to }: { k: string; v: string; to: string }) {
  return <Link to={to} style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid var(--line)", color: "inherit", fontSize: 14 }}><span>{k}</span><b>{v}</b></Link>;
}
