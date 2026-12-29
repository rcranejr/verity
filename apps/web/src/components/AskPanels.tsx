import type { AskFill } from "@verity/core";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, CATEGORY_LABELS, money, QUESTION_LABELS, type Category, type CockpitData, type CurrentForecast, type DealRoom, type DealSummary, type MeetingBriefData, type TeamForecast, type TodayData } from "../api";
import { CallForm, ChangeForm, type Change, ConfirmForm, LogForm, UpdateForm } from "./AskForms";
import { BuyerJourney } from "./BuyerJourney";
import { BuyerPath } from "./BuyerPath";
import { EvidenceActions, EvidenceMenu, StatusLabel } from "./EvidenceActions";
import { aboutQuestion, EvidenceItems } from "./EvidenceItems";
import { Bar, Pill, shortDate, Skeleton } from "./ui";

export interface OpenPanel { panel: "evidence" | "journey" | "account" | "meeting" | "forecast" | "team_forecast" | "today" | "deals" | "log" | "confirm" | "update" | "forecast_call" | "change"; id: string | null; name: string | null; label: string; headline: string; fill: AskFill | null; change: Change | null }

/** The live part of the app an answer opened. Each reads the same data as its full page and links to it. */
export function AskPanel({ p, cited, done, onDone }: { p: OpenPanel; cited: string[]; done?: string; onDone: (message: string) => void }) {
  const form = { id: p.id!, name: p.name ?? "", fill: p.fill ?? {}, done, onDone };
  switch (p.panel) {
    case "evidence": return <EvidencePanel id={p.id!} cited={cited} />;
    case "journey": return <><ChairPanel id={p.id!} /><BuyerJourney dealId={p.id!} /><Link className="more" to={`/deals/${p.id}`}>Open the company</Link></>;
    case "account": return <AccountPanel id={p.id!} />;
    case "meeting": return <MeetingPanel id={p.id!} />;
    case "forecast": return <ForecastPanel />;
    case "team_forecast": return <TeamPanel />;
    case "today": return <TodayPanel />;
    case "deals": return <DealsPanel />;
    case "log": return <LogForm {...form} />;
    case "confirm": return <ConfirmForm {...form} />;
    case "update": return <UpdateForm {...form} />;
    case "change": return <ChangeForm c={p.change!} done={done} onDone={onDone} />;
    case "forecast_call": return <CallForm {...form} />;
  }
}

/** The full screen behind an answer, so it always leads somewhere you can work. */
export function screenFor(p: OpenPanel | undefined): { to: string; label: string } | null {
  if (!p) return null;
  const name = p.name ?? "the company";
  switch (p.panel) {
    case "account": return p.id ? { to: `/accounts/${p.id}`, label: name } : null;
    case "meeting": return p.id ? { to: `/meetings/${p.id}`, label: "this call" } : null;
    case "forecast": return { to: "/forecast", label: "Forecast" };
    case "team_forecast": return { to: "/team-forecast", label: "Forecast" };
    case "today": return { to: "/today", label: "Today" };
    case "deals": return { to: "/deals", label: "all deals" };
    case "evidence": case "journey": case "log": case "confirm": case "update": return p.id ? { to: `/deals/${p.id}`, label: name } : null;
    default: return null;
  }
}

function Panel<T>({ title, to, link, q, children }: { title: string; to: string; link: string; q: { data?: T; isLoading: boolean; error: unknown }; children: (d: T) => ReactNode }) {
  if (q.isLoading) return <Skeleton height={180} />;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Couldn't load this"}</div>;
  return (
    <section className="card">
      <div className="card-head"><h3>{title}</h3><Link to={to}>{link}</Link></div>
      {children(q.data)}
    </section>
  );
}
const Call = ({ c }: { c: Category | null }) => (c ? <Pill kind={c}>{CATEGORY_LABELS[c]}</Pill> : <Pill kind="missing">Not set</Pill>);

/** The deal from the buyer's chair, on its own. */
function ChairPanel({ id }: { id: string }) {
  const qc = useQueryClient(), q = useQuery({ queryKey: ["deal", id], queryFn: () => api<DealRoom>(`/deals/${id}`) });
  return q.data ? <BuyerPath room={q.data} onSaved={() => void qc.invalidateQueries({ queryKey: ["deal", id] })} /> : <Skeleton height={180} />;
}

function EvidencePanel({ id, cited }: { id: string; cited: string[] }) {
  const q = useQuery({ queryKey: ["deal", id], queryFn: () => api<DealRoom>(`/deals/${id}`) });
  const qc = useQueryClient();
  return (
    <>
    {q.data && <BuyerPath room={q.data} onSaved={() => void qc.invalidateQueries({ queryKey: ["deal", id] })} />}
    <Panel title="What we know, and how we know it" to={`/deals/${id}`} link="Open the company" q={q}>
      {(d) => <EvidenceActions deal={d.canAct ? { id, name: d.deal.name } : null}>{d.truth.questions.map((x) => (
        <div key={x.key} className="proofrow">
          <b>{QUESTION_LABELS[x.key]}</b>
          <div className="items"><EvidenceItems items={d.evidence.filter((e) => e.question_key === x.key)} cited={cited} /><EvidenceMenu id={`q:${x.key}`} about={aboutQuestion(d, x)} /></div>
          <div><StatusLabel id={`q:${x.key}`} status={x.status} /></div>
        </div>
      ))}</EvidenceActions>}
    </Panel>
    </>
  );
}

function AccountPanel({ id }: { id: string }) {
  const q = useQuery({ queryKey: ["cockpit", id, "ask"], queryFn: () => api<CockpitData>(`/accounts/${id}/cockpit`) });
  return (
    <Panel title={q.data?.account.name ?? "Account"} to={`/accounts/${id}`} link="Open the company" q={q}>
      {(d) => (
        <div className="askcols">
          <div>
            <div className="lbl">The story so far</div>
            {d.cockpit.chapters.map((c) => <div key={c.key} className="chapter"><div><b>{c.title}</b><span className="note">{c.pct}%</span></div><Bar value={c.pct} /><div className="note">{c.line}</div></div>)}
          </div>
          <div>
            <div className="lbl">Biggest gaps</div>
            {d.cockpit.gaps.length ? <ul className="plain">{d.cockpit.gaps.map((g) => <li key={g.id}>{g.title}<div className="note">{g.stake}</div></li>)}</ul> : <div className="note">None open.</div>}
            <div className="lbl">People</div>
            <ul className="plain">{d.cockpit.levels.flatMap((l) => l.people).map((x) => <li key={x.name}>{x.name}{x.title && <span className="note"> {x.title}</span>}{!x.contacted && <span className="note">, not contacted yet</span>}</li>)}</ul>
          </div>
        </div>
      )}
    </Panel>
  );
}

function MeetingPanel({ id }: { id: string }) {
  const q = useQuery({ queryKey: ["brief", id], queryFn: () => api<MeetingBriefData>(`/meetings/${id}/brief`) });
  return (
    <Panel title={q.data?.meeting?.title ?? "Meeting"} to={`/meetings/${id}`} link="Before and after this call" q={q}>
      {(d) => !d.brief ? <div className="note">This meeting isn't linked to a deal, so there's no brief.</div> : (
        <div className="askcols">
          <div>
            {d.brief.toConfirm.length > 0 && <><div className="lbl">Check these with them</div><ul className="plain">{d.brief.toConfirm.map((x, i) => <li key={i}>&ldquo;{x.statement}&rdquo;<div className="note">{x.sentAt ? "Sent to them, no answer yet" : "Not confirmed yet"}</div></li>)}</ul></>}
            <div className="lbl">{d.brief.leave}</div>
            {d.brief.questions.length ? <ul className="plain">{d.brief.questions.map((x) => <li key={x.key}>&ldquo;{x.ask}&rdquo;<div className="note">{x.label}</div></li>)}</ul> : <div className="note">Every question is confirmed. Agree the close plan and the date.</div>}
          </div>
          <div>
            <div className="lbl">{new Date(d.meeting!.at).toLocaleString("en-US", { weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</div>
            <ul className="plain">{d.brief.people.map((x) => <li key={x.name}>{x.name}{x.title && <span className="note"> {x.title}</span>}</li>)}</ul>
            {d.brief.risks.length > 0 && <><div className="lbl">Risks to watch</div><ul className="plain">{d.brief.risks.map((r) => <li key={r}>{r}</li>)}</ul></>}
          </div>
        </div>
      )}
    </Panel>
  );
}

function ForecastPanel() {
  const q = useQuery({ queryKey: ["forecast", "current"], queryFn: () => api<CurrentForecast>("/forecast/current") });
  return (
    <Panel title="Your call and what the evidence supports" to="/forecast" link="Open the forecast" q={q}>
      {(d) => (
        <div className="scroll"><table>
          <thead><tr><th>Deal</th><th>Amount</th><th>Your call</th><th>CRM</th><th>Evidence</th></tr></thead>
          <tbody>{d.deals.filter((x) => !x.isClosed && x.repCategory !== "omit").sort((a, b) => b.amount - a.amount).map((x) => (
            <tr key={x.id}><td><Link to={`/deals/${x.id}`}>{x.name}</Link></td><td>{money(x.amount)}</td><td><Call c={x.repCategory} /></td><td><Call c={x.crmCategory} /></td><td><Call c={x.evidenceCategory} /></td></tr>
          ))}</tbody>
        </table></div>
      )}
    </Panel>
  );
}

function TeamPanel() {
  const q = useQuery({ queryKey: ["team-forecast", "ask"], queryFn: () => api<TeamForecast>("/forecast/team") });
  return (
    <Panel title="Team calls and what the evidence backs" to="/team-forecast" link="Open the team forecast" q={q}>
      {(d) => (
        <>
          <div className="scroll"><table>
            <thead><tr><th>Person</th><th>Call</th><th>Evidence backs</th><th>Closed</th><th>Quota</th></tr></thead>
            <tbody>{d.reports.map((r) => <tr key={r.user.id}><td>{r.user.name}</td><td>{r.call ? money(r.call.commit) : r.latestCall ? <>{money(r.latestCall.commit)} <span className="note">last call</span></> : "Not in yet"}</td><td>{money(r.evidence.commit)}</td><td>{money(r.closedWon)}</td><td>{r.quota === null ? "Not set" : money(r.quota)}</td></tr>)}</tbody>
          </table></div>
          {d.atRisk.length > 0 && (
            <>
              <div className="lbl" style={{ margin: "16px 0 4px" }}>In Commit, evidence not there yet</div>
              <div className="scroll"><table><tbody>{d.atRisk.map((x) => <tr key={x.id}><td><Link to={`/deals/${x.id}`}>{x.name}</Link></td><td>{x.ownerName}</td><td>{money(x.amount)}</td><td><Call c={x.evidenceCategory} /></td></tr>)}</tbody></table></div>
            </>
          )}
        </>
      )}
    </Panel>
  );
}

function TodayPanel() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const q = useQuery({ queryKey: ["today", "ask"], queryFn: () => api<TodayData>(`/today?tz=${encodeURIComponent(tz)}`) });
  return (
    <Panel title="Your moves today" to="/today" link="Open Today" q={q}>
      {(d) => (
        <>
          <ol className="moves">{d.actions.map((a) => <li key={`${a.kind}${a.link}${a.questionKey}`}><div><b>{a.title}</b><div className="note">{a.context}</div><div>{a.detail}</div></div><Link className="btn" to={a.link}>{a.button}</Link></li>)}</ol>
          {d.meetings.length > 0 && <><div className="lbl">Meetings</div><ul className="plain">{d.meetings.map((m) => <li key={m.id}>{new Date(m.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })} <Link to={`/meetings/${m.id}`}>{m.title}</Link></li>)}</ul></>}
        </>
      )}
    </Panel>
  );
}

function DealsPanel() {
  const q = useQuery({ queryKey: ["deals"], queryFn: () => api<DealSummary[]>("/deals") });
  return (
    <Panel title="Open deals, least proof first" to="/deals" link="Open all deals" q={q}>
      {(d) => (
        <div className="scroll"><table>
          <thead><tr><th>Deal</th><th>Owner</th><th>Amount</th><th>Closes</th><th>Proof score</th></tr></thead>
          <tbody>{d.filter((x) => !x.is_closed).sort((a, b) => a.truthScore - b.truthScore || b.amount - a.amount).slice(0, 12).map((x) => (
            <tr key={x.id}><td><Link to={`/deals/${x.id}`}>{x.name}</Link></td><td>{x.owner_name}</td><td>{money(x.amount)}</td><td>{shortDate(x.close_date)}</td><td>{x.truthScore}</td></tr>
          ))}</tbody>
        </table></div>
      )}
    </Panel>
  );
}
