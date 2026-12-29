import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { projectRunway } from "@verity/core";
import { api, money, moneyK, type CrmUpdate, type MoveOutcome, type Runway, type StepsHome, type TodayAction, type TodayData, type WaitingAsks } from "../api";
import { Avatar, Icon, Skeleton } from "../components/ui";
import { BuyerConfirmCard } from "../components/BuyerConfirm";
import { StopList } from "../components/Stops";
import { MyPromises } from "../components/Promises";
import { AllMoney, Clash, dealBars, DoneSteps, TopNumbers } from "../components/TodayParts";
import { ApartCard, ApartLine, useSide } from "../components/Side";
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


/** What each question comes down to, in a few words. The full question to ask is one line below it, or one click away. */
const SHORT: Record<string, string> = {
  why_change: "Hear the problem in their words", worth: "Get their number", decider: "Find out who signs", champion: "Find who's fighting for you",
  process: "Get their path to signing", criteria: "Learn what matters most to them", competition: "Ask who else they're looking at", why_now: "Ask why now",
};

/** What matters most to the person this move is for. */
function Chair({ b, dark }: { b: NonNullable<TodayAction["buyer"]>; dark?: boolean }) {
  const who = b.name?.split(" ")[0] ?? "The buyer";
  if (!b.matters) return null;
  return (
    <div className={`chair${dark ? " dark" : ""}`}>
      <div>{b.mattersConfirmed ? `What matters most to ${who}` : `What you heard matters to ${who}`}: <b>{b.matters}</b></div>
    </div>
  );
}

/** One move with a buyer: the question to ask, then what they said, then sending it back to them to confirm. The first one is the big one. */
function MoveCard({ a, big, onOutcome, onHold, busy }: { a: TodayAction; big: boolean; busy: boolean; onOutcome: (o: MoveOutcome, note?: string) => Promise<unknown>; /** Stay on screen while the answer goes to the buyer, though the list has moved on. */ onHold: (on: boolean) => void }) {
  const side = useSide();
  const [step, setStep] = useState<"ask" | "said" | "send" | "sent">("ask");
  const [said, setSaid] = useState("");
  const save = async () => { onHold(true); await onOutcome("answered", said.trim()); setStep("send"); };
  const deal = a.context.split(" · ")[0]!, title = (a.questionKey && SHORT[a.questionKey]) || a.title;
  const head = side === "buyer" && a.buyer?.question && step === "ask" && !a.done ? <>{a.buyer.name?.split(" ")[0] ?? "The buyer"} may be {a.buyer.changed ? "back to " : ""}asking &ldquo;{a.buyer.question}&rdquo;</> : title;
  const buttons = (
    <div className="acts">
      {a.questionKey && <button className={`btn ${big ? "light" : "primary"}`} disabled={busy} onClick={() => setStep("said")}>They answered</button>}
      {a.questionKey && <button className="btn" disabled={busy} onClick={() => void onOutcome("not_yet").catch(() => {})}>Not yet</button>}
      <Link to={a.link} className={`btn${a.questionKey ? "" : big ? " light" : " primary"}`}>{a.button}</Link>
    </div>
  );
  if (big && step === "ask" && !a.done) return (
    <section className="t-first" aria-label={a.context}>
      <div className="who"><Avatar name={deal} size={60} /><div style={{ minWidth: 0 }}><div className="eyebrow">Do this first · {deal}</div><h2>{head}</h2>{side === "buyer" && a.buyer && <Chair b={a.buyer} dark />}<ApartLine apart={a.apart} /><p>{a.ask ? <>Ask: &ldquo;{a.ask}&rdquo;</> : a.detail}</p></div></div>
      <div className="side"><div className="t-num">{moneyK(a.atStake)}</div>{buttons}</div>
    </section>
  );
  return (
    <section className={`card${a.done && step === "ask" ? " ok" : step === "send" ? " wide" : ""}`} aria-label={a.context}>
      <div className="head"><Avatar name={deal} size={44} /><div className="t-num">{moneyK(a.atStake)}</div></div>
      <div><div className="note">{deal}</div><h3>{head}</h3>{side === "buyer" && a.buyer && step === "ask" && !a.done && <Chair b={a.buyer} />}</div>
      {step === "ask" && !a.done && <ApartLine apart={a.apart} />}
      {step === "said" ? (
        <form style={{ display: "flex", flexDirection: "column", gap: 8 }} onSubmit={(e) => { e.preventDefault(); if (said.trim().length >= 3) void save().catch(() => {}); }}>
          <input autoFocus value={said} onChange={(e) => setSaid(e.target.value)} maxLength={500} aria-label="What did they say?" placeholder="What did they say? One line is fine." />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn primary" disabled={busy || said.trim().length < 3}>Save</button>
            <button type="button" className="btn" onClick={() => setStep("ask")}>Back</button>
          </div>
        </form>
      ) : step === "send" && a.dealId ? (
        <>
          <div className="note">Saved as &ldquo;To confirm&rdquo;. Send it to them, and their yes makes it count.</div>
          <BuyerConfirmCard only dealId={a.dealId} startWith={{ name: "", lines: [{ questionKey: a.questionKey, askId: null, statement: said.trim() }], emailIt: true }} onAnswered={() => {}} onSent={() => setStep("sent")} onCancel={() => onHold(false)} />
        </>
      ) : step === "sent" ? (
        <BuyerSent dealId={a.dealId!} />
      ) : a.done ? (
        <div className="t-said">{a.done === "answered" ? "Saved. It counts once the buyer confirms it." : a.done === "new_risk" ? "Risk logged on the deal." : "Not yet. It stays on tomorrow's list."}</div>
      ) : (
        <>
          {a.ask && <details><summary className="note" style={{ cursor: "pointer" }}>What to ask</summary><div style={{ fontSize: 14, lineHeight: 1.45, marginTop: 6 }}>&ldquo;{a.ask}&rdquo;</div></details>}
          {buttons}
        </>
      )}
    </section>
  );
}

const moveId = (a: TodayAction) => `${a.kind}|${a.dealId}|${a.questionKey}`;
const BuyerSent = ({ dealId }: { dealId: string }) => (
  <div className="note">Ready for the buyer. Their answer shows up on <Link to={`/deals/${dealId}`}>the deal</Link>, with the link if you want to send it yourself.</div>
);

export function Today() {
  const qc = useQueryClient(), side = useSide();
  const all = useQuery({ queryKey: ["home-steps"], queryFn: () => api<StepsHome>("/home/steps"), refetchOnMount: "always" }).data;
  const q = useQuery({ queryKey: ["today"], queryFn: () => api<TodayData>(`/today?tz=${encodeURIComponent(tz)}`) });
  const pm = useQuery({ queryKey: ["proposal-moves"], queryFn: () => api<{ proposalId: string; dealName: string; text: string }[]>("/proposals/moves") });
  const wa = useQuery({ queryKey: ["asks-waiting"], queryFn: () => api<WaitingAsks>("/asks/waiting") });
  const refresh = () => { for (const k of ["today", "forecast", "confirmed-revenue"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const decide = useMutation({
    mutationFn: ({ ids, approve }: { ids: string[]; approve: boolean }) =>
      api(`/crm-updates/${approve ? "approve" : "reject"}`, { method: "POST", body: JSON.stringify({ ids }) }),
    onSuccess: refresh,
  });
  const outcome = useMutation({
    mutationFn: ({ a, o, note }: { a: TodayAction; o: MoveOutcome; note?: string }) => api("/moves/outcome", { method: "POST", body: JSON.stringify({
      dealId: a.dealId, actionKind: a.kind, questionKey: a.questionKey, outcome: o, worth: a.worth, note }) }),
    onSuccess: refresh,
  });
  const debrief = useMutation({
    mutationFn: ({ id, o, key }: { id: string; o: "yes" | "not_yet" | "new_risk"; key: string | null }) =>
      api(`/meetings/${id}/debrief`, { method: "POST", body: JSON.stringify({ outcome: o, questionKey: key }) }),
    onSuccess: refresh,
  });
  const [held, setHeld] = useState<{ a: TodayAction; i: number } | null>(null);
  const { hash } = useLocation();
  useEffect(() => { if (q.data && hash) setTimeout(() => document.getElementById("paperwork")?.scrollIntoView({ behavior: "smooth" }), 0); }, [q.data, hash]);

  if (q.isLoading) return <><Skeleton height={130} /><Skeleton height={160} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const t = q.data, m = t.momentum, moves = [...t.actions];
  if (held && !moves.some((a) => moveId(a) === moveId(held.a))) moves.splice(held.i, moves.length > 2 ? 1 : 0, held.a);
  const left = moves.filter((a) => !a.done).length;
  const asks = wa.data?.asks ?? [], proposals = pm.data ?? [];
  // The first move that's still to do is the big one, and it keeps its place while its answer goes to the buyer.
  const big = held ? held.a : moves.find((a) => !a.done), stake = moves.filter((a) => !a.done).reduce((x, a) => x + a.atStake, 0);
  // Earlier meetings with nothing left to do are only a count.
  const live = t.meetings.filter((mt) => !mt.ended || (mt.dealId && !mt.debrief)), past = t.meetings.length - live.length;
  const small = { padding: "5px 10px", fontSize: 13 };
  const paper = [
        ...t.alsoToday.map((a, i) => <Paper key={`a${i}`} kind={a.context} text={a.title}>{a.link.startsWith("#") ? null : <Link to={a.link} className="btn" style={small}>{a.button}</Link>}</Paper>),
        ...t.crmUpdates.map((u) => (
          <Paper key={u.id} kind={`CRM · ${u.dealName}`} text={<>{u.fieldLabel}: <span className="note" style={{ textDecoration: "line-through" }}>{show(u, u.current)}</span> to <b>{show(u, u.proposed)}</b></>} from={<>&ldquo;{u.quote}&rdquo;{u.speaker && ` ${u.speaker}`}</>}>
            <button className="btn" style={small} disabled={decide.isPending} onClick={() => decide.mutate({ ids: [u.id], approve: true })} aria-label={`Approve ${u.fieldLabel} for ${u.dealName}`}>Approve</button>
            <button className="btn" style={small} disabled={decide.isPending} onClick={() => decide.mutate({ ids: [u.id], approve: false })} aria-label={`Reject ${u.fieldLabel} for ${u.dealName}`}>Reject</button>
          </Paper>
        )),
        ...t.followUps.map((f) => <Paper key={f.id} kind={`Recap · ${f.dealName}`} text={f.subject}><Link to={`/follow-ups/${f.id}`} className="btn" style={small}>Review draft</Link></Paper>),
        ...asks.map((a) => (
          <Paper key={a.id} kind={`Waiting ${a.days} days · ${a.account}`} text={a.text} from={a.person}>
            <button className="btn" style={small} onClick={() => { void navigator.clipboard?.writeText(a.nudge); }}>Copy a nudge</button>
            <Link to={`/accounts/${a.accountId}/details?section=answers`} className="btn" style={small}>Log their answer</Link>
          </Paper>
        )),
        ...proposals.map((p, i) => <Paper key={`p${i}`} kind={`Proposal · ${p.dealName}`} text={p.text}><Link to={`/proposals/${p.proposalId}`} className="btn" style={small}>Open</Link></Paper>),
  ];

  return (
    <>
      {all ? <AllMoney key={side} label={side === "ours" ? "Your open money by stage" : "Your open money by what buyers may be asking"} eyebrow={`${greeting()}, ${t.name.split(" ")[0]}. ${t.dateLabel}`} title={all.count ? `${moneyK(all.open)} open across ${all.count} deal${all.count === 1 ? "" : "s"}` : "No open deals yet"} bars={dealBars(side === "ours" ? all.stageSteps : all.buyerSteps)}><Clash {...all.apart} /></AllMoney> : <Skeleton height={240} />}

      <div className="page-head"><div>
        <h2 className="big2">{stake ? `${moneyK(stake)} to move today` : moves.length ? "Your moves are done" : "No buyer moves today"}</h2>
      </div><DoneSteps done={moves.length - left} of={moves.length} /></div>

      {moves.length > 0 && <div className="t-moves">
        {[...moves].sort((a, b) => Number(b === big) - Number(a === big)).map((a) => <MoveCard key={moveId(a)} a={a} big={a === big} onHold={(on) => setHeld(on ? { a, i: moves.indexOf(a) } : null)} busy={outcome.isPending} onOutcome={(o, note) => outcome.mutateAsync({ a, o, note })} />)}
      </div>}
      {outcome.error && <div className="error">{(outcome.error as Error).message}</div>}

      <TopNumbers scope="mine" won={t.quarter.closedWon} proven={t.quarter.closedWon + t.quarter.evidenceBacked} called={t.quarter.called} quota={t.quarter.quota ?? 0} />
      {all && <ApartCard {...all.apart} />}
      <MyPromises />

      <section className="card">
        <div className="card-head"><h2>Today's meetings</h2>{past > 0 && <span className="note">{past} earlier {past === 1 ? "one" : "ones"} done</span>}</div>
        {live.length === 0 ? <div className="empty">{past ? "No more meetings today." : "No meetings today."}</div> : live.map((mt, i) => {
          const needsDebrief = mt.ended && mt.dealId && !mt.debrief;
          return (
            <div key={mt.id} className={needsDebrief ? "debrief" : undefined} style={{ display: "flex", flexDirection: "column", gap: 10, padding: needsDebrief ? 14 : "14px 0", borderTop: i && !needsDebrief ? "1px solid var(--line)" : undefined }}>
              <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
                <div style={{ width: 52, fontWeight: 700, fontVariantNumeric: "tabular-nums", paddingTop: 1 }}>{time(mt.at)}</div>
                <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{mt.title}</div>
                  {mt.goal && !mt.ended && <div className="note" style={{ marginTop: 2 }}>{mt.goal.replace(/^New deal\. /, "")}</div>}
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

      <StopList />

      {paper.length > 0 && <details className="card fold" id="paperwork" open={hash ? true : undefined}>
        <summary><h2>Paperwork</h2> <span className="note">{paper.length} to look at</span>
          {t.crmUpdates.length > 1 && <button className="btn primary" style={{ float: "right" }} disabled={decide.isPending} onClick={(e) => { e.preventDefault(); decide.mutate({ ids: t.crmUpdates.map((u) => u.id), approve: true }); }}><Icon name="check" />Approve {t.crmUpdates.length} updates</button>}
        </summary>
        <div style={{ marginTop: 16 }}>{paper}</div>
      </details>}
      {decide.error && <div className="error">{(decide.error as Error).message}</div>}

      <details className="card fold">
        <summary><h2>Next quarter, your streak and the team</h2></summary>
        <div className="col" style={{ marginTop: 14 }}>
          {m.runway && <RunwayCard r={m.runway} />}
          <div className="row">
            <section className="tile" style={{ flex: "1 1 260px", display: "flex", flexDirection: "column", gap: 6 }}>
              <div className="lbl">Proof streak</div>
              <div className="big">{m.streak.days} day{m.streak.days === 1 ? "" : "s"}</div>
              <div className="note">Working days in a row when a buyer confirmed something in their own words.</div>
            </section>
            <section className="tile" style={{ flex: "2 1 320px", display: "flex", flexDirection: "column", gap: 6 }}>
              <div className="lbl">Leader tip</div>
              <div style={{ fontSize: 15, lineHeight: 1.5 }}>{m.tip.tip}</div>
              <div className="note">Why today: {m.tip.because}</div>
            </section>
          </div>
          <TeamMomentum />
        </div>
      </details>
    </>
  );
}

/** One line of paperwork: what it is, and what to do with it. */
function Paper({ kind, text, from, children }: { kind: string; text: React.ReactNode; from?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="paper">
      <div style={{ flex: "1 1 320px", minWidth: 0 }}>
        <div className="lbl">{kind}</div>
        <div style={{ fontSize: 14, lineHeight: 1.45, marginTop: 2 }}>{text}</div>
        {from && <div className="note">{from}</div>}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{children}</div>
    </div>
  );
}
