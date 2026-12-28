import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { readBackLine } from "@verity/core";
import { api, money, ROLE_LABELS, type MeetingBriefData } from "../api";
import { Avatar, Pill, ScoreRing, shortDate, Skeleton } from "../components/ui";

/** Pre-call brief: the goal, who's in the room, the questions to ask and the risks to watch. */
export function MeetingBrief() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ["brief", id], queryFn: () => api<MeetingBriefData>(`/meetings/${id}/brief`) });
  if (q.isLoading) return <><Skeleton height={80} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const { meeting, brief: b } = q.data;
  const at = new Date(meeting.at);
  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb"><Link to="/today">Today</Link> / Pre-call brief</div>
          <h1>{meeting.title ?? "Meeting"}</h1>
          <div className="meta">
            <span className="chip">{at.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })} · {at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</span>
            {b && <span className="chip">{b.deal.name} · {money(b.deal.amount)}</span>}
            {b?.deal.closeDate && <span className="chip">Closes {shortDate(b.deal.closeDate)}</span>}
          </div>
        </div>
        {b && <Link to={`/deals/${b.deal.id}`} className="btn">Open deal</Link>}
      </div>
      {!b ? <div className="card empty">This meeting isn't linked to a deal, so there's no brief.</div> : (
        <div className="row">
          <div className="col" style={{ flex: "2 1 520px", minWidth: 0 }}>
            <section className="card dark" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="lbl" style={{ color: "#7fa1c9" }}>Goal for this meeting</div>
              <div style={{ fontSize: 19, fontWeight: 600, lineHeight: 1.4 }}>{b.goal}</div>
              {b.deal.nextStep && <div style={{ fontSize: 14, color: "#cbd5e1" }}>Next step on record: {b.deal.nextStep}</div>}
            </section>
            {b.toConfirm.length > 0 && (
              <section className="card">
                <div className="card-head"><h2>Check these with them</h2><span className="note">Say each one back. A plain yes on a recorded call confirms it.</span></div>
                {b.toConfirm.map((x, i) => (
                  <div key={i} style={{ padding: "10px 0", borderTop: i ? "1px solid var(--line)" : undefined }}>
                    <div className="lbl">{x.label}</div>
                    <div style={{ fontSize: 16, lineHeight: 1.5, marginTop: 4 }}>&ldquo;{readBackLine(x.statement)}&rdquo;</div>
                    {x.sentAt && <div className="note">Sent to them {shortDate(x.sentAt)}, no answer yet</div>}
                  </div>
                ))}
                <Link to={`/deals/${b.deal.id}`} className="note" style={{ color: "var(--accent)" }}>Or ask them to confirm by email</Link>
              </section>
            )}
            <section className="card">
              <div className="card-head"><h2>Questions to ask</h2><span className="note">From your playbook, for the gaps the buyer hasn't confirmed</span></div>
              {b.questions.length === 0 ? <div className="note">Every Deal Proof question is buyer-confirmed. Confirm the close plan and the date.</div> :
                b.questions.map((x, i) => (
                  <div key={x.key} style={{ padding: "10px 0", borderTop: i ? "1px solid var(--line)" : undefined }}>
                    <div className="lbl">{x.label}</div>
                    <div style={{ fontSize: 16, lineHeight: 1.5, marginTop: 4 }}>&ldquo;{x.ask}&rdquo;</div>
                  </div>
                ))}
            </section>
            <section className="card">
              <div className="card-head"><h2>Risks to watch</h2></div>
              {b.risks.length === 0 ? <div className="note">Nothing flagged.</div> : (
                <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7, fontSize: 14 }}>{b.risks.map((r) => <li key={r}>{r}</li>)}</ul>
              )}
            </section>
            {b.lastHeard.length > 0 && (
              <section className="card">
                <div className="card-head"><h2>What they said last</h2></div>
                {b.lastHeard.map((x, i) => (
                  <div key={i} className="quote" style={{ marginBottom: 10 }}>&ldquo;{x.quote}&rdquo;<div className="note">{x.speaker} · {shortDate(x.at)}</div></div>
                ))}
              </section>
            )}
          </div>
          <aside className="col" style={{ flex: "1 1 300px", minWidth: 0 }}>
            <section className="card" style={{ display: "flex", alignItems: "center", gap: 16 }}>
              <ScoreRing score={b.deal.truthScore} size={84} stroke={8} />
              <div className="note">Proof score for {b.deal.name}. Each answer you get today from the buyer raises it.</div>
            </section>
            <section className="card">
              <div className="card-head"><h2>Buying team</h2>{b.deal.accountId && <Link to={`/accounts/${b.deal.accountId}`} className="note" style={{ color: "var(--accent)" }}>Account plan →</Link>}</div>
              {b.people.length === 0 ? <div className="note">No buying team in the account plan yet.</div> : b.people.map((p) => (
                <div key={p.name} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0" }}>
                  <Avatar name={p.name} />
                  <div style={{ flex: 1, minWidth: 0 }}><b style={{ fontSize: 14 }}>{p.name}</b><div className="note">{p.title ?? ""}</div></div>
                  {p.role ? <Pill kind={p.visionConfirmed ? "verified" : "claimed"}>{ROLE_LABELS[p.role]}</Pill> : <Pill kind="missing">Role unknown</Pill>}
                </div>
              ))}
            </section>
            {b.steps.length > 0 && (
              <section className="card">
                <div className="card-head"><h2>Plan of attack</h2></div>
                {b.steps.map((s) => (
                  <div key={s.text} style={{ fontSize: 14, padding: "6px 0", display: "flex", gap: 8 }}>
                    <span style={{ color: s.committed ? "var(--green)" : "var(--muted)" }}>{s.committed ? "✓" : "○"}</span>
                    <span>{s.text}{s.owner_name && <span className="note"> · {s.owner_name}</span>}</span>
                  </div>
                ))}
              </section>
            )}
          </aside>
        </div>
      )}
    </>
  );
}
