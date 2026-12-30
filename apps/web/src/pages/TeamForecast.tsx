import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, CATEGORY_LABELS, money, moneyK, type Numbers, type TeamForecast as TF, type TeamReport } from "../api";
import { CallDeals, CallTop } from "../components/CallTop";
import { ForecastTabs } from "../components/ForecastTabs";
import { Avatar, Bar, Icon, Pill, Skeleton, scoreColor } from "../components/ui";

const CHECKPOINTS = [1, 4, 8];
const ROLE_NAME: Record<string, string> = { manager: "Manager", vp: "VP", revops: "RevOps", admin: "Admin" };
const k = (n: number) => Math.round(n / 1000).toLocaleString("en-US");
const trio = (x: Numbers | null | undefined) => (x ? `${k(x.worst)} / ${k(x.commit)} / ${k(x.best)}` : "—");
const num = (v: string) => Number(v.replace(/[^0-9.]/g, "")) || 0;
const first = (name: string) => name.split(" ")[0];
const sum = (list: (Numbers | null | undefined)[]): Numbers =>
  list.reduce<Numbers>((a, x) => (x ? { worst: a.worst + x.worst, commit: a.commit + x.commit, best: a.best + x.best } : a), { worst: 0, commit: 0, best: 0 });

/** One row of the table at a given checkpoint: the call made then, and what the CRM and evidence said then. */
function atWeek(r: TeamReport, week: number, live: boolean) {
  const h = r.history.find((x) => x.week === week) ?? null;
  if (live) {
    const fallback = h ?? r.latestCall;
    return { call: fallback, evidence: r.evidence, crm: r.crm, submitted: !!h, usingWeek: h ? null : r.latestCall?.week ?? null };
  }
  return { call: h, evidence: h?.evidence ?? null, crm: h?.crm ?? null, submitted: !!h, usingWeek: null };
}

export function TeamForecast() {
  const [params, setParams] = useSearchParams();
  const managerId = params.get("managerId") ?? undefined;
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["team-forecast", managerId],
    queryFn: () => api<TF>(`/forecast/team${managerId ? `?managerId=${managerId}` : ""}`),
  });
  const [week, setWeek] = useState<number | null>(null);
  const [mine, setMine] = useState<Record<string, string>>({});
  const [worst, setWorst] = useState("");
  const [best, setBest] = useState("");
  const [note, setNote] = useState("");

  const t = q.data;
  useEffect(() => {
    if (!t) return;
    setWeek(t.checkpoint);
    setMine(Object.fromEntries(t.reports.map((r) => [r.user.id, String((r.call ?? r.latestCall)?.commit ?? 0)])));
  }, [t]);

  const submit = useMutation({
    mutationFn: () => api<{ checkpoint: number }>("/forecast/team-submissions", {
      method: "POST",
      body: JSON.stringify({ worst: num(worst), commit: myCommit, best: num(best), note: note || undefined,
        perRep: Object.fromEntries(Object.entries(mine).map(([id, v]) => [id, num(v)])) }),
    }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["team-forecast"] }),
  });

  const myCommit = useMemo(() => Object.values(mine).reduce((a, v) => a + num(v), 0), [mine]);

  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  if (!t || week === null) return <><Skeleton height={90} /><Skeleton height={360} /></>;

  const live = week === t.checkpoint, home = !managerId;
  const myAtWeek = t.myCalls.find((c) => c.week === week) ?? null;
  const editable = live && t.canSubmit;
  const rows = t.reports.map((r) => ({ r, ...atWeek(r, week, live) }));
  const repTotal = sum(rows.map((x) => x.call));
  const evTotal = live ? t.totals.evidence : sum(rows.map((x) => x.evidence));
  const crmTotal = live ? t.totals.crm : sum(rows.map((x) => x.crm));
  const missing = live ? rows.filter((x) => !x.submitted) : [];
  const call: Numbers | null = editable ? (worst && best ? { worst: num(worst), commit: myCommit, best: num(best) } : null) : myAtWeek;
  const orderOk = !editable || (num(worst) <= myCommit && myCommit <= num(best));
  const aboveTeam = editable ? myCommit - t.totals.teamCommitTotal : 0;
  const aboveEvidence = editable ? myCommit - t.totals.evidence.commit : 0;
  const needsNote = editable && (aboveTeam > 1 || aboveEvidence > t.noteThreshold);
  const err = submit.error as ApiError | null;
  const boss = t.rollsUpTo;
  const callTitle = boss ? `call to ${boss}` : "company call";

  // Leader tips, from the data: the most optimistic call against the evidence, and anyone who hasn't called yet.
  const tips: string[] = [];
  const gaps = rows.filter((x) => x.call && x.evidence).map((x) => ({ x, gap: x.call!.commit - x.evidence!.commit })).sort((a, b) => b.gap - a.gap);
  const top = gaps[0];
  if (top && top.gap > t.noteThreshold) {
    const n = first(top.x.r.user.name);
    const lean = (top.x.r.accuracy.bias ?? 0) > 0.1 ? `, and ${n} has run ${top.x.r.accuracy.label.split(" · ")[0]} over the last ${top.x.r.accuracy.quarters} quarters` : "";
    tips.push(`${n}'s call is ${moneyK(top.gap)} above the evidence${lean}. ${boss ? `Adjust it before ${first(boss)} does` : "Adjust it before you commit the number"}, then use your 1:1 to find out what ${n} knows that the record doesn't.`);
  }
  for (const m of missing) tips.push(`${first(m.r.user.name)} hasn't submitted week ${t.checkpoint} yet${m.usingWeek ? `; the roll-up uses their week ${m.usingWeek} call until they do` : ""}.`);
  const thin = [...t.reports].sort((a, b) => a.volume.score - b.volume.score)[0];
  if (thin && thin.volume.score < 40) tips.push(`${first(thin.user.name)} has the thinnest Volume on the team (${thin.volume.score}). The number is a pipeline problem before it's a forecast problem.`);

  return (
    <>
      <div className="callhead">
        <div>
          <div className="note">
            {t.isMe ? ROLE_NAME[t.manager.role] ?? "Manager" : home ? "Whole company" : <Link to="/team-forecast" onClick={() => setParams({})}>My team</Link>} · {t.manager.name}
          </div>
          <h1 className="what">{home ? "Forecast" : `${first(t.manager.name)}'s team`}</h1>
          {t.rollsUpTo && <div className="note" style={{ marginTop: 4 }}>Rolls up to {t.rollsUpTo}</div>}
        </div>
        {home && <ForecastTabs />}
      </div>

      <CallTop scope="team" managerId={managerId}>
        <div className="mlist">{home && <Link to="/coaching">Who needs coaching?</Link>}<Link to="/forecast-check">Check it deal by deal</Link>{t.isMe && <Link to="/forecast">My own deals</Link>}</div>
      </CallTop>
      <CallDeals scope="team" managerId={managerId} />

      <div className="callhead">
        <h2 className="big2">{t.isMe ? `My ${callTitle}` : `${first(t.manager.name)}'s ${callTitle}`}, week {week}</h2>
       <div className="seg" role="tablist" aria-label="Checkpoint">
          {CHECKPOINTS.map((w) => {
            const state = w === t.checkpoint ? (t.myCalls.some((c) => c.week === w) ? "submitted" : "open") : w < t.checkpoint ? "locked" : "not yet";
            return <button key={w} role="tab" aria-selected={week === w} disabled={w > t.checkpoint} onClick={() => setWeek(w)}>Week {w} · {state}</button>;
          })}
        </div>
      </div>
      {missing.length > 0 && <div className="note">Still to come: {missing.map((m) => m.r.user.name).join(", ")}. Their last call is used until then.</div>}

      <section className="card" style={{ padding: 8, overflowX: "auto" }}>
        <div className="card-head" style={{ padding: "12px 12px 0" }}>
          <h2>By {t.reports.some((r) => r.isManager) ? "team" : "rep"} · week {week}</h2>
          <span className="note">$K · worst / commit / best</span>
        </div>
        <table style={{ minWidth: 980 }}>
          <thead><tr>
            <th>{t.reports.some((r) => r.isManager) ? "Manager" : "Rep"}</th><th>Their call</th><th>Evidence</th><th style={{ textAlign: "right" }}>CRM commit</th>
            <th style={{ textAlign: "right" }}>Commit gap</th><th>Call accuracy</th><th style={{ textAlign: "right" }}>My commit</th><th>Status</th>
          </tr></thead>
          <tbody>
            {rows.map(({ r, call: c, evidence, crm, submitted, usingWeek }) => {
              const gap = c && evidence ? c.commit - evidence.commit : null;
              const myVal = editable ? null : myAtWeek?.perRep?.[r.user.id];
              return (
                <tr key={r.user.id}>
                  <td>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <Avatar name={r.user.name} />
                      <div>
                        {r.isManager ? <Link to={`/team-forecast?managerId=${r.user.id}`} style={{ fontWeight: 600, color: "var(--ink)" }}>{r.user.name}</Link> : <b>{r.user.name}</b>}
                        <div className="note">{r.isManager ? "Team call" : `Quota ${r.quota !== null ? moneyK(r.quota) : "not set"}`}</div>
                      </div>
                    </div>
                  </td>
                  <td style={{ fontVariantNumeric: "tabular-nums", color: usingWeek ? "var(--muted)" : undefined }}>
                    {trio(c)}{usingWeek && <div className="note">week {usingWeek} call</div>}
                  </td>
                  <td style={{ fontVariantNumeric: "tabular-nums" }}><b>{trio(evidence)}</b></td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{crm ? k(crm.commit) : "—"}</td>
                  <td style={{ textAlign: "right", fontWeight: 600, fontVariantNumeric: "tabular-nums", color: gap === null ? "var(--muted)" : gap > 150_000 ? "var(--red)" : gap > t.noteThreshold ? "var(--amber)" : "var(--green)" }}>
                    {gap === null ? "—" : `${gap >= 0 ? "+" : "−"}${k(Math.abs(gap))}`}
                  </td>
                  <td><span style={{ fontSize: 13, fontWeight: 600, color: (r.accuracy.bias ?? 0) > 0.1 ? "var(--red)" : (r.accuracy.bias ?? 0) < -0.1 ? "var(--amber)" : "var(--ink-2)" }}>{r.accuracy.label.split(" · ")[0]}</span>
                    {r.accuracy.quarters > 0 && <div className="note">{r.accuracy.quarters} quarters</div>}</td>
                  <td style={{ textAlign: "right" }}>
                    {editable ? (
                      <input aria-label={`My commit for ${r.user.name}`} inputMode="numeric" value={mine[r.user.id] ?? ""} style={{ width: 110, textAlign: "right" }}
                        onChange={(e) => setMine({ ...mine, [r.user.id]: e.target.value })} />
                    ) : <span style={{ fontVariantNumeric: "tabular-nums" }}>{myVal !== undefined && myVal !== null ? k(myVal) : "—"}</span>}
                  </td>
                  <td>{submitted ? <Pill kind="verified">Submitted</Pill> : live ? <Pill kind="at_risk">Not yet</Pill> : <Pill kind="missing">No call</Pill>}</td>
                </tr>
              );
            })}
            <tr style={{ background: "#f8fafc" }}>
              <td><b>Team total</b></td>
              <td style={{ fontVariantNumeric: "tabular-nums" }}><b>{trio(repTotal)}</b></td>
              <td style={{ fontVariantNumeric: "tabular-nums" }}><b>{trio(evTotal)}</b></td>
              <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}><b>{k(crmTotal.commit)}</b></td>
              <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 700 }}>{`${repTotal.commit - evTotal.commit >= 0 ? "+" : "−"}${k(Math.abs(repTotal.commit - evTotal.commit))}`}</td>
              <td></td>
              <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}><b>{editable ? k(myCommit) : myAtWeek ? k(myAtWeek.commit) : "—"}</b></td>
              <td></td>
            </tr>
          </tbody>
        </table>
      </section>

        <section className="card" >
          <div className="card-head">
            <h2>{editable ? "Send it" : "What was sent"}</h2>
            {myAtWeek && <Pill kind="verified">Locked</Pill>}
          </div>
          {editable ? (
            <>
              <div className="note" style={{ marginBottom: 14 }}>Your commit adds up from the "My commit" column. Set your worst and best case for the team.</div>
              <div className="row" style={{ alignItems: "flex-end", gap: 14 }}>
                <label className="field">Worst case ($)<input inputMode="numeric" value={worst} onChange={(e) => setWorst(e.target.value)} style={{ width: 150 }} /></label>
                <div className="field">Commit<div className="big" style={{ fontSize: 24 }}>{money(myCommit)}</div></div>
                <label className="field">Best case ($)<input inputMode="numeric" value={best} onChange={(e) => setBest(e.target.value)} style={{ width: 150 }} /></label>
              </div>
              {(aboveTeam > 1 || aboveEvidence > t.noteThreshold) && (
                <div className="note" style={{ marginTop: 12, color: "var(--amber)" }}>
                  {aboveTeam > 1 && <>You're {money(aboveTeam)} above your team's own commits. </>}
                  {aboveEvidence > t.noteThreshold && <>You're {money(aboveEvidence)} above the evidence. </>}
                  Say why{boss ? `; ${boss} will see it` : ""}.
                </div>
              )}
              {needsNote && <label className="field" style={{ marginTop: 10 }}>Why?<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Copperleaf's CFO confirmed budget to me directly" /></label>}
              {worst && best && !orderOk && <div className="error" style={{ marginTop: 12 }}>Worst case must be at or below commit, and commit at or below best case.</div>}
              <div style={{ marginTop: 14 }}>
                <button className="btn primary" disabled={!worst || !best || !orderOk || (needsNote && !note.trim()) || submit.isPending} onClick={() => submit.mutate()}>
                  <Icon name="check" />Submit week {t.checkpoint} team call
                </button>
              </div>
              {err && <div className="error" style={{ marginTop: 12 }}>{err.message}{err.problems ? `: ${err.problems.join(" ")}` : ""}</div>}
            </>
          ) : myAtWeek ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", gap: 24, fontVariantNumeric: "tabular-nums" }}>
                <span><span className="note">Worst</span><br />{money(myAtWeek.worst)}</span>
                <span><span className="note">Commit</span><br /><b>{money(myAtWeek.commit)}</b></span>
                <span><span className="note">Best</span><br />{money(myAtWeek.best)}</span>
              </div>
              {myAtWeek.note && <div className="quote">{myAtWeek.note}</div>}
            </div>
          ) : <div className="note">{live && !t.isMe ? `${first(t.manager.name)} hasn't submitted this week yet.` : "No team call was submitted at this checkpoint."}</div>}
          {submit.isSuccess && <div className="success" style={{ marginTop: 12 }}>Week {submit.data.checkpoint} team call submitted and locked.</div>}
        </section>


      <details className="card fold">
        <summary><h2>All the numbers</h2> <span className="note">Reps, evidence and CRM side by side, pipeline volume and tips</span></summary>
        <div className="foldin">
          <div className="note">Evidence here counts each open deal by how much of it is proven, so it can differ from the number at the top, which counts only deals whose buyer agreed how they&rsquo;ll sign.</div>
      <div className="grid4">
        <Tile label="Reps' roll-up" n={repTotal} sub={live && missing.length ? `${t.totals.submitted} of ${t.reports.length} submitted this week` : undefined} />
        <Tile label="Evidence" n={evTotal} color="var(--green)" />
        <Tile label="CRM" n={crmTotal} sub="By stage" />
        <Tile label={t.isMe ? "My call" : `${first(t.manager.name)}'s call`} n={call} dark
          sub={call ? (editable ? "Draft, not submitted" : undefined) : editable ? `Commit so far ${moneyK(myCommit)}. Add worst and best below.` : "Not submitted"} />
      </div>

        {tips.length > 0 && (
          <section className="card dark" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="lbl" style={{ color: "#7fa1c9" }}>Leader tip</div>
            {tips.slice(0, 3).map((tip) => <div key={tip} style={{ fontSize: 14, lineHeight: 1.55, color: "#e2e8f0" }}>{tip}</div>)}
            <Link to="/coaching" className="btn" style={{ alignSelf: "flex-start" }}>Open coaching</Link>
          </section>
        )}
      <section className="card">
        <div className="card-head">
          <h2>Volume: is there enough real pipeline behind each number?</h2>
          <span className="note">Pipeline vs. what's left to close (target 3x) · open deals vs. team median · deals with 2+ activities in {t.activityWindowDays} days</span>
        </div>
        <div className="grid4">
          {t.reports.map((r) => (
            <div key={r.user.id} style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 14, display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <b>{r.user.name}</b><span className="big" style={{ fontSize: 26, color: scoreColor(r.volume.score) }}>{r.volume.score}</span>
              </div>
              <Bar value={r.volume.score} color={scoreColor(r.volume.score)} />
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, fontSize: 13, fontVariantNumeric: "tabular-nums" }}>
                <span><span className="note">Coverage</span><br /><b>{r.volume.coverage !== null ? `${r.volume.coverage.toFixed(1)}x` : "—"}</b></span>
                <span><span className="note">Open deals</span><br /><b>{r.volume.openDealCount}</b></span>
                <span><span className="note">Activities</span><br /><b>{r.activities}</b></span>
              </div>
              <ul style={{ margin: 0, paddingLeft: 16, fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.5 }}>
                {r.volume.reasons.map((x) => <li key={x}>{x}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className="card" style={{ padding: 8, overflowX: "auto" }}>
        <div className="card-head" style={{ padding: "12px 12px 0" }}>
          <h2>Commits the evidence doesn't back</h2>
          <span className="note">Reps call these commit; the buyer evidence doesn't yet</span>
        </div>
        {t.atRisk.length === 0 ? <div className="empty">Every commit deal is backed by buyer evidence.</div> : (
          <table style={{ minWidth: 760 }}>
            <thead><tr><th>Deal</th><th>Rep</th><th style={{ textAlign: "right" }}>Amount</th><th>Proof score</th><th>Evidence says</th><th>CRM says</th><th style={{ textAlign: "right" }}>Activity ({t.activityWindowDays} days)</th></tr></thead>
            <tbody>{t.atRisk.map((d) => (
              <tr key={d.id}>
                <td><Link to={`/deals/${d.id}`} style={{ fontWeight: 600, color: "var(--ink)" }}>{d.name}</Link></td>
                <td>{d.ownerName}</td>
                <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{money(d.amount)}</td>
                <td><b style={{ color: scoreColor(d.truthScore) }}>{d.truthScore}</b></td>
                <td><Pill kind={d.evidenceCategory}>{CATEGORY_LABELS[d.evidenceCategory]}</Pill></td>
                <td><Pill kind={d.crmCategory}>{CATEGORY_LABELS[d.crmCategory]}</Pill></td>
                <td style={{ textAlign: "right", fontWeight: 600, color: d.recentActivities < 2 ? "var(--red)" : "var(--ink)" }}>{d.recentActivities}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>
        </div>
      </details>
    </>
  );
}

function Tile({ label, n, sub, color, dark }: { label: string; n: Numbers | null; sub?: string; color?: string; dark?: boolean }) {
  return (
    <div className={`card${dark ? " dark" : ""}`}>
      <div className="lbl" style={dark ? { color: "#7fa1c9" } : undefined}>{label}</div>
      <div className="big" style={{ color: dark ? "#fff" : color }}>{n ? moneyK(n.commit) : "—"}</div>
      <div className="note" style={dark ? { color: "#cbd5e1" } : undefined}>{n ? `Worst ${moneyK(n.worst)} · best ${moneyK(n.best)}` : ""}{sub ? <>{n ? <br /> : null}{sub}</> : null}</div>
    </div>
  );
}
