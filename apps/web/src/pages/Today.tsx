import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { projectRunway } from "@verity/core";
import { api, money, moneyK, type CrmUpdate, type MoveOutcome, type Runway, type TodayAction, type TodayData , type WaitingAsks } from "../api";
import { Icon, Skeleton } from "../components/ui";
import { TeamMomentum } from "../components/TeamMomentum";

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(" AM", "").replace(" PM", "");
const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Morning" : h < 17 ? "Afternoon" : "Evening"; };

/** How a field value reads in the review list. */
function show(u: CrmUpdate, v: string | null) {
  if (v === null || v === "") return "empty";
  if (u.field === "amount") return money(Number(v));
  if (u.field === "close_date") return new Date(`${v}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return v;
}

/** Quota dial: closed (white) plus evidence-backed (violet). */
function Dial({ quota, closed, backed }: { quota: number | null; closed: number; backed: number }) {
  const r = 70, c = 2 * Math.PI * r;
  const pct = quota ? Math.round(((closed + backed) / quota) * 100) : null;
  const len = (v: number) => (quota ? Math.min(v / quota, 1) * c : 0);
  return (
    <div className="dial">
      <svg width="168" height="168" viewBox="0 0 168 168" role="img" aria-label={pct === null ? "No quota set" : `${pct}% of quota: ${moneyK(closed)} closed and ${moneyK(backed)} backed by buyer evidence`}>
        <circle cx="84" cy="84" r={r} fill="none" stroke="#1e4976" strokeWidth="14" />
        <circle className="ring" cx="84" cy="84" r={r} fill="none" stroke="#afce53" strokeWidth="14" strokeLinecap="round" strokeDasharray={`${len(closed + backed)} ${c}`} transform="rotate(-90 84 84)" />
        <circle className="ring" cx="84" cy="84" r={r} fill="none" stroke="#fff" strokeWidth="14" strokeLinecap="round" strokeDasharray={`${len(closed)} ${c}`} transform="rotate(-90 84 84)" />
      </svg>
      <div className="dial-mid"><div className="dial-num">{pct === null ? "—" : `${pct}%`}</div><div className="dial-sub">{quota ? `of ${moneyK(quota)} quota` : "no quota yet"}</div></div>
    </div>
  );
}

function PaceRing({ value, goal }: { value: number; goal: number }) {
  const r = 42, c = 2 * Math.PI * r;
  const frac = goal ? Math.min(value / goal, 1) : 1;
  return (
    <div className="pace-ring">
      <svg width="104" height="104" viewBox="0 0 104 104" role="img" aria-label={`${value} of ${goal} first meetings this week`}>
        <circle cx="52" cy="52" r={r} fill="none" stroke="#f1f5f9" strokeWidth="12" />
        <circle className="ring" cx="52" cy="52" r={r} fill="none" stroke="var(--accent)" strokeWidth="12" strokeLinecap="round" strokeDasharray={`${frac * c} ${c}`} transform="rotate(-90 52 52)" />
      </svg>
      <div className="dial-mid"><div style={{ fontFamily: "var(--display)", fontSize: 24, fontWeight: 700 }}>{value}/{goal}</div><div className="note" style={{ fontSize: 11 }}>this week</div></div>
    </div>
  );
}

/** Next quarter's runway: the goal worked back from quota, the pace, a what-if slider and the Signal Sprint. */
function RunwayCard({ r, onClose }: { r: Runway; onClose?: () => void }) {
  const [m, setM] = useState(r.pace);
  const p = projectRunway(r, m);
  const backedPct = Math.min((r.backed / Math.max(r.needed, 1)) * 100, 100);
  const addPct = Math.min(((p.pipeline - r.backed) / Math.max(r.needed, 1)) * 100, 100 - backedPct);
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div className="card-head" style={{ marginBottom: 0 }}>
        <div><h2>{r.quarterLabel} runway</h2><div className="note">First meetings you book now mostly close in {r.quarterLabel}.</div></div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}><span className="pill commit">Target {r.targetCoverage}× · from your {Math.round(r.winRate * 100)}% win rate</span>{onClose && <button className="btn" onClick={onClose}>Hide</button>}</div>
      </div>
      <div className="grid4">
        <div className="tile"><div className="lbl">Needed</div><div className="big">{moneyK(r.needed)}</div><div className="note">{r.targetCoverage}× of {moneyK(r.nextQuota)}</div></div>
        <div className="tile"><div className="lbl">Evidence-backed now</div><div className="big">{moneyK(r.backed)}</div><div className="note">+{moneyK(r.unverified)} still to confirm, not counted</div></div>
        <div className="tile"><div className="lbl">To build</div><div className="big">{moneyK(r.toBuild)}</div><div className="note">in {r.weeksLeft} week{r.weeksLeft === 1 ? "" : "s"}</div></div>
        <div className="tile accent"><div className="lbl" style={{ color: "var(--accent)" }}>Your weekly goal</div><div className="big">{r.weeklyGoal} meetings</div><div className="note">≈{r.dealsPerWeek} deals a week at {moneyK(r.avgDeal)}</div></div>
      </div>
      <div className="row" style={{ alignItems: "stretch" }}>
        <div className="tile" style={{ flex: "0 1 280px", display: "flex", gap: 14, alignItems: "center" }}>
          <PaceRing value={r.meetingsThisWeek} goal={r.weeklyGoal} />
          <div className="note"><b style={{ color: "var(--ink)" }}>First meetings booked.</b> Weeks on pace: <b style={{ color: "var(--ink)" }}>{r.weeksOnPace}</b>. Monday starts fresh.</div>
        </div>
        <div className="tile" style={{ flex: "999 1 380px", minWidth: 0, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <label htmlFor="pace" style={{ fontWeight: 600, fontSize: 14 }}>If I book <span style={{ color: "var(--accent)" }}>{m}</span> first meetings a week</label>
            <span className="note">Your pace lately: {r.pace} a week</span>
          </div>
          <input id="pace" type="range" min={0} max={Math.max(12, r.weeklyGoal + 4)} value={m} onChange={(e) => setM(Number(e.target.value))} style={{ padding: 0, border: 0, accentColor: "var(--accent)" }} />
          <div className="bar" style={{ height: 16, position: "relative" }} aria-hidden="true">
            <div style={{ position: "absolute", left: 0, width: `${backedPct}%`, background: "var(--accent)" }} />
            <div style={{ position: "absolute", left: `${backedPct}%`, width: `${addPct}%`, background: "var(--teal)" }} />
          </div>
          <div style={{ fontSize: 15, fontWeight: 500, color: p.short ? "var(--red)" : "var(--green)" }}>
            {p.short
              ? `At ${m} a week, ${r.quarterLabel} starts at ${p.coverage}× coverage, ${moneyK(p.short)} short. ${p.extraMeetings} more first meeting${p.extraMeetings === 1 ? "" : "s"} a week closes it.`
              : `At ${m} a week, ${r.quarterLabel} starts at ${p.coverage}× coverage. On target, without counting a single unverified deal.`}
          </div>
        </div>
        <div className="tile" style={{ flex: "0 1 240px" }}>
          <div className="lbl">Activity that landed</div>
          <div className="big">{r.landedRate === null ? "—" : `${r.landedRate}%`}</div>
          <div className="note">{r.landed7d} of {r.touches7d} touches in 7 days became a conversation. Sends alone don't score.</div>
        </div>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", borderTop: "1px solid var(--line)", paddingTop: 14 }}>
        <div><b>Signal Sprint · 30 minutes</b><div className="note">Accounts with a reason to talk now, each with a drafted first line.</div></div>
        <Link to="/build-block" className="btn primary">Start a Signal Sprint</Link>
      </div>
    </section>
  );
}

/** One move at a time, with the exact ask and one-tap outcomes. Full screen on a phone. */
function FocusMode({ moves, onClose, onOutcome, busy }: { moves: TodayAction[]; onClose: () => void; onOutcome: (a: TodayAction, o: MoveOutcome) => void; busy: boolean }) {
  const open = moves.filter((a) => !a.done);
  const a = open[0];
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="focus" role="dialog" aria-modal="true" aria-label="Focus mode">
      <div className="focus-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div className="lbl">Focus mode · {a ? `move ${moves.length - open.length + 1} of ${moves.length}` : "done"}</div>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
        <div style={{ display: "flex", gap: 6 }} aria-hidden="true">
          {moves.map((x, i) => <div key={i} style={{ flex: 1, height: 6, borderRadius: 3, background: x.done === "answered" ? "var(--green)" : x.done === "new_risk" ? "var(--red)" : x.done ? "#94a3b8" : x === a ? "var(--accent)" : "var(--line)" }} />)}
        </div>
        {a ? (
          <>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--green)" }}>{a.worth ? `Worth +${moneyK(a.worth)} evidence-backed · ` : ""}{a.context}</div>
            <div style={{ fontFamily: "var(--display)", fontSize: 26, fontWeight: 600, lineHeight: 1.25 }}>{a.title}</div>
            {a.ask && <div className="tile"><div className="lbl">Ask</div><div style={{ fontSize: 17, lineHeight: 1.5, marginTop: 4 }}>&ldquo;{a.ask}&rdquo;</div></div>}
            <div className="note">{a.ask ? a.detail.split(" Ask: ")[0] : a.detail}</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="btn primary" disabled={busy} onClick={() => onOutcome(a, "answered")}>{a.questionKey ? "They answered" : "Done"}</button>
              <button className="btn" disabled={busy} onClick={() => onOutcome(a, "not_yet")}>Not yet</button>
              {a.dealId && <button className="btn" disabled={busy} onClick={() => onOutcome(a, "new_risk")}>New risk</button>}
              {!a.link.startsWith("#") && <Link to={a.link} className="btn" onClick={onClose}>{a.button}</Link>}
            </div>
          </>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontFamily: "var(--display)", fontSize: 28, fontWeight: 600 }}>Deck cleared.</div>
            <div className="note">Each answer counts as your claim until the buyer's own words confirm it, in a transcript or an email reply.</div>
          </div>
        )}
      </div>
    </div>
  );
}

const INBOX_TABS = ["crm", "asks", "proposals", "recaps", "take", "also", "wrap"] as const;
type InboxTab = (typeof INBOX_TABS)[number];
const INBOX_LABELS: Record<InboxTab, string> = { crm: "CRM updates", asks: "Asks waiting", proposals: "Proposals out", recaps: "Recaps", take: "What would it take?", also: "Also today", wrap: "Wrap-up" };

export function Today() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["today"], queryFn: () => api<TodayData>(`/today?tz=${encodeURIComponent(tz)}`) });
  const pm = useQuery({ queryKey: ["proposal-moves"], queryFn: () => api<{ proposalId: string; dealName: string; text: string }[]>("/proposals/moves") });
  const wa = useQuery({ queryKey: ["asks-waiting"], queryFn: () => api<WaitingAsks>("/asks/waiting") });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["today"] }); qc.invalidateQueries({ queryKey: ["forecast"] }); };
  const decide = useMutation({
    mutationFn: ({ ids, approve }: { ids: string[]; approve: boolean }) =>
      api(`/crm-updates/${approve ? "approve" : "reject"}`, { method: "POST", body: JSON.stringify({ ids }) }),
    onSuccess: refresh,
  });
  const outcome = useMutation({
    mutationFn: ({ a, o }: { a: TodayAction; o: MoveOutcome }) => api("/moves/outcome", { method: "POST", body: JSON.stringify({
      dealId: a.dealId, actionKind: a.kind, questionKey: a.questionKey, outcome: o, worth: a.worth }) }),
    onSuccess: refresh,
  });
  const debrief = useMutation({
    mutationFn: ({ id, o, key }: { id: string; o: "yes" | "not_yet" | "new_risk"; key: string | null }) =>
      api(`/meetings/${id}/debrief`, { method: "POST", body: JSON.stringify({ outcome: o, questionKey: key }) }),
    onSuccess: refresh,
  });
  const [focus, setFocus] = useState(false);
  const [takeId, setTakeId] = useState<string | null>(null);
  const [inboxTab, setInboxTab] = useState<InboxTab | null>(null);
  const [showRunway, setShowRunway] = useState(false);

  const { hash } = useLocation();
  useEffect(() => {
    if (!q.data || !hash) return;
    if (hash === "#crm-updates") setInboxTab("crm");
    setTimeout(() => document.getElementById(hash === "#crm-updates" ? "inbox" : hash.slice(1))?.scrollIntoView({ behavior: "smooth" }), 0);
  }, [q.data, hash]);
  const moves = useMemo(() => q.data?.actions ?? [], [q.data]);

  if (q.isLoading) return <><Skeleton height={200} /><Skeleton height={160} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const t = q.data;
  const m = t.momentum;
  const first = t.name.split(" ")[0];
  const done = moves.filter((a) => a.done).length;
  const inboxCounts: Record<InboxTab, number> = { crm: t.crmUpdates.length, asks: (wa.data?.asks.length ?? 0), proposals: (pm.data?.length ?? 0), recaps: t.followUps.length, take: m.take.length, also: t.alsoToday.length, wrap: 1 };
  // The first tab with something in it, unless the person picked one.
  const tab: InboxTab = inboxTab ?? INBOX_TABS.find((k) => k !== "wrap" && inboxCounts[k] > 0) ?? "wrap";
  const jump = (link: string) => {
    if (link === "#crm-updates") setInboxTab("crm");
    setTimeout(() => document.getElementById(link === "#crm-updates" ? "inbox" : link.slice(1))?.scrollIntoView({ behavior: "smooth" }), 0);
  };
  const potential = moves.filter((a) => !a.done).reduce((s, a) => s + a.worth, 0);
  const headline = moves.length === 0 ? `${greeting()}, ${first}. Nothing urgent today.`
    : done === moves.length ? `All ${moves.length} moves done, ${first}. That's a day that shows up in the number.`
    : done === 0 ? `${greeting()}, ${first}. ${moves.length === 1 ? "One move" : `${moves.length} moves`}${potential ? ` put ${moneyK(potential)} of evidence behind your number` : " move your number"} today.`
    : `${moves.length - done} move${moves.length - done === 1 ? "" : "s"} left. ${m.movedToday ? `You've put ${moneyK(m.movedToday)} of evidence behind your number.` : "Keep going."}`;
  const take = m.take.find((x) => x.dealId === takeId) ?? null;

  return (
    <>
      <section className="hero">
        <Dial quota={m.dial.quota} closed={m.dial.closedWon} backed={m.dial.evidenceBacked} />
        <div style={{ flex: "1 1 320px", minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="hero-sub">{t.dateLabel}</div>
          <h1 style={{ color: "#fff", lineHeight: 1.2 }}>{headline}</h1>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 18, fontSize: 14, color: "#cbd5e1" }}>
            <span><b style={{ color: "#fff" }}>{moneyK(m.dial.closedWon)}</b> closed</span>
            <span><b style={{ color: "#7fa1c9" }}>{moneyK(m.dial.evidenceBacked)}</b> evidence-backed</span>
            {m.dial.toGo !== null && <span><b style={{ color: "#fff" }}>{moneyK(m.dial.toGo)}</b> to go</span>}
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            {moves.length > 0 && <button className="btn light" onClick={() => setFocus(true)}>Start focus mode</button>}
            <span className="hero-sub">{done} of {moves.length} moves done{m.movedToday ? ` · ${moneyK(m.movedToday)} moved today` : ""}</span>
          </div>
        </div>
        <div className="streak">
          <div className="lbl" style={{ color: "#cbd5e1" }}>Proof streak</div>
          <div><span style={{ fontFamily: "var(--display)", fontSize: 34, fontWeight: 700 }}>{m.streak.days}</span> <span style={{ color: "#cbd5e1" }}>day{m.streak.days === 1 ? "" : "s"}</span></div>
          <div style={{ display: "flex", gap: 6 }} aria-label={`Last 5 working days: a buyer confirmed something on ${m.streak.week.filter((d) => d.hit).length}`}>
            {m.streak.week.map((d) => (
              <div key={d.date} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                <div style={{ width: 26, height: 26, borderRadius: 8, background: d.hit ? "#afce53" : "transparent", border: `1px solid ${d.future ? "#1e4976" : "#2e5a8e"}` }} />
                <div style={{ fontSize: 11, color: "#cbd5e1" }}>{d.day}</div>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 12, color: "#cbd5e1", lineHeight: 1.5 }}>Days a buyer confirmed something in their own words. Logging calls doesn't count.</div>
        </div>
      </section>

      {moves.length > 0 && (
        <div className="grid3">
          {moves.map((a, i) => (
            <section key={i} className={`card move${a.done ? " done" : ""}`}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                <div className="lbl">{i + 1} · {a.context}</div>
                {a.worth > 0 && <span className="worth">{a.done === "answered" ? `+${moneyK(a.worth)} added` : `Worth +${moneyK(a.worth)}`}</span>}
              </div>
              <div style={{ fontSize: 17, fontWeight: 600, lineHeight: 1.35 }}>{a.title}</div>
              <div className="note" style={{ flex: 1 }}>{a.ask ? <>Ask: &ldquo;{a.ask}&rdquo;</> : a.detail}</div>
              {a.done ? (
                <div style={{ fontSize: 13, fontWeight: 600, color: a.done === "answered" ? "var(--green)" : "var(--muted)", display: "flex", gap: 6, alignItems: "center" }}>
                  <Icon name="check" size={16} />{a.done === "answered" ? "Logged as your claim. Counts fully once the buyer's words confirm it." : a.done === "new_risk" ? "Risk logged on the deal." : "Not yet. It stays on tomorrow's list."}
                </div>
              ) : (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {a.questionKey ? <button className="btn primary" disabled={outcome.isPending} onClick={() => outcome.mutate({ a, o: "answered" })}>They answered</button> : null}
                  {a.link.startsWith("#")
                    ? <button className={`btn${a.questionKey ? "" : " primary"}`} onClick={() => jump(a.link)}>{a.button}</button>
                    : <Link to={a.link} className={`btn${a.questionKey ? "" : " primary"}`}>{a.button}</Link>}
                </div>
              )}
            </section>
          ))}
        </div>
      )}
      {outcome.error && <div className="error">{(outcome.error as Error).message}</div>}

      {m.runway && (showRunway ? <RunwayCard r={m.runway} onClose={() => setShowRunway(false)} /> : (
        <section className="card" style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", padding: "14px 18px" }}>
          <div style={{ flex: "1 1 320px", fontSize: 14 }}>
            <b>{m.runway.meetingsThisWeek} of {m.runway.weeklyGoal}</b> first meetings this week toward {m.runway.quarterLabel}.{" "}
            <span className="note">{m.runway.meetingsThisWeek >= m.runway.weeklyGoal ? "On pace." : `${m.runway.weeklyGoal - m.runway.meetingsThisWeek} to go.`}</span>
          </div>
          <button className="btn" onClick={() => setShowRunway(true)}>See the runway</button>
          <Link to="/build-block" className="btn primary">Start a Signal Sprint</Link>
        </section>
      ))}

      <div className="row">
        <div className="col" style={{ flex: "2 1 520px", minWidth: 0 }}>
          <section className="card">
            <div className="card-head"><h2>Today's meetings</h2><span className="note">After a meeting, its card turns into a 3-tap debrief</span></div>
            {t.meetings.length === 0 ? <div className="empty">No meetings today.</div> : t.meetings.map((mt, i) => {
              const needsDebrief = mt.ended && mt.dealId && !mt.debrief;
              return (
                <div key={mt.id} className={needsDebrief ? "debrief" : undefined} style={{ display: "flex", flexDirection: "column", gap: 10, padding: needsDebrief ? 14 : "14px 0", borderTop: i && !needsDebrief ? "1px solid var(--line)" : undefined }}>
                  <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
                    <div style={{ width: 52, fontWeight: 700, fontVariantNumeric: "tabular-nums", paddingTop: 1 }}>{time(mt.at)}</div>
                    <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{mt.title}</div>
                      {mt.goal && <div className="note" style={{ marginTop: 2 }}><b style={{ color: "var(--ink-2)" }}>{mt.ended ? "Goal was:" : "Goal:"}</b> {mt.goal}</div>}
                    </div>
                    {mt.debrief ? <span className={`pill ${mt.debrief === "yes" ? "verified" : mt.debrief === "new_risk" ? "at_risk" : "missing"}`}>{mt.debrief === "yes" ? "Debriefed: answered" : mt.debrief === "new_risk" ? "Debriefed: new risk" : "Debriefed: not yet"}</span>
                      : needsDebrief ? <span className="pill claimed">Debrief</span>
                      : mt.dealId ? <Link to={`/meetings/${mt.id}`} className="btn">Brief</Link> : null}
                  </div>
                  {needsDebrief && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div style={{ fontWeight: 600, fontSize: 14 }}>{mt.debriefQuestion}</div>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button className="btn" disabled={debrief.isPending} onClick={() => debrief.mutate({ id: mt.id, o: "yes", key: mt.debriefKey })}>Yes, they answered</button>
                        <button className="btn" disabled={debrief.isPending} onClick={() => debrief.mutate({ id: mt.id, o: "not_yet", key: mt.debriefKey })}>Not yet</button>
                        <button className="btn" disabled={debrief.isPending} onClick={() => debrief.mutate({ id: mt.id, o: "new_risk", key: mt.debriefKey })}>A new risk came up</button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {debrief.error && <div className="error" style={{ marginTop: 10 }}>{(debrief.error as Error).message}</div>}
          </section>

        </div>

        <aside className="col" style={{ flex: "1 1 300px", minWidth: 0 }}>
          <TeamMomentum />

          <Link to="/forecast" className="note" style={{ color: "var(--accent)" }}>
            Week {t.quarter.checkpoint} forecast: {t.quarter.submitted ? "submitted" : "not submitted yet"} →
          </Link>
        </aside>
      </div>

      <section className="card" id="inbox" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="card-head" style={{ marginBottom: 0 }}>
          <h2>Inbox</h2>
          <span className="note">Everything else for today, one tab at a time</span>
        </div>
        <div className="seg" role="tablist" aria-label="Inbox" style={{ flexWrap: "wrap", alignSelf: "flex-start" }}>
          {INBOX_TABS.filter((k) => k === "wrap" || inboxCounts[k] > 0).map((k) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setInboxTab(k)}>
              {INBOX_LABELS[k]}{k !== "wrap" ? ` \u00b7 ${inboxCounts[k]}` : ""}
            </button>
          ))}
        </div>
        {tab === "crm" && <section className="card" id="crm-updates">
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
                <div className="note" style={{ marginBottom: 8 }}>Selverity filled these from your calls. Each one shows the line it came from. Approving changes the deal here and writes it back to your CRM.</div>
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
          </section>}
        {tab === "asks" &&
            <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="card-head" style={{ marginBottom: 0 }}><h2>Asks waiting on a reply</h2><span className="note">3 days or more</span></div>
              {wa.data!.asks.map((a) => (
                <div key={a.id} className="tile" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div className="lbl">{a.account} · {a.person ?? "buyer"} · {a.days} days</div>
                  <div style={{ fontSize: 14, lineHeight: 1.45 }}>{a.text}</div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button className="btn primary" style={{ padding: "5px 10px", fontSize: 13 }} onClick={() => { void navigator.clipboard?.writeText(a.nudge); }}>Copy the nudge</button>
                    <Link to={`/accounts/${a.accountId}/details?section=answers`} className="btn" style={{ padding: "5px 10px", fontSize: 13 }}>Log their answer</Link>
                  </div>
                </div>
              ))}
            </section>}
        {tab === "proposals" &&
            <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="card-head" style={{ marginBottom: 0 }}><h2>Proposals out</h2><Link to="/proposals" className="note">All proposals</Link></div>
              {pm.data!.map((m, i) => (
                <Link key={i} to={`/proposals/${m.proposalId}`} className="tile" style={{ color: "inherit", display: "block" }}>
                  <div className="lbl">{m.dealName}</div><div style={{ fontSize: 14, lineHeight: 1.45 }}>{m.text}</div>
                </Link>
              ))}
            </section>}
        {tab === "recaps" && <section className="card">
            <div className="card-head"><h2>Recap drafts</h2></div>
            {t.followUps.length === 0 ? <div className="note">No drafts waiting. Selverity drafts a recap after each call you import.</div> : t.followUps.map((f, i) => (
              <Link key={f.id} to={`/follow-ups/${f.id}`} style={{ display: "block", padding: "10px 0", borderTop: i ? "1px solid var(--line)" : undefined, color: "var(--ink)" }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{f.subject}</div>
                <div className="note">{f.dealName} · from {f.meetingTitle}</div>
              </Link>
            ))}
          </section>}
        {tab === "take" && <section className="card">
              <div className="card-head">
                <h2>What would it take?</h2>
                <select aria-label="Deal to count on" value={takeId ?? ""} onChange={(e) => setTakeId(e.target.value || null)}>
                  <option value="">Pick a deal to count on…</option>
                  {m.take.map((d) => <option key={d.dealId} value={d.dealId}>{d.name} · {moneyK(d.amount)}</option>)}
                </select>
              </div>
              {!take ? <div className="note">Pick a deal you want to count on. Selverity shows the buyer answers it still needs, and what each one adds.</div> : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {take.commitNeeds.length > 0 && <div style={{ fontSize: 14 }}>To count as <b>Commit</b>, the buyer has to confirm the close plan:</div>}
                  {[...take.commitNeeds, ...take.alsoOpen].map((n) => (
                    <div key={n.key} className="tile" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", padding: "10px 12px" }}>
                      <span className={`pill ${n.status}`}>{n.status === "at_risk" ? "At risk" : n.status === "claimed" ? "To confirm" : "Missing"}</span>
                      <span style={{ flex: "1 1 220px", fontSize: 14 }}>{n.label}{n.forCommit ? " · needed for Commit" : ""}</span>
                      <b style={{ fontSize: 14, color: "var(--green)" }}>+{moneyK(n.worth)}</b>
                    </div>
                  ))}
                  <Link to={`/deals/${take.dealId}`} className="note" style={{ color: "var(--accent)" }}>Open the deal room →</Link>
                </div>
              )}
            </section>}
        {tab === "also" && <section className="card">
              <div className="lbl" style={{ marginBottom: 6 }}>Also today</div>
              {t.alsoToday.map((a, i) => (
                <div key={i} style={{ padding: "8px 0", borderTop: i ? "1px solid var(--line)" : undefined }}>
                  {a.link.startsWith("#") ? <a href={a.link} style={{ fontSize: 14, fontWeight: 600 }}>{a.title}</a> : <Link to={a.link} style={{ fontSize: 14, fontWeight: 600 }}>{a.title}</Link>}
                  <div className="note">{a.context}</div>
                </div>
              ))}
            </section>}
        {tab === "wrap" && <><section className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <h2>End-of-day wrap</h2>
            <div style={{ fontSize: 14, lineHeight: 1.6 }}>
              <div><b style={{ color: "var(--green)" }}>Moved:</b> {m.wrap.moved ?? "nothing yet today"}</div>
              <div><b style={{ color: "var(--red)" }}>Slipped:</b> {m.wrap.slipped ?? "nothing gone quiet"}</div>
              <div><b>Tomorrow's first move:</b> {m.wrap.tomorrow ?? "you're clear"}</div>
            </div>
          </section>
<section className="card dark" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="lbl" style={{ color: "#7fa1c9" }}>Leader tip</div>
            <div style={{ fontSize: 15, lineHeight: 1.55 }}>{m.tip.tip}</div>
            <div style={{ fontSize: 12, color: "#94a3b8" }}>Why today: {m.tip.because}</div>
          </section></>}
      </section>

      {focus && <FocusMode moves={moves} busy={outcome.isPending} onClose={() => setFocus(false)} onOutcome={(a, o) => outcome.mutate({ a, o })} />}
    </>
  );
}
