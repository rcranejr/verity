import { useEffect } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, money, moneyK, type CrmUpdate, type TodayData } from "../api";
import { Bar, Icon, Skeleton } from "../components/ui";

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(" AM", "").replace(" PM", "");
const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Morning" : h < 17 ? "Afternoon" : "Evening"; };
const COUNT = ["Nothing", "One thing", "Two things", "Three things"];

/** How a field value reads in the review list. */
function show(u: CrmUpdate, v: string | null) {
  if (v === null || v === "") return "empty";
  if (u.field === "amount") return money(Number(v));
  if (u.field === "close_date") return new Date(`${v}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return v;
}

export function Today() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["today"], queryFn: () => api<TodayData>(`/today?tz=${encodeURIComponent(tz)}`) });
  const decide = useMutation({
    mutationFn: ({ ids, approve }: { ids: string[]; approve: boolean }) =>
      api(`/crm-updates/${approve ? "approve" : "reject"}`, { method: "POST", body: JSON.stringify({ ids }) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["today"] }); qc.invalidateQueries({ queryKey: ["forecast"] }); },
  });

  const { hash } = useLocation();
  useEffect(() => { if (q.data && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: "smooth" }); }, [q.data, hash]);

  if (q.isLoading) return <><Skeleton height={80} /><Skeleton height={200} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const t = q.data;
  const first = t.name.split(" ")[0];
  const n = t.actions.length;
  const quarterPct = t.quarter.quota ? Math.min(100, Math.round((t.quarter.closedWon / t.quarter.quota) * 100)) : 0;

  const runAction = (kind: string) => {
    if (kind === "crm_updates") document.getElementById("crm-updates")?.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">{t.dateLabel}</div>
          <h1>{greeting()}, {first}. {n ? `${COUNT[n]} move${n === 1 ? "s" : ""} your number today.` : "Nothing urgent today."}</h1>
        </div>
      </div>

      <div className="grid3">
        {t.actions.map((a, i) => (
          <section key={i} className="card" style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: `3px solid ${i === 0 ? "var(--accent)" : "var(--line)"}` }}>
            <div className="lbl">{i + 1} · {a.context}</div>
            <div style={{ fontSize: 17, fontWeight: 600, lineHeight: 1.35 }}>{a.title}</div>
            <div className="note" style={{ flex: 1 }}>{a.detail}</div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              {a.link.startsWith("#") ? (
                <button className={`btn${i === 0 ? " primary" : ""}`} onClick={() => runAction(a.kind)}>{a.button}</button>
              ) : <Link to={a.link} className={`btn${i === 0 ? " primary" : ""}`}>{a.button}</Link>}
              <span className="note" title="Why this ranked here" style={{ fontSize: 12 }}>{a.why}</span>
            </div>
          </section>
        ))}
      </div>

      {t.alsoToday.length > 0 && (
        <section className="card" style={{ padding: "12px 20px" }}>
          <div className="lbl" style={{ marginBottom: 6 }}>Also today</div>
          {t.alsoToday.map((a, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "8px 0", borderTop: i ? "1px solid var(--line)" : undefined, flexWrap: "wrap" }}>
              <span style={{ fontSize: 14 }}><b>{a.title}</b> <span className="note">· {a.context}</span></span>
              {a.link.startsWith("#") ? <button className="btn" onClick={() => runAction(a.kind)}>{a.button}</button> : <Link to={a.link} className="btn">{a.button}</Link>}
            </div>
          ))}
        </section>
      )}

      <div className="row">
        <div className="col" style={{ flex: "2 1 520px", minWidth: 0 }}>
          <section className="card">
            <div className="card-head"><h2>Today's meetings</h2><span className="note">From your CRM calendar</span></div>
            {t.meetings.length === 0 ? <div className="empty">No meetings today.</div> : t.meetings.map((m, i) => (
              <div key={m.id} style={{ display: "flex", gap: 16, alignItems: "flex-start", padding: "14px 0", borderTop: i ? "1px solid var(--line)" : undefined }}>
                <div style={{ width: 52, fontWeight: 700, fontVariantNumeric: "tabular-nums", paddingTop: 1 }}>{time(m.at)}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{m.title}</div>
                  {m.goal && <div className="note" style={{ marginTop: 2 }}><b style={{ color: "var(--ink-2)" }}>Goal:</b> {m.goal}{m.questionCount ? ` ${m.questionCount} question${m.questionCount === 1 ? "" : "s"} ready.` : ""}</div>}
                </div>
                {m.dealId && <Link to={`/meetings/${m.id}`} className="btn">Brief</Link>}
              </div>
            ))}
          </section>

          <section className="card" id="crm-updates">
            <div className="card-head">
              <h2>CRM updates to approve</h2>
              {t.crmUpdates.length > 0 && (
                <button className="btn primary" disabled={decide.isPending} onClick={() => decide.mutate({ ids: t.crmUpdates.map((u) => u.id), approve: true })}>
                  <Icon name="check" />Approve all {t.crmUpdates.length}
                </button>
              )}
            </div>
            {t.crmUpdates.length === 0 ? <div className="empty">Nothing to approve. Your CRM is up to date.</div> : (
              <>
                <div className="note" style={{ marginBottom: 8 }}>Verity filled these from your calls. Each one shows the line it came from. Approving changes the deal here and writes it back to your CRM.</div>
                {t.crmUpdates.map((u, i) => (
                  <div key={u.id} style={{ display: "flex", gap: 14, alignItems: "flex-start", padding: "12px 0", borderTop: i ? "1px solid var(--line)" : undefined, flexWrap: "wrap" }}>
                    <div style={{ flex: "1 1 300px", minWidth: 0 }}>
                      <div style={{ fontSize: 14 }}><b>{u.dealName}</b> · {u.fieldLabel}</div>
                      <div style={{ fontSize: 14, marginTop: 2 }}>
                        <span className="note" style={{ textDecoration: "line-through" }}>{show(u, u.current)}</span> → <b>{show(u, u.proposed)}</b>
                      </div>
                      <div className="quote" style={{ marginTop: 6, fontSize: 13 }}>&ldquo;{u.quote}&rdquo;{u.speaker && <span className="note"> · {u.speaker}</span>}</div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button className="btn" disabled={decide.isPending} onClick={() => decide.mutate({ ids: [u.id], approve: true })} aria-label={`Approve ${u.fieldLabel} for ${u.dealName}`}><Icon name="check" />Approve</button>
                      <button className="btn" disabled={decide.isPending} onClick={() => decide.mutate({ ids: [u.id], approve: false })} aria-label={`Reject ${u.fieldLabel} for ${u.dealName}`}>Reject</button>
                    </div>
                  </div>
                ))}
              </>
            )}
            {decide.error && <div className="error" style={{ marginTop: 10 }}>{(decide.error as Error).message}</div>}
          </section>
        </div>

        <aside className="col" style={{ flex: "1 1 300px", minWidth: 0 }}>
          <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h2>My quarter</h2>
            <div>
              <div className="lbl">Closed</div>
              <div className="big">{moneyK(t.quarter.closedWon)}{t.quarter.quota !== null && <span className="note" style={{ fontSize: 15 }}> of {moneyK(t.quarter.quota)}</span>}</div>
              {t.quarter.quota !== null && <Bar value={quarterPct} />}
            </div>
            <div>
              <div className="lbl">Evidence-backed pipeline</div>
              <div className="big" style={{ color: "var(--green)" }}>{moneyK(t.quarter.evidenceBacked)}</div>
            </div>
            <div>
              <div className="lbl">Coverage of what's left</div>
              <div className="big">{t.quarter.coverage !== null ? `${t.quarter.coverage.toFixed(1)}×` : "—"}</div>
            </div>
            <Link to="/forecast" className="note" style={{ color: "var(--accent)" }}>
              Week {t.quarter.checkpoint} forecast: {t.quarter.submitted ? "submitted" : "not submitted yet"} →
            </Link>
          </section>

          <section className="card">
            <div className="card-head"><h2>Recap drafts</h2></div>
            {t.followUps.length === 0 ? <div className="note">No drafts waiting. Verity drafts a recap after each call you import.</div> : t.followUps.map((f, i) => (
              <Link key={f.id} to={`/follow-ups/${f.id}`} style={{ display: "block", padding: "10px 0", borderTop: i ? "1px solid var(--line)" : undefined, color: "var(--ink)" }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{f.subject}</div>
                <div className="note">{f.dealName} · from {f.meetingTitle}</div>
              </Link>
            ))}
          </section>
        </aside>
      </div>
    </>
  );
}

