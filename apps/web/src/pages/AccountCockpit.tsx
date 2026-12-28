import { useState } from "react";
import { CustomFields } from "../components/CustomFields";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, moneyK, type ClaimStatus, type CockpitData, type MovesData } from "../api";
import { AccountMoves, PersonalityBar } from "../components/AccountMoves";
import { Skeleton } from "../components/ui";

const LOOK: Record<ClaimStatus, { line: string; color: string; pill: string; label: string }> = {
  verified: { line: "solid", color: "#14b8a6", pill: "verified", label: "Confirmed" },
  claimed: { line: "dashed", color: "#f59e0b", pill: "claimed", label: "To confirm" },
  inferred: { line: "dotted", color: "#7fa1c9", pill: "commit", label: "Inferred" },
  at_risk: { line: "solid", color: "#f87171", pill: "at_risk", label: "At risk" },
};
const SOURCE_COLOR: Record<string, string> = { linkedin: "#0a66c2", news: "#d97706", jobs: "#8b5cf6", filing: "#64748b", web: "#0f2a4a", call: "#0f766e", email: "#0f766e" };
const SOURCE_LABEL: Record<string, string> = { linkedin: "LinkedIn", news: "News", jobs: "Jobs", filing: "Filings", call: "Your calls" };
const barColor = (pct: number, pub: boolean) => (pub ? "#94a3b8" : pct >= 100 ? "var(--green)" : pct > 0 ? "#d97706" : "var(--red)");
const HEAT: Record<string, [string, string]> = { in_pipeline: ["#0f2a4a", "#fff"], owned: ["#115e59", "#fff"], not_fit: ["#f1f5f9", "#64748b"], unknown: ["#f1f5f9", "#64748b"] };
const heat = (status: string, amount: number, max: number): [string, string] =>
  HEAT[status] ?? (amount >= max * 0.66 ? ["#b45309", "#fff"] : amount >= max * 0.33 ? ["#f59e0b", "#0a1d33"] : ["#fde68a", "#0a1d33"]);

/** The account's website. It decides whose email counts as the buyer's, so only a leader who isn't on the deal changes it. */
function Website({ id, website, canSet }: { id: string; website: string | null; canSet: boolean }) {
  const qc = useQueryClient();
  const [value, setValue] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api(`/accounts/${id}/website`, { method: "PUT", body: JSON.stringify({ website: value }) }),
    onSuccess: () => { setValue(null); void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "ask" && q.queryKey[0] !== "me" }); },
  });
  if (value === null) return <div className="note" style={{ marginTop: 4 }}>{website ?? "No website yet"}{canSet && <> <button className="linkbtn" onClick={() => { save.reset(); setValue(website ?? ""); }}>{website ? "Change website" : "Add website"}</button></>}</div>;
  return (
    <form className="evact" style={{ maxWidth: 460 }} onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className="field">Website<input autoFocus maxLength={300} value={value} placeholder="ridgeline.com" onChange={(e) => setValue(e.target.value)} /></label>
      <p className="note">Only people with an email address at this website can confirm evidence for the buyer from now on. Open Buyer Confirm links sent to any other address are withdrawn. What's already confirmed stays.</p>
      {save.error && <div className="error" role="alert">{(save.error as Error).message}</div>}
      <div className="evbtns"><button className="btn primary" disabled={!value.trim() || value.trim() === website || save.isPending}>{save.isPending ? "Saving…" : "Save the website"}</button><button type="button" className="btn" onClick={() => setValue(null)}>Cancel</button></div>
    </form>
  );
}

/** Every account opens on the cockpit. With no plan yet it still shows deals, evidence and signals, and offers to draft the plan. */
/** Chapter buttons open the matching move in What's missing, rather than sending the rep somewhere else. */
const CHAPTER_MOVES: Record<string, string[]> = { goals: ["goal"], value: ["cost"], deciders: ["signs", "date", "champ"] };

export function AccountCockpit() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["cockpit", id], queryFn: () => api<CockpitData>(`/accounts/${id}/cockpit`) });
  const mv = useQuery({ queryKey: ["moves", id], queryFn: () => api<MovesData>(`/accounts/${id}/moves`) });
  const chapterMove = (key: string) => (CHAPTER_MOVES[key] ?? []).find((k) => mv.data?.moves.some((m) => m.key === k)) ?? null;
  const [sel, setSel] = useState<string | null>(null);
  const [params] = useSearchParams();
  // A new account goes straight to research and drafting.
  if (params.get("research")) return <Navigate to={`/accounts/${id}/edit?research=1`} replace />;
  if (q.isLoading) return <><Skeleton height={300} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Account not found"}</div>;
  const d = q.data;
  const k = d.cockpit;
  const chosen = k.thesis.find((t) => t.id === (sel ?? k.thesis.find((x) => x.status !== "verified")?.id)) ?? k.thesis[0]!;
  const r = 48, c = 2 * Math.PI * r;
  const pts = k.trend.map((t, i) => `${8 + i * 26},${58 - (t.truth / 100) * 54}`);
  const last = pts[pts.length - 1]!.split(",");
  const dealLink = d.deal ? `/deals/${d.deal.id}` : "/deals";
  const target = (t: string) => (t === "build" ? `/build-block?account=${id}` : t === "mutual" ? `/accounts/${id}/mutual-plan` : dealLink);
  const maxCell = Math.max(1, ...d.whiteSpace.cells.map((x) => x.amount));
  const openTotal = d.whiteSpace.cells.filter((x) => x.status === "open").reduce((a, x) => a + x.amount, 0);
  const pairs = d.initiatives;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb"><Link to="/accounts">Accounts</Link> / {d.account.name}</div>
          <h1>{d.account.name}</h1>
          <div className="note">{d.deal ? `${moneyK(d.openAmount)} open` : "No open deal"}{openTotal ? ` · ${moneyK(openTotal)} white space` : ""}</div>
          <Website key={d.account.website} id={id!} website={d.account.website} canSet={d.canSetWebsite} />
          {mv.data && <div style={{ marginTop: 8 }}><PersonalityBar data={mv.data} accountId={id!} isLeader={mv.data.canSeeEngine} /></div>}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {d.deal && <Link to={dealLink} className="btn">Deal room</Link>}
          <Link to={`/accounts/${id}/mutual-plan`} className="btn">Mutual plan</Link>
          <Link to={`/accounts/${id}/edit`} className="btn">{d.plan ? "Edit plan details" : "Build the plan"}</Link>
        </div>
      </div>

      {!d.plan && (
        <section className="card" style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap", background: "#f4f7fb", borderColor: "#afc5e0" }}>
          <div style={{ flex: "1 1 360px" }}><b>No plan yet, so most of the story is blank.</b><div className="note">Selverity can research {d.account.name} on the web and draft the plan from its deals and calls, with a source for every fact. Then the gauges below fill in.</div></div>
          <Link to={`/accounts/${id}/edit?research=1`} className="btn primary">Research and draft the plan</Link>
          <Link to={`/accounts/${id}/edit`} className="btn">Start an empty plan</Link>
        </section>
      )}

      <section className="hero" style={{ flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch", gap: 18 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 26, alignItems: "center" }}>
          <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
            <div className="dial">
              <svg width="116" height="116" viewBox="0 0 116 116" role="img" aria-label={`Account evidence ${k.truth} percent`}>
                <circle cx="58" cy="58" r={r} fill="none" stroke="#1e4976" strokeWidth="12" />
                <circle className="ring" cx="58" cy="58" r={r} fill="none" stroke="#afce53" strokeWidth="12" strokeLinecap="round" strokeDasharray={`${(k.truth / 100) * c} ${c}`} transform="rotate(-90 58 58)" />
              </svg>
              <div className="dial-mid"><div style={{ fontFamily: "var(--display)", fontSize: 30, fontWeight: 700 }}>{k.truth}%</div><div className="dial-sub">proof</div></div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div className="hero-sub">8 weeks</div>
              <svg width="200" height="64" viewBox="0 0 200 64" role="img" aria-label={`Account evidence over 8 weeks, from ${k.trend[0]!.truth}% to ${k.truth}%`}>
                <polyline points={pts.join(" ")} fill="none" stroke="#afce53" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
                <circle cx={last[0]} cy={last[1]} r="5" fill="#fff" />
              </svg>
              <div style={{ fontSize: 13, fontWeight: 600, color: k.gained4w >= 0 ? "#c6de80" : "#fca5a5" }}>{k.gained4w >= 0 ? "+" : ""}{k.gained4w} in 4 weeks</div>
            </div>
          </div>
          <div style={{ flex: "1 1 360px", minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="lbl" style={{ color: "#cbd5e1" }}>Story progress</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(6, minmax(0, 1fr))", gap: 6 }}>
              {k.chapters.map((ch) => (
                <div key={ch.key} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ height: 12, borderRadius: 6, background: "#1e4976", overflow: "hidden" }}><div className="ring" style={{ width: `${Math.max(ch.pct, 3)}%`, height: 12, background: barColor(ch.pct, ch.public) }} /></div>
                  <div style={{ fontSize: 12, color: "#cbd5e1" }}>{ch.short}</div>
                </div>
              ))}
            </div>
          </div>
          <div style={{ flex: "0 1 260px", display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="lbl" style={{ color: "#cbd5e1" }}>Finish line</div>
            <div style={{ display: "flex", gap: 6 }}>
              {k.finish.map((f) => (
                <div key={f.label} title={f.detail} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                  <div style={{ width: 22, height: 22, borderRadius: 11, background: f.done ? "#afce53" : "transparent", border: "2px solid #afce53" }} />
                  <div style={{ fontSize: 12, color: "#cbd5e1", textAlign: "center", lineHeight: 1.3 }}>{f.label}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div style={{ borderTop: "1px solid #1e4976", paddingTop: 14, fontFamily: "var(--display)", fontSize: 19, lineHeight: 1.6, color: "#e2e8f0" }}>
          {d.account.name.split(" ")[0]} buys{" "}
          {k.thesis.map((t, i) => (
            <span key={t.id}>
              <button className="thesis" onClick={() => setSel(t.id)} aria-pressed={chosen.id === t.id} style={{ borderBottom: `3px ${LOOK[t.status].line} ${LOOK[t.status].color}` }}>{i === 3 ? t.text.charAt(0).toUpperCase() + t.text.slice(1) : t.text}</button>
              {i === 0 ? " " : i === 1 ? ", " : i === 2 ? ". " : i === 3 ? ", " : i === 4 ? ". Then " : "."}
            </span>
          ))}
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13, color: "#cbd5e1", flexWrap: "wrap" }}>
          <span className={`pill ${LOOK[chosen.status].pill}`}>{LOOK[chosen.status].label}</span>
          <span>{chosen.evidence}</span>
          {chosen.status !== "verified" && <span style={{ color: "#cbd5e1" }}>To make it true: {chosen.verify}</span>}
        </div>
      </section>

      <AccountMoves accountId={id!} />

      <div className="row" style={{ alignItems: "stretch" }}>
        <section className="card" style={{ flex: "1 1 300px", minWidth: 0, display: "flex", flexDirection: "column", gap: 14 }}>
          <h2>Coach</h2>
          <div className="card dark" style={{ padding: 14, boxShadow: "none" }}><div style={{ fontSize: 15, lineHeight: 1.5 }}>{d.cockpit && d.tip.tip}</div></div>
          <div>
            <div className="lbl" style={{ marginBottom: 6 }}>Levels engaged</div>
            {([["This account", k.engagedLevels, "#d97706"], ["Best practice", 3, "var(--green)"]] as const).map(([label, n, color]) => (
              <div key={label} style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
                <span style={{ width: 92, fontSize: 13 }}>{label}</span>
                <div className="bar" style={{ flex: 1 }}><div style={{ width: `${(n / 3) * 100}%`, background: color }} /></div><b style={{ fontSize: 13 }}>{n}</b>
              </div>
            ))}
          </div>
          <div>
            <div className="lbl" style={{ marginBottom: 6 }}>Proof gained each week</div>
            <div style={{ display: "flex", gap: 5, alignItems: "flex-end", height: 56 }} aria-label="Proof gained in each of the last 7 weeks">
              {k.trend.slice(1).map((t, i) => {
                const gain = Math.max(0, t.truth - k.trend[i]!.truth);
                return <div key={t.at} title={`+${gain}`} style={{ flex: 1, height: Math.max(4, gain * 1.2), background: i === 6 ? "var(--accent)" : "#afc5e0", borderRadius: 4 }} />;
              })}
            </div>
          </div>
        </section>
      </div>

      {id && <CustomFields concept="account" id={id} />}

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="card-head" style={{ marginBottom: 0 }}>
          <h2>Signals check</h2>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 12, color: "var(--muted)" }}>
            {Object.entries(SOURCE_LABEL).map(([s, l]) => <span key={s} style={{ display: "flex", alignItems: "center", gap: 5 }}><span style={{ width: 10, height: 10, borderRadius: 5, background: SOURCE_COLOR[s] }} />{l}</span>)}
          </div>
        </div>
        <div style={{ position: "relative", height: 50 }} aria-label="Signals and buyer conversations over the last 60 days">
          <div style={{ position: "absolute", left: 0, right: 0, top: 18, height: 2, background: "var(--line)" }} />
          {d.timeline.map((t, i) => {
            const days = (Date.now() - new Date(t.at).getTime()) / 86_400_000;
            return <div key={i} title={t.label} style={{ position: "absolute", left: `${Math.min(99, Math.max(0, ((60 - days) / 60) * 100))}%`, top: 10, width: 18, height: 18, marginLeft: -9, borderRadius: 9, background: SOURCE_COLOR[t.source] ?? "#64748b", border: "3px solid #fff" }} />;
          })}
          <div className="note" style={{ position: "absolute", left: 0, top: 32, fontSize: 12 }}>60 days ago</div>
          <div className="note" style={{ position: "absolute", right: 0, top: 32, fontSize: 12 }}>Today</div>
        </div>
        {pairs.length > 0 && (
          <div className="pairs">
            <div className="lbl">Heard from the outside</div><div /><div className="lbl">Heard from them</div>
            {pairs.map((p) => [
              <div key={`${p.id}o`} className="tile" style={{ borderLeft: `4px solid ${p.outside_source?.includes("LinkedIn") ? SOURCE_COLOR.linkedin : SOURCE_COLOR.filing}` }}>
                <div style={{ fontSize: 15, lineHeight: 1.45 }}>&ldquo;{p.outside_quote}&rdquo;</div><div className="note" style={{ fontSize: 12 }}>{p.outside_source}</div>
              </div>,
              <div key={`${p.id}m`} style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                <span className={`pill ${p.status === "ask" ? "claimed" : p.status === "risk" ? "at_risk" : "verified"}`}>{p.status === "ask" ? "Ask" : p.status === "risk_cleared" ? "Risk cleared" : p.status === "risk" ? "Risk" : "Verified"}</span>
              </div>,
              p.inside_quote ? (
                <div key={`${p.id}i`} className="tile" style={{ borderLeft: "4px solid var(--green)" }}>
                  <div style={{ fontSize: 15, lineHeight: 1.45 }}>&ldquo;{p.inside_quote}&rdquo;</div><div className="note" style={{ fontSize: 12 }}>{p.inside_source}</div>
                </div>
              ) : (
                <div key={`${p.id}i`} className="tile" style={{ border: "1px dashed #afc5e0", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <span className="note">Nobody at {d.account.name.split(" ")[0]} has said this yet.</span>
                  <Link to={`?move=init:${p.id}`} replace className="btn primary">Ask the buyer</Link>
                </div>
              ),
            ])}
          </div>
        )}
      </section>

      <div className="grid3">
        {k.chapters.map((ch, i) => (
          <section key={ch.key} className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span className="lbl">{i + 1} · {ch.title}</span><b style={{ fontSize: 14, color: barColor(ch.pct, ch.public) }}>{ch.public ? "Public" : `${ch.pct}%`}</b></div>
            <div className="bar"><div style={{ width: `${Math.max(ch.pct, 3)}%`, background: barColor(ch.pct, ch.public) }} /></div>
            <div style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.4, flex: 1 }}>{ch.line}</div>
            <Link to={ch.key === "plan" ? `/accounts/${id}/mutual-plan` : ch.key === "fit" ? `/build-block?account=${id}` : ch.key === "world" ? `/accounts/${id}/edit`
              : chapterMove(ch.key) ? `?move=${chapterMove(ch.key)}` : dealLink} replace={!!chapterMove(ch.key)} className="btn" style={{ alignSelf: "flex-start" }}>{ch.next}</Link>
          </section>
        ))}
      </div>

      <div className="row" style={{ alignItems: "stretch" }}>
        <section className="card" style={{ flex: "1 1 440px", minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>
          <h2>Who's in, who's missing</h2>
          {k.levels.map((l) => (
            <div key={l.level} style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
              <div className="lbl" style={{ width: 70 }}>{l.level}</div>
              {l.people.length === 0 && <span className="note">Nobody yet</span>}
              {l.people.map((p) => (
                <div key={p.name} className={`person${p.contacted ? "" : " ghost"}`}>
                  <div className="avatar" style={{ background: p.contacted ? "var(--accent)" : "#cbd5e1" }}>{p.contacted ? p.name.split(" ").map((x) => x[0]).join("").slice(0, 2) : "?"}</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>{p.name}{p.title ? `, ${p.title.split(",")[0]}` : ""}</span>
                    {p.contacted ? <div style={{ display: "flex", gap: 2 }} aria-label={`Strength ${p.strength} of 5`}>{[1, 2, 3, 4, 5].map((n) => <div key={n} style={{ width: 12, height: 4, borderRadius: 2, background: n <= p.strength ? "var(--accent)" : "var(--line)" }} />)}</div>
                      : <span style={{ fontSize: 12, color: "var(--red)" }}>Never contacted</span>}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </section>
        <section className="card" style={{ flex: "1 1 440px", minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="card-head" style={{ marginBottom: 0 }}><h2>White space</h2><span className="note">Darker = bigger</span></div>
          {d.whiteSpace.cells.length === 0 ? <div className="note">No white space mapped yet.</div> : (
            <div style={{ display: "grid", gridTemplateColumns: `110px repeat(${d.whiteSpace.products.length}, minmax(84px, 1fr))`, gap: 6, fontSize: 12, overflowX: "auto" }}>
              <div />{d.whiteSpace.products.map((p) => <div key={p} className="lbl" style={{ fontSize: 10 }}>{p}</div>)}
              {d.whiteSpace.units.map((u) => [
                <div key={u.name} style={{ fontWeight: 600, fontSize: 13, display: "flex", flexDirection: "column", justifyContent: "center" }}>{u.name}{u.note && <span className="note" style={{ fontSize: 11, fontWeight: 400 }}>{u.note}</span>}</div>,
                ...d.whiteSpace.products.map((p) => {
                  const cell = d.whiteSpace.cells.find((x) => x.unit === u.name && x.product === p);
                  const [bg, fg] = heat(cell?.status ?? "unknown", cell?.amount ?? 0, maxCell);
                  return <div key={`${u.name}${p}`} title={cell ? `${cell.status.replace("_", " ")}${cell.amount ? `, ${moneyK(cell.amount)}` : ""}` : "unknown"}
                    style={{ borderRadius: 8, minHeight: 40, display: "flex", alignItems: "center", justifyContent: "center", background: bg, color: fg, fontWeight: 600 }}>
                    {cell?.status === "unknown" ? "?" : cell?.amount ? moneyK(cell.amount) : cell?.status === "owned" ? "Owned" : cell?.status === "open" ? "Open" : ""}
                  </div>;
                }),
              ])}
            </div>
          )}
          <div style={{ display: "flex", gap: 14, fontSize: 12, color: "var(--muted)", flexWrap: "wrap" }}>
            <span style={{ display: "flex", alignItems: "center", gap: 5 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: "#115e59" }} />They own it</span>
            <span style={{ display: "flex", alignItems: "center", gap: 5 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: "#0f2a4a" }} />In pipeline</span>
            <span style={{ display: "flex", alignItems: "center", gap: 5 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: "#f59e0b" }} />Open</span>
            <span style={{ display: "flex", alignItems: "center", gap: 5 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: "#f1f5f9" }} />Not a fit</span>
          </div>
        </section>
      </div>
    </>
  );
}
