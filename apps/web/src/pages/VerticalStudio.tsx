import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type VerticalDetail, type VerticalsData } from "../api";
import { Skeleton } from "../components/ui";

const STEPS: [string, string][] = [["Place", "Parent and codes"], ["Draft", "Selverity researches"], ["Review", "Accept each trait"], ["Map", "To what you sell"], ["Publish", "Reps see it"], ["Learn", "From your deals"]];
const KINDS: [string, string][] = [["role", "Buying group"], ["buying", "How they buy"], ["step", "Deal step"], ["calendar", "Calendar"], ["trigger", "Trigger"], ["measure", "Measure"], ["proof", "Proof"], ["objection", "Objection"]];
const KIND = Object.fromEntries(KINDS);
const input = { font: "inherit", fontSize: 14, border: "1px solid #cbd5e1", borderRadius: 9, padding: "8px 10px", width: "100%", boxSizing: "border-box" as const };
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/** Admins and RevOps add and tune the verticals behind every account's personality. Reps never see this page. */
export function VerticalStudio() {
  const qc = useQueryClient();
  const all = useQuery({ queryKey: ["verticals"], queryFn: () => api<VerticalsData>("/admin/verticals") });
  const [sel, setSel] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const firstDraft = all.data?.nodes.find((n) => n.status === "draft")?.id ?? all.data?.nodes.find((n) => n.level === "sub")?.id ?? null;
  const id = sel ?? firstDraft;
  const det = useQuery({ queryKey: ["vertical", id], queryFn: () => api<VerticalDetail>(`/admin/verticals/${id}`), enabled: !!id });
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => { setStep(null); setMsg(null); }, [id]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["vertical", id] }); qc.invalidateQueries({ queryKey: ["verticals"] }); };
  const call = useMutation({
    mutationFn: (b: { path: string; method: string; body?: unknown; note?: string }) => api<Record<string, unknown>>(b.path, { method: b.method, body: b.body === undefined ? undefined : JSON.stringify(b.body) }),
    onSuccess: (r, b) => { refresh(); setMsg(typeof r?.message === "string" ? r.message : b.note ?? null); },
    onError: (e) => setMsg((e as Error).message),
  });
  if (all.isLoading) return <><Skeleton height={120} /><Skeleton height={500} /></>;
  if (all.error || !all.data) return <div className="error">{(all.error as Error)?.message}</div>;
  const v = all.data;
  const kids = (pid: string | null) => v.nodes.filter((n) => n.parentId === pid).sort((a, b) => a.name.localeCompare(b.name));
  const path = new Set<string>(); { let c = v.nodes.find((n) => n.id === id); while (c) { path.add(c.id); c = v.nodes.find((n) => n.id === c!.parentId); } }
  const d = det.data;
  const cur = step ?? (d ? (d.node.status === "draft" ? d.node.draftStep : 3) : 3);
  const go = (n: number) => { setStep(n); setMsg(null); if (d?.node.status === "draft" && n > d.node.draftStep) call.mutate({ path: `/admin/verticals/${d.node.id}`, method: "PATCH", body: { draftStep: n } }); };

  const Tree = ({ pid, depth }: { pid: string | null; depth: number }) => (
    <>{kids(pid).map((n) => {
      const hasKids = kids(n.id).length > 0, isOpen = open[n.id] ?? path.has(n.id);
      const tag = n.status === "draft" ? ["Draft", "#fef3c7", "#92400e"] : n.yours ? ["Yours", "#eef3f9", "#0f2a4a"] : null;
      return (
        <div key={n.id}>
          <button onClick={() => { setSel(n.id); setAdding(false); if (hasKids) setOpen({ ...open, [n.id]: !isOpen }); }} aria-current={n.id === id ? "true" : undefined}
            style={{ font: "inherit", fontSize: 13, width: "100%", display: "flex", justifyContent: "space-between", gap: 6, alignItems: "center", textAlign: "left", border: 0, borderRadius: 8, padding: "6px 8px", cursor: "pointer", minHeight: 32,
              background: n.id === id ? "#eef3f9" : "transparent", fontWeight: n.id === id || depth === 0 ? 700 : 400, color: "var(--ink)" }}>
            <span style={{ paddingLeft: depth * 14, display: "flex", gap: 6, alignItems: "center" }}><span style={{ color: "#94a3b8", width: 10 }}>{hasKids ? (isOpen ? "▾" : "▸") : ""}</span>{n.name}</span>
            <span style={{ display: "flex", gap: 4, alignItems: "center" }}>
              {tag && <span className="pill" style={{ background: tag[1], color: tag[2], fontSize: 10, padding: "1px 6px" }}>{tag[0]}</span>}
              {n.accounts > 0 && <span style={{ fontSize: 11, color: "#94a3b8" }}>{n.accounts}</span>}
            </span>
          </button>
          {hasKids && isOpen && <Tree pid={n.id} depth={depth + 1} />}
        </div>
      );
    })}</>
  );

  return (
    <>
      <div className="page-head">
        <div><div className="crumb">Admin · Vertical Studio</div><h1>The verticals your reps sell into, and what’s usual in each.</h1>
          <div className="note">Reps never see this page. They see sharper moves on the account plan, better-ranked signals and timing warnings.</div></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link to="/admin/personality" className="btn">How Selverity sees an account</Link>
          <button className="btn primary" onClick={() => { setAdding(true); setMsg(null); }}>+ Add a vertical</button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12 }}>
        {[["Verticals", `${v.stats.verticals}`, `in ${v.stats.sectors} sectors`, "var(--ink)"],
          ["Accounts placed", v.stats.covered !== null ? `${v.stats.covered}%` : "—", `${v.stats.unsure} need a human call`, "var(--green)"],
          ["Drafts", `${v.stats.drafts.length}`, v.stats.drafts.join(", ") || "none", "#92400e"],
          ["Suggested changes", `${v.stats.suggestions}`, "from your reps and deals", "var(--accent)"]].map(([k, n, sub, c]) => (
          <div key={k} className="card" style={{ padding: "12px 14px" }}><div className="lbl">{k}</div><div style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 26, color: c, marginTop: 4 }}>{n}</div><div className="note" style={{ fontSize: 12 }}>{sub}</div></div>
        ))}
      </div>

      <div className="row" style={{ alignItems: "flex-start" }}>
        <section className="card" style={{ flex: "1 1 250px", maxWidth: 310, padding: 10, display: "flex", flexDirection: "column", gap: 1 }}>
          <Tree pid={null} depth={0} />
        </section>

        <section style={{ flex: "999 1 560px", minWidth: 0, display: "flex", flexDirection: "column", gap: 14 }}>
          {adding ? <AddVertical nodes={v.nodes} onDone={(nid, note) => { setAdding(false); setSel(nid); setMsg(note); qc.invalidateQueries({ queryKey: ["verticals"] }); }} />
            : !d ? <Skeleton height={400} /> : (
            <>
              <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
                  <div><div className="note">{d.path.join(" › ")}{d.path.length ? " ›" : ""}</div>
                    <div style={{ fontFamily: "var(--display)", fontSize: 24, fontWeight: 600 }}>{d.node.name}</div>
                    <div className="note">{d.node.status === "draft" ? `Draft · ${d.traits.length} traits of its own, ${d.inheritedCount} inherited` : `Published v${d.node.version} · ${d.traits.filter((t) => t.status === "accepted").length} traits of its own, ${d.inheritedCount} inherited`}</div></div>
                  <span className="pill" style={{ background: d.node.status === "draft" ? "#fef3c7" : "#ccfbf1", color: d.node.status === "draft" ? "#92400e" : "#0f766e" }}>{d.node.status === "draft" ? `Draft · step ${d.node.draftStep} of 6` : "Published"}</span>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {STEPS.map(([name, sub], i) => { const n = i + 1, done = d.node.status === "published" || n < d.node.draftStep;
                    return (
                      <button key={name} onClick={() => go(n)} style={{ font: "inherit", flex: "1 1 0", minWidth: 96, display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start", textAlign: "left", border: 0, background: "transparent", cursor: "pointer", padding: 0 }}>
                        <span style={{ height: 4, width: "100%", borderRadius: 4, background: n === cur ? "var(--accent)" : done ? "var(--green)" : "var(--line)" }} />
                        <span style={{ fontSize: 12, fontWeight: 700, color: n === cur ? "var(--accent)" : done ? "var(--green)" : "#94a3b8" }}>{n}. {name}</span>
                        <span style={{ fontSize: 11, color: "#94a3b8" }}>{sub}</span>
                      </button>
                    ); })}
                </div>
              </div>
              {msg && <div role="status" style={{ background: "#eef3f9", color: "var(--accent-ink)", borderRadius: 10, padding: "9px 12px", fontSize: 14, fontWeight: 600 }}>{msg}</div>}
              {cur === 1 && <PlaceStep d={d} save={(body) => call.mutate({ path: `/admin/verticals/${d.node.id}`, method: "PATCH", body, note: "Saved." })} />}
              {cur === 2 && (
                <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ fontSize: 14 }}>{d.traits.length ? <>This vertical has <b>{d.traits.length} traits</b> of its own. Each names its source; Selverity only uses terms from your shared lists unless it proposes a new one for you to approve.</> : "No traits yet."}</div>
                  {KINDS.map(([k, label]) => { const n = d.traits.filter((t) => t.kind === k && t.status !== "dropped"); return n.length ? (
                    <div key={k} style={{ display: "grid", gridTemplateColumns: "140px 30px minmax(0, 1fr)", gap: 10, fontSize: 13, borderTop: "1px solid var(--line)", paddingTop: 7 }}><b>{label}</b><span style={{ fontWeight: 700 }}>{n.length}</span><span className="note">{n[0]!.text}</span></div>) : null; })}
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    {d.canDraft ? <button className="btn primary" disabled={call.isPending} onClick={() => call.mutate({ path: `/admin/verticals/${d.node.id}/draft`, method: "POST" })}>{call.isPending ? "Selverity is drafting…" : "Draft more with Selverity"}</button>
                      : <span className="note">Drafting with Claude is off on this server. Add traits yourself below.</span>}
                  </div>
                  <AddTrait onAdd={(body) => call.mutate({ path: `/admin/verticals/${d.node.id}/traits`, method: "POST", body, note: "Trait added. Review it in step 3." })} />
                </div>
              )}
              {cur === 3 && (
                <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10, overflowX: "auto" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}><b>Review each trait</b>
                    <span className="note">{d.traits.filter((t) => t.status !== "draft").length} of {d.traits.length} reviewed · inherited traits appear only where this vertical changes them</span></div>
                  {d.traits.filter((t) => t.termProposed).map((t) => (
                    <div key={t.id} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", background: "#f4f7fb", borderRadius: 10, padding: "9px 12px", fontSize: 13 }}>
                      <span style={{ flex: "1 1 260px" }}><b>New term proposed:</b> {KIND[t.kind]?.toLowerCase()} “{t.term}”. It isn’t in your shared list yet.</span>
                      <button className="btn primary" style={{ padding: "5px 10px", fontSize: 13 }} disabled={call.isPending} onClick={() => call.mutate({ path: `/admin/terms/${t.termId}`, method: "POST", body: {}, note: `“${t.term}” added to your shared list.` })}>Add to the list</button>
                      <SameAs kind={t.kind} onPick={(sameAs) => call.mutate({ path: `/admin/terms/${t.termId}`, method: "POST", body: { sameAs }, note: "Merged into the existing term." })} />
                    </div>
                  ))}
                  <table style={{ minWidth: 640 }}>
                    <thead><tr><th>Trait</th><th>Strength</th><th>Source</th><th style={{ textAlign: "right" }}>Decision</th></tr></thead>
                    <tbody>{d.traits.map((t) => (
                      <tr key={t.id} style={{ opacity: t.status === "dropped" ? 0.5 : 1 }}>
                        <td><div className="lbl" style={{ fontSize: 10.5 }}>{KIND[t.kind]} {t.changesParent && <span className="pill" style={{ background: "#fef3c7", color: "#92400e", fontSize: 10, padding: "1px 6px", textTransform: "none", letterSpacing: 0 }}>changes parent</span>}</div>
                          <EditableText text={t.text} onSave={(text) => call.mutate({ path: `/admin/traits/${t.id}`, method: "PATCH", body: { text }, note: "Saved." })} /></td>
                        <td style={{ fontSize: 13 }}>
                          <select aria-label="Strength" value={t.strength} onChange={(e) => call.mutate({ path: `/admin/traits/${t.id}`, method: "PATCH", body: { strength: e.target.value } })} style={{ font: "inherit", fontSize: 13, border: "1px solid #cbd5e1", borderRadius: 7, padding: "3px 6px" }}>
                            <option value="always">Always</option><option value="usual">Usual</option><option value="sometimes">Sometimes</option></select>
                        </td>
                        <td style={{ fontSize: 13, color: "var(--accent-ink)" }}>{t.source ?? "—"}</td>
                        <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                          {t.status === "draft" ? <><button className="btn" style={{ padding: "4px 9px", fontSize: 13 }} disabled={call.isPending} onClick={() => call.mutate({ path: `/admin/traits/${t.id}`, method: "PATCH", body: { status: "accepted" } })}>Accept</button>{" "}
                            <button className="btn" style={{ padding: "4px 9px", fontSize: 13 }} disabled={call.isPending} onClick={() => call.mutate({ path: `/admin/traits/${t.id}`, method: "PATCH", body: { status: "dropped" } })}>Drop</button></>
                            : <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><span className="pill" style={{ background: t.status === "accepted" ? "#ccfbf1" : "#f1f5f9", color: t.status === "accepted" ? "#0f766e" : "#64748b" }}>{t.status === "accepted" ? "Accepted" : "Dropped"}</span>
                              {d.node.status === "draft" && <button className="btn" style={{ padding: "3px 8px", fontSize: 12 }} onClick={() => call.mutate({ path: `/admin/traits/${t.id}`, method: "PATCH", body: { status: "draft" } })}>Undo</button>}</span>}
                        </td>
                      </tr>
                    ))}</tbody>
                  </table>
                  {d.traits.length === 0 && <div className="note">No traits of its own: it uses everything it inherits. Add one in step 2.</div>}
                </div>
              )}
              {cur === 4 && <PlaysStep d={d} save={(plays) => call.mutate({ path: `/admin/verticals/${d.node.id}/plays`, method: "PUT", body: { plays }, note: "Plays saved." })} />}
              {cur === 5 && (
                <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <b>What publishing changes</b>
                  {[[d.impact.accounts.length, `account${d.impact.accounts.length === 1 ? "" : "s"} would be placed here${d.impact.accounts.length ? `: ${d.impact.accounts.slice(0, 6).join(", ")}${d.impact.accounts.length > 6 ? "…" : ""}` : ""}`],
                    [d.impact.reps, `rep${d.impact.reps === 1 ? "" : "s"} would see its moves, tags and warnings`],
                    [d.impact.traits, "traits of its own go live, with everything it inherits"],
                    [d.impact.triggers, "triggers rank signals higher in Signal Sprint"]].map(([n, t], i) => (
                    <div key={i} style={{ display: "flex", gap: 10, alignItems: "baseline", fontSize: 14 }}><span style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 20, minWidth: 34 }}>{n}</span><span>{t}</span></div>
                  ))}
                  {d.node.status === "draft" ? <button className="btn primary" style={{ alignSelf: "flex-start" }} disabled={call.isPending} onClick={() => call.mutate({ path: `/admin/verticals/${d.node.id}/publish`, method: "POST", note: "Published. Accounts are placed again, and reps see the changes on their next visit." })}>Publish v1</button>
                    : <div style={{ background: "#ccfbf1", color: "#0f766e", borderRadius: 10, padding: "9px 12px", fontWeight: 600 }}>Published as v{d.node.version}{d.node.publishedAt ? ` on ${new Date(d.node.publishedAt).toLocaleDateString()}` : ""}.</div>}
                </div>
              )}
              {cur === 6 && (
                <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}><b>What your reps and deals are teaching Selverity</b><span className="note">Nothing changes until you approve it</span></div>
                  {(d.suggestions.length ? d.suggestions : v.suggestions).map((s) => (
                    <div key={s.traitId} style={{ borderTop: "1px solid var(--line)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                      <div className="note" style={{ fontSize: 12 }}>{s.node} · from reps’ “Not true here”</div>
                      <div style={{ fontSize: 14, lineHeight: 1.45 }}><b>{s.head}</b> {s.detail}</div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button className="btn primary" style={{ padding: "5px 10px", fontSize: 13 }} disabled={call.isPending} onClick={() => call.mutate({ path: `/admin/vertical-suggestions/${s.traitId}`, method: "POST", body: { decision: "accepted" }, note: "Changed to “Sometimes”. Selverity stops suggesting moves from it." })}>{s.cta}</button>
                        <button className="btn" style={{ padding: "5px 10px", fontSize: 13 }} disabled={call.isPending} onClick={() => call.mutate({ path: `/admin/vertical-suggestions/${s.traitId}`, method: "POST", body: { decision: "kept" }, note: "Kept as is." })}>Keep as is</button>
                      </div>
                    </div>
                  ))}
                  {!d.suggestions.length && !v.suggestions.length && <div className="note">Nothing yet. Suggestions appear when two or more reps mark the same trait “Not true here”, and when your closed deals disagree with the research.</div>}
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <button className="btn" disabled={cur <= 1} onClick={() => go(cur - 1)}>Back</button>
                {cur < 6 && <button className="btn primary" onClick={() => go(cur + 1)}>Next: {STEPS[cur]![0].toLowerCase()}</button>}
              </div>
            </>
          )}
        </section>
      </div>
    </>
  );
}

function EditableText({ text, onSave }: { text: string; onSave: (t: string) => void }) {
  const [edit, setEdit] = useState(false); const [val, setVal] = useState(text);
  useEffect(() => setVal(text), [text]);
  return edit ? (
    <div style={{ display: "flex", gap: 6, marginTop: 4 }}><input aria-label="Trait text" value={val} onChange={(e) => setVal(e.target.value)} style={input} />
      <button className="btn" style={{ padding: "4px 9px", fontSize: 13 }} onClick={() => { onSave(val); setEdit(false); }}>Save</button></div>
  ) : <button onClick={() => setEdit(true)} title="Edit" style={{ font: "inherit", fontWeight: 600, fontSize: 14, textAlign: "left", border: 0, background: "transparent", padding: 0, cursor: "text", color: "var(--ink)" }}>{text}</button>;
}

function SameAs({ kind, onPick }: { kind: string; onPick: (id: string) => void }) {
  const t = useQuery({ queryKey: ["terms"], queryFn: () => api<{ terms: { id: string; kind: string; name: string; status: string }[] }>("/admin/terms") });
  const opts = (t.data?.terms ?? []).filter((x) => x.kind === kind && x.status === "approved");
  return (
    <select aria-label="Same as an existing term" defaultValue="" onChange={(e) => e.target.value && onPick(e.target.value)} style={{ font: "inherit", fontSize: 13, border: "1px solid #cbd5e1", borderRadius: 8, padding: "5px 8px" }}>
      <option value="">Same as…</option>{opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
    </select>
  );
}

function PlaceStep({ d, save }: { d: VerticalDetail; save: (b: Record<string, unknown>) => void }) {
  const [name, setName] = useState(d.node.name); const [naics, setNaics] = useState(d.node.naics.join(", "));
  const [syn, setSyn] = useState(d.node.synonyms.join(", ")); const [unit, setUnit] = useState(d.node.sizeUnit ?? "");
  return (
    <div className="card" style={{ display: "grid", gridTemplateColumns: "150px minmax(0, 1fr)", gap: "10px 14px", alignItems: "center", fontSize: 14 }}>
      <span className="note">Parent</span><span>{d.path.join(" › ") || "(a sector)"} · inherits {d.inheritedCount} traits</span>
      <label className="note" htmlFor="v-name">Name</label><input id="v-name" value={name} onChange={(e) => setName(e.target.value)} style={input} />
      <label className="note" htmlFor="v-naics">NAICS codes</label><input id="v-naics" value={naics} onChange={(e) => setNaics(e.target.value)} placeholder="e.g. 484230, 484220" style={input} />
      <label className="note" htmlFor="v-syn">Also called</label><input id="v-syn" value={syn} onChange={(e) => setSyn(e.target.value)} placeholder="Comma separated" style={input} />
      <label className="note" htmlFor="v-unit">Size measured in</label><input id="v-unit" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="e.g. trucks, lawyers, beds" style={input} />
      <span /><button className="btn primary" style={{ justifySelf: "start" }} onClick={() => save({ name, naics: list(naics), synonyms: list(syn), sizeUnit: unit || null })}>Save</button>
    </div>
  );
}

function AddTrait({ onAdd }: { onAdd: (b: Record<string, unknown>) => void }) {
  const [kind, setKind] = useState("role"); const [term, setTerm] = useState(""); const [text, setText] = useState(""); const [strength, setStrength] = useState("usual"); const [match, setMatch] = useState("");
  return (
    <div style={{ borderTop: "1px solid var(--line)", paddingTop: 10, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8, alignItems: "end" }}>
      <div style={{ gridColumn: "1 / -1" }}><b style={{ fontSize: 14 }}>Add a trait yourself</b></div>
      <label style={{ fontSize: 12 }} className="note">Kind<select value={kind} onChange={(e) => setKind(e.target.value)} style={input}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label style={{ fontSize: 12 }} className="note">Term<input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="e.g. Food safety manager" style={input} /></label>
      <label style={{ fontSize: 12 }} className="note">Strength<select value={strength} onChange={(e) => setStrength(e.target.value)} style={input}><option value="always">Always</option><option value="usual">Usual</option><option value="sometimes">Sometimes</option></select></label>
      <label style={{ fontSize: 12, gridColumn: "1 / -1" }} className="note">What’s usual<input value={text} onChange={(e) => setText(e.target.value)} placeholder="One sentence a rep can act on" style={input} /></label>
      {["role", "step", "trigger"].includes(kind) && <label style={{ fontSize: 12, gridColumn: "1 / -1" }} className="note">Words that show it ({kind === "role" ? "job titles" : kind === "step" ? "plan steps" : "news headlines"}), separated by |<input value={match} onChange={(e) => setMatch(e.target.value)} placeholder="e.g. Quality|Food Safety" style={input} /></label>}
      <button className="btn" style={{ justifySelf: "start" }} disabled={term.length < 2 || text.length < 5} onClick={() => { onAdd({ kind, term, text, strength, match: match || null }); setTerm(""); setText(""); setMatch(""); }}>Add trait</button>
    </div>
  );
}

function PlaysStep({ d, save }: { d: VerticalDetail; save: (plays: { triggerKey: string; product: string; opener: string }[]) => void }) {
  const [rows, setRows] = useState(d.plays.map((p) => ({ triggerKey: p.triggerKey, product: p.product, opener: p.opener })));
  useEffect(() => setRows(d.plays.map((p) => ({ triggerKey: p.triggerKey, product: p.product, opener: p.opener }))), [d.plays]);
  const upd = (i: number, k: "triggerKey" | "product" | "opener", val: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: val } : r)));
  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <b>When this happens, what should your reps offer?</b>
      {d.triggers.length === 0 && <div className="note">This vertical has no triggers yet. Add one in step 2.</div>}
      {rows.map((r, i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: "minmax(160px, 1fr) minmax(140px, 1fr) minmax(220px, 2fr) auto", gap: 8, alignItems: "center" }}>
          <select aria-label="Trigger" value={r.triggerKey} onChange={(e) => upd(i, "triggerKey", e.target.value)} style={input}>{d.triggers.map((t) => <option key={t.key} value={t.key}>{t.text}</option>)}</select>
          <input aria-label="Product or play" value={r.product} onChange={(e) => upd(i, "product", e.target.value)} style={input} />
          <input aria-label="Opener" value={r.opener} onChange={(e) => upd(i, "opener", e.target.value)} style={input} />
          <button className="btn" style={{ padding: "5px 9px" }} aria-label="Remove" onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <div style={{ display: "flex", gap: 8 }}>
        <button className="btn" disabled={!d.triggers.length} onClick={() => setRows([...rows, { triggerKey: d.triggers[0]!.key, product: "", opener: "" }])}>+ Map a trigger</button>
        <button className="btn primary" disabled={rows.some((r) => r.product.length < 2 || r.opener.length < 5)} onClick={() => save(rows)}>Save plays</button>
      </div>
    </div>
  );
}

function AddVertical({ nodes, onDone }: { nodes: VerticalsData["nodes"]; onDone: (id: string, note: string) => void }) {
  const [parent, setParent] = useState(nodes.find((n) => n.level === "vertical")?.id ?? ""); const [name, setName] = useState("");
  const [naics, setNaics] = useState(""); const [syn, setSyn] = useState(""); const [unit, setUnit] = useState("");
  const add = useMutation({
    mutationFn: () => api<{ id: string; drafted: { ok: boolean; message: string } }>("/admin/verticals", { method: "POST", body: JSON.stringify({ parentId: parent, name, naics: list(naics), synonyms: list(syn), sizeUnit: unit || null }) }),
    onSuccess: (r) => onDone(r.id, r.drafted.message),
  });
  const parents = nodes.filter((n) => n.level !== "sub" && n.status === "published").sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="card" style={{ display: "grid", gridTemplateColumns: "150px minmax(0, 1fr)", gap: "10px 14px", alignItems: "center", fontSize: 14 }}>
      <div style={{ gridColumn: "1 / -1" }}><b style={{ fontSize: 16 }}>Add a vertical</b><div className="note">It starts with everything its parent says. Selverity then drafts what’s different, and you review each trait before reps see it.</div></div>
      <label className="note" htmlFor="n-parent">Under</label>
      <select id="n-parent" value={parent} onChange={(e) => setParent(e.target.value)} style={input}>{parents.map((n) => <option key={n.id} value={n.id}>{n.level === "vertical" ? `  ${n.name}` : n.name}</option>)}</select>
      <label className="note" htmlFor="n-name">Name</label><input id="n-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Boutique law firm" style={input} />
      <label className="note" htmlFor="n-naics">NAICS codes</label><input id="n-naics" value={naics} onChange={(e) => setNaics(e.target.value)} placeholder="Optional, comma separated" style={input} />
      <label className="note" htmlFor="n-syn">Also called</label><input id="n-syn" value={syn} onChange={(e) => setSyn(e.target.value)} placeholder="Words a CRM or website would use" style={input} />
      <label className="note" htmlFor="n-unit">Size measured in</label><input id="n-unit" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="Optional, e.g. lawyers" style={input} />
      <span /><div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button className="btn primary" disabled={!parent || name.trim().length < 2 || add.isPending} onClick={() => add.mutate()}>{add.isPending ? "Placing it and drafting…" : "Place it and draft"}</button>
        {add.error && <span className="error">{(add.error as Error).message}</span>}
      </div>
    </div>
  );
}
