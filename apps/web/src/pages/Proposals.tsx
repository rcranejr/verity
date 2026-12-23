import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, moneyK, QUESTION_LABELS, type ProposalList } from "../api";
import { Skeleton } from "../components/ui";

type P = ProposalList["proposals"][number];
const STOPS = ["Drafted", "Sent", "Opened", "Shared inside", "Questions", "Signed"];
const COLORS = ["#0f2a4a", "#0f766e", "#b45309", "#7c3aed", "#0e7490", "#b91c1c"];
const initials = (n: string) => n.split(" ").map((x) => x[0]).slice(0, 2).join("");

/** Every open proposal as a journey: where it is, who inside the buyer has read what, and how much is in their own words. */
export function Proposals() {
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["proposals"], queryFn: () => api<ProposalList>("/proposals") });
  const start = useMutation({ mutationFn: (dealId: string) => api<{ id: string }>(`/deals/${dealId}/proposal`, { method: "POST" }), onSuccess: (r) => nav(`/proposals/${r.id}`) });
  if (q.isLoading) return <Skeleton height={300} />;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const { proposals, startable } = q.data;
  const out = proposals.filter((p) => p.sent);
  const readers = proposals.reduce((a, p) => a + p.recipients.filter((r) => r.opened).length, 0);
  const total = proposals.reduce((a, p) => a + p.annual, 0);
  return (
    <>
      <div className="page-head"><div>
        <div className="crumb">Proposals</div>
        <h1>{proposals.length ? `${moneyK(total)} in ${proposals.length} open proposal${proposals.length === 1 ? "" : "s"}` : "No proposals yet"}</h1>
        <div className="note">{out.length ? `${out.length} sent, read by ${readers} ${readers === 1 ? "person" : "people"} on the buyer side. ` : ""}Every line is marked as the buyer's words or our estimate.</div>
      </div></div>

      {proposals.length > 0 && <Track proposals={proposals} />}

      {proposals.map((p, i) => <ProposalCard key={p.id} p={p} color={COLORS[i % COLORS.length]!} />)}

      {startable.length > 0 && (
        <section className="card">
          <div className="card-head"><div><h2>Ready to draft</h2><div className="note">Your open deals without a proposal, ranked by how much Selverity can already write in the buyer's words.</div></div></div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))", gap: 12 }}>
            {startable.map((d) => (
              <button key={d.id} className="tile" style={{ textAlign: "left", cursor: "pointer", font: "inherit", display: "flex", gap: 12, alignItems: "stretch", opacity: d.ready < 20 ? 0.75 : 1 }}
                disabled={start.isPending} onClick={() => start.mutate(d.id)}>
                <MiniCover name={d.name} ready={d.ready} />
                <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
                  <b>{d.name}</b>
                  <span className="note">{moneyK(d.amount)}</span>
                  <span className="note" style={{ color: d.ready >= 50 ? "#0f766e" : d.ready >= 20 ? "#b45309" : undefined }}>
                    {d.ready >= 50 ? "Mostly in their words" : d.ready >= 20 ? "Part evidence, part estimate" : "Mostly our estimates"} · {d.verified} of {d.total} answered
                  </span>
                  {d.missing.length > 0 && <span className="note" style={{ fontSize: 12 }}>Missing: {d.missing.map((k) => QUESTION_LABELS[k] ?? k).join(" ")}</span>}
                  <span className="linkish" style={{ marginTop: "auto" }}>Draft it →</span>
                </div>
              </button>
            ))}
          </div>
          {start.error && <div className="error">{(start.error as Error).message}</div>}
        </section>
      )}
    </>
  );
}

/** One line from drafted to signed, with each proposal placed where it is. */
function Track({ proposals }: { proposals: P[] }) {
  return (
    <section className="hero" style={{ flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch", gap: 6 }}>
      <div className="hero-sub">Where every proposal is</div>
      <div style={{ position: "relative", height: 112, margin: "8px 20px 0" }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: 58, height: 3, background: "#1e4976", borderRadius: 2 }} />
        {STOPS.map((s, i) => {
          const x = `${(i / (STOPS.length - 1)) * 100}%`;
          const here = proposals.map((p, ix) => ({ p, ix })).filter(({ p }) => p.stage === i);
          return (
            <div key={s} style={{ position: "absolute", left: x, top: 0, transform: "translateX(-50%)", display: "flex", flexDirection: "column", alignItems: "center", width: 140 }}>
              <div style={{ display: "flex", gap: 4, height: 44, alignItems: "flex-end" }}>
                {here.map(({ p, ix }) => (
                  <a key={p.id} href={`#p-${p.id}`} title={`${p.dealName} · ${moneyK(p.annual)}`}
                    style={{ background: COLORS[ix % COLORS.length], color: "#fff", fontSize: 11, fontWeight: 700, padding: "4px 8px", borderRadius: 999, whiteSpace: "nowrap", textDecoration: "none" }}>
                    {p.dealName.split(" ")[0]}
                  </a>
                ))}
              </div>
              <div style={{ width: 14, height: 14, borderRadius: 7, marginTop: 7, background: proposals.some((p) => p.stage >= i) ? "#afce53" : "#0a1d33", border: "3px solid #afce53" }} />
              <div className="hero-sub" style={{ marginTop: 8, color: i === STOPS.length - 1 ? "#c6de80" : undefined }}>{s}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ProposalCard({ p, color }: { p: P; color: string }) {
  const { said, ours, missing } = p.claims;
  const all = Math.max(1, said + ours + missing);
  return (
    <section className="card" id={`p-${p.id}`} style={{ borderTop: `4px solid ${color}`, display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
        <div>
          <Link to={`/proposals/${p.id}`} style={{ fontFamily: "var(--display)", fontSize: 21, fontWeight: 600, color: "inherit" }}>{p.dealName}</Link>
          <div className="note">{p.owner} · {moneyK(p.annual)} a year · {p.sent ? `version ${p.sent.version} sent ${p.sent.sentAt}` : "draft, not sent"}</div>
        </div>
        <Link to={`/proposals/${p.id}`} className="btn">Open</Link>
      </div>

      {said + ours === 0 ? (
        <div className="note" style={{ background: "#f8fafc", border: "1px dashed var(--line)", borderRadius: 10, padding: "10px 12px" }}>
          No buyer evidence on this deal yet, so Selverity can only fill in the price. Log a call or an answer and the case writes itself.
        </div>
      ) : <div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 6 }}>
          <span><b>{Math.round((said / all) * 100)}% in the buyer's words</b></span>
          <span className="note">{said} quoted · {ours} our estimates{missing ? ` · ${missing} missing` : ""}</span>
        </div>
        <div style={{ display: "flex", height: 10, borderRadius: 5, overflow: "hidden", background: "#f1f5f9" }} aria-label="Buyer's words vs our estimates">
          <div style={{ width: `${(said / all) * 100}%`, background: "#0f766e" }} />
          <div style={{ width: `${(ours / all) * 100}%`, background: "repeating-linear-gradient(135deg, #cbd5e1 0 4px, #e2e8f0 4px 8px)" }} />
        </div>
      </div>}

      {p.sent ? <ReadingRoom p={p} /> : <div className="note">Not sent yet, so nobody on their side has read it.</div>}

      {(p.move || p.question) && (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          {p.question && <div className="quote" style={{ flex: "1 1 260px" }}>{p.question}</div>}
          {p.move && <div style={{ flex: "1 1 260px", background: "#0a1d33", color: "#fff", borderRadius: 12, padding: "10px 14px", fontSize: 14 }}><span className="hero-sub">Next · </span>{p.move}</div>}
        </div>
      )}
    </section>
  );
}

/** The proposal's pages, with who opened each, and who passed it to whom. */
function ReadingRoom({ p }: { p: P }) {
  const people = p.recipients;
  const color = (name: string) => ["#0f2a4a", "#0f766e", "#b45309", "#7c3aed", "#0e7490"][people.findIndex((r) => r.name.split(" ")[0] === name.split(" ")[0]) % 5] ?? "#64748b";
  const max = Math.max(1, ...p.pages.map((x) => x.reads));
  return (
    <div style={{ display: "flex", gap: 24, flexWrap: "wrap", alignItems: "flex-start" }}>
      <div style={{ flex: "2 1 360px" }}>
        <div className="lbl" style={{ marginBottom: 8 }}>Pages, and who read them</div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          {p.pages.map((pg) => (
            <div key={pg.key} title={`${pg.name}: read ${pg.reads} time${pg.reads === 1 ? "" : "s"}`} style={{ width: 92 }}>
              <div style={{ height: 112, borderRadius: 6, border: "1px solid var(--line)", background: pg.reads ? `rgba(15,42,74,${0.05 + (pg.reads / max) * 0.22})` : "#f8fafc", padding: 8, display: "flex", flexDirection: "column", gap: 4, position: "relative" }}>
                <div style={{ height: 6, width: "70%", background: "#cbd5e1", borderRadius: 3 }} />
                <div style={{ height: 4, width: "90%", background: "#e2e8f0", borderRadius: 2 }} />
                <div style={{ height: 4, width: "80%", background: "#e2e8f0", borderRadius: 2 }} />
                <div style={{ height: 4, width: "60%", background: "#e2e8f0", borderRadius: 2 }} />
                <div style={{ position: "absolute", bottom: 6, left: 6, right: 6, display: "flex", gap: 3, flexWrap: "wrap" }}>
                  {pg.who.map((w) => <span key={w} style={{ width: 20, height: 20, borderRadius: 10, background: color(w), color: "#fff", fontSize: 9, fontWeight: 700, display: "grid", placeItems: "center" }}>{w[0]}</span>)}
                </div>
                {pg.reads > 1 && <span style={{ position: "absolute", top: 6, right: 6, fontSize: 10, fontWeight: 700, color: "#0f2a4a" }}>×{pg.reads}</span>}
              </div>
              <div className="note" style={{ fontSize: 12, marginTop: 4, lineHeight: 1.3 }}>{pg.name}</div>
            </div>
          ))}
          {p.pages.length === 0 && <div className="note">No pages opened yet.</div>}
        </div>
      </div>
      <div style={{ flex: "1 1 220px" }}>
        <div className="lbl" style={{ marginBottom: 8 }}>How it travelled</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {people.filter((r) => !r.sharedBy).map((r) => (
            <div key={r.name}>
              <Person r={r} color={color(r.name)} />
              {people.filter((x) => x.sharedBy === r.name).map((x) => (
                <div key={x.name} style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: 14, marginTop: 6 }}>
                  <span style={{ color: "#94a3b8", fontSize: 13 }}>↳ forwarded to</span><Person r={x} color={color(x.name)} />
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Person({ r, color }: { r: P["recipients"][number]; color: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, opacity: r.opened ? 1 : 0.45 }}>
      <span style={{ width: 26, height: 26, borderRadius: 13, background: r.opened ? color : "transparent", border: r.opened ? "none" : `2px dashed ${color}`, color: r.opened ? "#fff" : color, fontSize: 10, fontWeight: 700, display: "grid", placeItems: "center" }}>{initials(r.name)}</span>
      <span style={{ fontSize: 13 }}><b>{r.name}</b>{r.title ? <span className="note"> · {r.title}</span> : null}{!r.opened && <span className="note"> · not opened</span>}</span>
    </span>
  );
}

/** A small cover sketch for a deal that has no proposal yet: the green band is how much is already in the buyer's words. */
function MiniCover({ name, ready }: { name: string; ready: number }) {
  return (
    <div style={{ width: 54, flexShrink: 0, borderRadius: 4, border: "1px solid var(--line)", background: "#fff", padding: 5, display: "flex", flexDirection: "column", gap: 3, boxShadow: "0 2px 6px rgba(0,0,0,.06)" }} aria-hidden>
      <div style={{ fontSize: 7, fontWeight: 700, lineHeight: 1.1, color: "#0a1d33" }}>{name.split(" ").slice(0, 2).join(" ")}</div>
      <div style={{ height: 3, width: "80%", background: "#e2e8f0", borderRadius: 2 }} />
      <div style={{ height: 3, width: "60%", background: "#e2e8f0", borderRadius: 2 }} />
      <div style={{ marginTop: "auto", height: 4, background: "#f1f5f9", borderRadius: 2, overflow: "hidden" }}><div style={{ height: "100%", width: `${ready}%`, background: "#0f766e" }} /></div>
    </div>
  );
}
