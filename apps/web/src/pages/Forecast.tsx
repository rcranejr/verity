import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, CATEGORY_LABELS, money, moneyK, type Category, type CurrentForecast, type Numbers, type Submission } from "../api";
import { ConfirmedRevenue } from "../components/ConfirmedRevenue";
import { ForecastTabs } from "../components/ForecastTabs";
import { Bar, Icon, Pill, Skeleton, scoreColor } from "../components/ui";

const ROWS = [
  ["worst", "Worst case", "Lands even if things go wrong"],
  ["commit", "Commit", "What you will be held to"],
  ["best", "Best case", "If everything breaks your way"],
] as const;
const CHECKPOINTS = [1, 4, 8];

const num = (v: string) => Number(v.replace(/[^0-9.]/g, "")) || 0;
const subNums = (s: Submission): Numbers => ({ worst: s.worst_case, commit: s.commit_amount, best: s.best_case });

export function Forecast({ leads }: { leads: boolean }) {
  const qc = useQueryClient();
  const f = useQuery({ queryKey: ["forecast"], queryFn: () => api<CurrentForecast>("/forecast/current") });
  const subs = useQuery({ queryKey: ["forecast-subs"], queryFn: () => api<Submission[]>("/forecast/submissions") });
  const [mine, setMine] = useState({ worst: "", commit: "", best: "" });
  const [note, setNote] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const submit = useMutation({
    mutationFn: () => api<{ checkpoint: number }>("/forecast/submissions", {
      method: "POST", body: JSON.stringify({ worst: num(mine.worst), commit: num(mine.commit), best: num(mine.best), note: note || undefined }),
    }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["forecast-subs"] }),
  });
  const setCategory = useMutation({
    mutationFn: ({ id, category }: { id: string; category: Category }) => api(`/deals/${id}/category`, { method: "PUT", body: JSON.stringify({ category }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["forecast"] }),
  });

  if (f.isLoading) return <><Skeleton height={90} /><Skeleton height={300} /></>;
  if (f.error || !f.data) return <div className="error">{(f.error as Error)?.message}</div>;
  const d = f.data;
  const week = picked ?? d.checkpoint;
  const live = week === d.checkpoint;
  const subAt = (w: number) => subs.data?.find((s) => s.checkpoint_week === w);
  const shown = subAt(week);
  const editable = live && !shown;
  const vals: Numbers = { worst: num(mine.worst), commit: num(mine.commit), best: num(mine.best) };
  const myNumbers: Numbers | null = shown ? subNums(shown) : editable ? vals : null;
  // A locked checkpoint shows the numbers as they stood when it was submitted; an open one shows them live.
  const crmAt = shown ? shown.crm_numbers : live ? d.crm : undefined;
  const evAt = shown ? shown.evidence_numbers : live ? d.evidence : undefined;
  const evMoved = live && shown ? d.evidence.commit - shown.evidence_numbers.commit : 0;
  const filled = Object.values(mine).every((v) => v.trim() !== "");
  const orderOk = vals.worst <= vals.commit && vals.commit <= vals.best;
  const needsNote = editable && vals.commit - d.evidence.commit > d.noteThreshold;
  const err = submit.error as ApiError | null;

  // Leader tips for the rep, from their own data.
  const tips: string[] = [];
  const submitted = (subs.data ?? []).slice().sort((a, b) => a.checkpoint_week - b.checkpoint_week);
  const unbacked = d.deals.filter((x) => x.repCategory === "commit" && x.evidenceCategory !== "commit" && x.evidenceCategory !== "closed").sort((a, b) => b.amount - a.amount);
  const firstSub = submitted[0];
  const evidenceNow = d.evidence.commit;
  const sameCall = submitted.length >= 2 && submitted.every((s) => s.commit_amount === firstSub!.commit_amount);
  if (sameCall && firstSub && Math.abs(evidenceNow - firstSub.evidence_numbers.commit) > d.noteThreshold / 5) {
    tips.push(`Your commit hasn't moved since week ${firstSub.checkpoint_week}, but your evidence has (${moneyK(firstSub.evidence_numbers.commit)} → ${moneyK(evidenceNow)}).${unbacked[0] ? ` Either ${unbacked[0].name} earns its Commit, or call it best case and protect your credibility.` : ""}`);
  } else if (unbacked[0]) {
    tips.push(`${unbacked[0].name} is in your commit, but the evidence says ${CATEGORY_LABELS[unbacked[0].evidenceCategory].toLowerCase()} (proof score ${unbacked[0].truthScore}). Get the buyer to confirm the close plan, or move it to best case.`);
  }
  if ((d.accuracy.bias ?? 0) > 0.1) tips.push(`Your final call has run ${d.accuracy.label.split(" · ")[0]} over the last ${d.accuracy.quarters} quarters. A straight call builds more credibility than a big one.`);
  if (d.volume.coverage !== null && d.volume.coverage < 1.5) tips.push(`Your open pipeline covers ${d.volume.coverage.toFixed(1)}x of what's left to close. Start building next quarter's pipeline now.`);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">
            FY{d.quarter.fiscalYear} · Q{d.quarter.quarter}{d.quota !== null && <> · quota {moneyK(d.quota)}</>} · closed {moneyK(d.closedWon)}
          </div>
          <h1>My forecast</h1>
          {d.rollsUpTo && <div className="note" style={{ marginTop: 4 }}>Rolls up to {d.rollsUpTo}'s team forecast</div>}
        </div>
        {leads && <ForecastTabs />}
      </div>

      <ConfirmedRevenue />

      <div className="grid3">
        {CHECKPOINTS.map((w) => {
          const s = subAt(w);
          const open = w === d.checkpoint && !s;
          const future = w > d.checkpoint;
          const selected = w === week;
          return (
            <button key={w} className="card" disabled={future} onClick={() => setPicked(w)} aria-pressed={selected}
              style={{ textAlign: "left", cursor: future ? "default" : "pointer", borderColor: selected ? "var(--accent)" : undefined, borderWidth: selected ? 2 : 1, opacity: future ? 0.6 : 1, display: "flex", flexDirection: "column", gap: 6, font: "inherit", color: "inherit" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
                <b>Week {w} checkpoint</b>
                {s ? <Pill kind="verified">Submitted</Pill> : open ? <Pill kind="commit">Open now</Pill> : future ? <Pill kind="missing">Not yet</Pill> : <Pill kind="at_risk">Missed</Pill>}
              </div>
              {s ? (
                <div style={{ display: "flex", gap: 16, fontSize: 14, fontVariantNumeric: "tabular-nums" }}>
                  <span><span className="note">Worst</span><br />{moneyK(s.worst_case)}</span>
                  <span><span className="note">Commit</span><br /><b>{moneyK(s.commit_amount)}</b></span>
                  <span><span className="note">Best</span><br />{moneyK(s.best_case)}</span>
                  <span><span className="note">Evidence</span><br />{moneyK(s.evidence_numbers.commit)}</span>
                </div>
              ) : <div className="note">{open ? "Enter your numbers below." : future ? "Opens later this quarter." : "No call was submitted."}</div>}
            </button>
          );
        })}
      </div>

      <div className="row">
        <section className="card" style={{ flex: "2 1 560px", minWidth: 0 }}>
          <div className="card-head">
            <h2>Week {week} {live && shown ? `· submitted${d.rollsUpTo ? ` to ${d.rollsUpTo.split(" ")[0]}` : ""}` : "forecast"}: me vs. the CRM vs. the evidence</h2>
            {editable ? <Pill kind="commit">Open</Pill> : <Pill kind="verified">Locked · read only</Pill>}
          </div>
          {!live && !shown ? <div className="empty">No call was submitted at this checkpoint.</div> : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ minWidth: 600 }}>
                <thead><tr><th></th><th>My call</th><th style={{ textAlign: "right" }}>CRM says</th><th style={{ textAlign: "right" }}>Evidence says</th><th style={{ textAlign: "right" }}>Me vs. evidence</th></tr></thead>
                <tbody>{ROWS.map(([k, label, hint]) => {
                  const value = myNumbers?.[k] ?? 0;
                  const has = !!shown || !!mine[k];
                  const gap = evAt ? value - evAt[k] : 0;
                  return (
                    <tr key={k}>
                      <td><b>{label}</b><div className="note">{hint}</div></td>
                      <td>{!editable ? <b style={{ fontVariantNumeric: "tabular-nums" }}>{money(value)}</b> : (
                        <label style={{ display: "flex", alignItems: "center", gap: 6 }}><span className="note">$</span><input aria-label={label} inputMode="numeric" value={mine[k]} onChange={(e) => setMine({ ...mine, [k]: e.target.value })} style={{ width: 140 }} /></label>
                      )}</td>
                      <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{crmAt ? money(crmAt[k]) : "—"}</td>
                      <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}><b>{evAt ? money(evAt[k]) : "—"}</b></td>
                      <td style={{ textAlign: "right", fontWeight: 600, fontVariantNumeric: "tabular-nums", color: !has ? "var(--muted)" : gap > d.noteThreshold ? "var(--red)" : gap < -d.noteThreshold ? "var(--amber)" : "var(--green)" }}>
                        {has && evAt ? `${gap >= 0 ? "+" : "−"}${money(Math.abs(gap))}` : "—"}
                      </td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          )}
          {shown && <div className="note" style={{ marginTop: 10 }}>CRM and evidence numbers as they stood when you submitted week {week}.</div>}
          {Math.abs(evMoved) >= 1000 && <div className="note" style={{ marginTop: 6, color: evMoved < 0 ? "var(--red)" : "var(--green)", fontWeight: 600 }}>
            Since you submitted, your evidence commit has {evMoved < 0 ? "dropped" : "risen"} {moneyK(Math.abs(evMoved))} to {moneyK(d.evidence.commit)}.
          </div>}
          {shown?.note && <div className="quote" style={{ marginTop: 12 }}>{shown.note}</div>}
          {editable && filled && !orderOk && <div className="error" style={{ marginTop: 12 }}>Worst case can't be above commit, and commit can't be above best case.</div>}
          {editable && (
            <div className="row" style={{ marginTop: 14, alignItems: "flex-end" }}>
              {needsNote && <label style={{ flex: "1 1 360px", display: "flex", flexDirection: "column", gap: 6, fontSize: 14, fontWeight: 600 }}>
                Why is your commit more than {money(d.noteThreshold)} above the evidence?
                <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. CFO verbally committed on the last call" />
              </label>}
              <button className="btn primary" disabled={!filled || !orderOk || (needsNote && !note.trim()) || submit.isPending} onClick={() => submit.mutate()}>
                <Icon name="check" />{!filled ? `Submit week ${d.checkpoint} call` : !orderOk ? "Fix the order to submit" : needsNote && !note.trim() ? "Explain the gap to submit" : `Submit week ${d.checkpoint} call`}
              </button>
            </div>
          )}
          {submit.isSuccess && <div className="success" style={{ marginTop: 12 }}>Week {submit.data.checkpoint} forecast submitted and locked.</div>}
          {err && <div className="error" style={{ marginTop: 12 }}>{err.message}{err.problems ? `: ${err.problems.join(" ")}` : ""}</div>}
          <div className="note" style={{ marginTop: 12 }}>CRM uses deal stage. Evidence uses each deal's proof score: worst = closed + buyer-confirmed close plans; commit adds every other deal weighted by its proof score; best counts deals scoring 50 or more in full.</div>
        </section>

        <aside className="col" style={{ flex: "1 1 320px", minWidth: 0 }}>
          <section className="card">
            <div className="card-head"><h2>How my commit moved</h2></div>
            <table>
              <thead><tr><th></th>{CHECKPOINTS.map((w) => <th key={w} style={{ textAlign: "right" }}>Wk {w}</th>)}</tr></thead>
              <tbody>
                {([["My call", (s?: Submission) => s?.commit_amount, editable && mine.commit ? vals.commit : undefined],
                  ["Evidence", (s?: Submission) => s?.evidence_numbers.commit, d.evidence.commit],
                  ["CRM", (s?: Submission) => s?.crm_numbers.commit, d.crm.commit]] as const).map(([label, pick, liveVal]) => (
                  <tr key={label}>
                    <td><b>{label}</b></td>
                    {CHECKPOINTS.map((w) => {
                      const v = pick(subAt(w)) ?? (w === d.checkpoint ? liveVal : undefined);
                      return <td key={w} style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: subAt(w) ? undefined : "var(--muted)" }}>{v !== undefined ? moneyK(v) : "—"}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="note" style={{ marginTop: 8 }}>Grey numbers are live and not yet locked.</div>
          </section>

          {tips.length > 0 && (
            <section className="card dark" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="lbl" style={{ color: "#7fa1c9" }}>Leader tip</div>
              {tips.slice(0, 2).map((tip) => <div key={tip} style={{ fontSize: 14, lineHeight: 1.55, color: "#e2e8f0" }}>{tip}</div>)}
            </section>
          )}

          <section className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div className="lbl">My Volume</div>
              <span className="big" style={{ fontSize: 26, color: scoreColor(d.volume.score) }}>{d.volume.score}</span>
            </div>
            <Bar value={d.volume.score} color={scoreColor(d.volume.score)} />
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, fontSize: 13, fontVariantNumeric: "tabular-nums" }}>
              <span><span className="note">Coverage</span><br /><b>{d.volume.coverage !== null ? `${d.volume.coverage.toFixed(1)}x` : "—"}</b></span>
              <span><span className="note">Open deals</span><br /><b>{d.volume.openDealCount}</b></span>
              <span><span className="note">Unbacked</span><br /><b style={{ color: d.volume.unbackedDeals ? "var(--red)" : undefined }}>{d.volume.unbackedDeals}</b></span>
            </div>
            <ul style={{ margin: 0, paddingLeft: 16, fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.5 }}>
              {d.volume.reasons.map((x) => <li key={x}>{x}</li>)}
            </ul>
            <div style={{ borderTop: "1px solid var(--line)", paddingTop: 8, fontSize: 13 }}>
              <span className="note">Call accuracy: </span>
              <b style={{ color: (d.accuracy.bias ?? 0) > 0.1 ? "var(--red)" : undefined }}>{d.accuracy.label}</b>
            </div>
          </section>
        </aside>
      </div>

      <section className="card" style={{ padding: 8, overflowX: "auto" }}>
        <div className="card-head" style={{ padding: "12px 12px 0" }}><h2>Deals in this forecast</h2><span className="note">Set your category for each open deal</span></div>
        <table style={{ minWidth: 860 }}>
          <thead><tr><th>Deal</th><th style={{ textAlign: "right" }}>Amount</th><th>Proof score</th><th>My category</th><th>CRM</th><th>Evidence</th><th style={{ textAlign: "right" }}>Activity ({d.activityWindowDays} days)</th></tr></thead>
          <tbody>{d.deals.map((x) => {
            const acts = d.recentActivities[x.id] ?? 0;
            return (
              <tr key={x.id}>
                <td><Link to={`/deals/${x.id}`} style={{ fontWeight: 600, color: "var(--ink)" }}>{x.name}</Link></td>
                <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{money(x.amount)}</td>
                <td>{x.isClosed ? <span className="note">—</span> : <b style={{ color: scoreColor(x.truthScore) }}>{x.truthScore}</b>}</td>
                <td>{x.isClosed ? <Pill kind={x.isWon ? "closed" : "omit"}>{x.isWon ? "Closed" : "Lost"}</Pill> : (
                  <select aria-label={`My category for ${x.name}`} value={x.repCategory ?? ""} disabled={!!subAt(d.checkpoint)}
                    onChange={(e) => setCategory.mutate({ id: x.id, category: e.target.value as Category })}>
                    <option value="" disabled>Choose…</option>
                    {(["commit", "best_case", "pipeline", "omit"] as Category[]).map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                  </select>
                )}</td>
                <td><Pill kind={x.crmCategory}>{CATEGORY_LABELS[x.crmCategory]}</Pill></td>
                <td><Pill kind={x.evidenceCategory === "commit" ? "commit-ev" : x.evidenceCategory}>{CATEGORY_LABELS[x.evidenceCategory]}</Pill>
                  {x.repCategory === "commit" && x.evidenceCategory !== "commit" && x.evidenceCategory !== "closed" && <span className="note" style={{ display: "block", marginTop: 4, color: "var(--red)" }}>You call it commit; the evidence doesn't yet</span>}
                </td>
                <td style={{ textAlign: "right", fontWeight: 600, color: !x.isClosed && acts < 2 ? "var(--red)" : "var(--ink)" }}>{x.isClosed ? <span className="note">—</span> : acts}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </section>
    </>
  );
}
