import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LayoutItem, ResolvedSection } from "@verity/core";
import { api, moneyK, type ProposalView } from "../api";
import { ProposalPages } from "../components/ProposalPages";
import { Skeleton } from "../components/ui";

type Tab = "fix" | "pricing" | "sent";
type Fmt = "one" | "full";
type Line = { product: string; unit: string | null; qty: number; listPrice: number; discountPct: number; recurring: boolean };
const LAYOUT_NAMES: Record<string, string> = { numbers: "Numbers", chart: "Chart", quote: "Quote", text: "Text", tiles: "Tiles", table: "Table", timeline: "Timeline" };
const SOURCE: Record<string, [string, string]> = { deal: ["From the deal", "commit"], edited: ["Edited", "claimed"], library: ["From your library", "verified"], custom: ["Your own", "missing"] };

function Gauge({ truth, line }: { truth: number; line: number }) {
  const C = 2 * Math.PI * 34;
  const color = truth >= 80 ? "var(--green)" : truth >= line ? "var(--accent)" : "var(--amber)";
  return (
    <div style={{ position: "relative", width: 82, height: 82, flex: "0 0 82px" }}>
      <svg width="82" height="82" viewBox="0 0 82 82" role="img" aria-label={`${truth} percent of the proposal is in the buyer's words`}>
        <circle cx="41" cy="41" r="34" fill="none" stroke="#f1f5f9" strokeWidth="9" />
        <circle cx="41" cy="41" r="34" fill="none" stroke={color} strokeWidth="9" strokeLinecap="round" strokeDasharray={`${(truth / 100) * C} ${C}`} transform="rotate(-90 41 41)" style={{ transition: "stroke-dasharray .5s" }} />
        <line x1="41" y1="2" x2="41" y2="12" stroke="var(--ink)" strokeWidth="2" transform={`rotate(${line * 3.6} 41 41)`} />
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "var(--display)", fontSize: 20, fontWeight: 700 }}>{truth}%</div>
    </div>
  );
}

const toItems = (secs: ResolvedSection[]): LayoutItem[] => secs.map((s) => ({
  key: s.key, ...(s.hidden ? { hidden: true } : {}), ...(s.locked ? { locked: true } : {}), ...(s.heading ? { heading: s.heading } : {}), ...(s.text ? { text: s.text } : {}),
  layout: s.layout as LayoutItem["layout"], ...(s.key.startsWith("custom:") ? { title: s.name } : {}),
}));

export function ProposalPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["proposal", id], queryFn: () => api<ProposalView>(`/proposals/${id}`) });
  const set = (v: ProposalView) => { qc.setQueryData(["proposal", id], v); qc.invalidateQueries({ queryKey: ["proposals"] }); };
  const call = (path: string, method: string, body?: unknown) => api<ProposalView>(`/proposals/${id}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const [fmt, setFmt] = useState<Fmt>("one");
  const [highlight, setHighlight] = useState(true);
  const [editing, setEditing] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("fix");
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");
  const [draftText, setDraftText] = useState<{ key: string; heading: string; text: string } | null>(null);
  const fix = useMutation({ mutationFn: (key: string) => call(`/fixes/${key}`, "POST"), onSuccess: set });
  const patch = useMutation({ mutationFn: (b: Record<string, unknown>) => call("", "PATCH", b), onSuccess: set });
  const saveLines = useMutation({ mutationFn: (l: Line[]) => call("/lines", "PUT", l), onSuccess: set });
  const okDiscount = useMutation({ mutationFn: (reason: string) => call("/discount-approval", "POST", { reason }), onSuccess: set });
  const okSend = useMutation({ mutationFn: () => call("/send-approval", "POST"), onSuccess: set });
  const basis = useMutation({ mutationFn: (b: "initial" | "actual") => call("/forecast", "POST", { basis: b }), onSuccess: set });
  const layout = useMutation({ mutationFn: (items: LayoutItem[]) => call("/layout", "PUT", { format: fmt, items }), onSuccess: set });
  const assist = useMutation({
    mutationFn: (b: { key: string; action: string; instruction?: string }) => api<{ note: string; proposal: ProposalView }>(`/proposals/${id}/assist`, { method: "POST", body: JSON.stringify({ format: fmt, ...b }) }),
    onSuccess: (r) => { set(r.proposal); setNote(r.note); setInstruction(""); setDraftText(null); },
  });
  const send = useMutation({
    mutationFn: (recipients: { name: string; title: string | null }[]) =>
      api<{ version: number; links: { name: string; token: string }[] }>(`/proposals/${id}/send`, { method: "POST", body: JSON.stringify({ format: fmt, recipients }) }),
    onSuccess: (r) => { setSent(r); qc.invalidateQueries({ queryKey: ["proposal", id] }); qc.invalidateQueries({ queryKey: ["proposals"] }); },
  });
  const [lines, setLines] = useState<Line[] | null>(null);
  const [pov, setPov] = useState<{ price: string; days: string; scope: string } | null>(null);
  const [initial, setInitial] = useState("");
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState<{ name: string; title: string | null }[] | null>(null);
  const [sent, setSent] = useState<{ version: number; links: { name: string; token: string }[] } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const v = q.data;
  useEffect(() => {
    if (!v) return;
    setLines(v.lines.map((l) => ({ product: l.product, unit: l.unit, qty: l.qty, listPrice: l.list_price, discountPct: l.discount_pct, recurring: l.recurring })));
    setPov({ price: v.settings.povPrice?.toString() ?? "", days: v.settings.povDays?.toString() ?? "", scope: v.settings.povScope ?? "" });
    setInitial(v.forecastNumbers.initial?.toString() ?? "");
  }, [v?.lines, v?.settings, v?.forecastNumbers.initial]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isLoading) return <><Skeleton height={60} /><Skeleton height={700} /></>;
  if (q.error || !v) return <div className="error">{(q.error as Error)?.message}</div>;
  const d = v.draft;
  const F = v.formats[fmt];
  const secs = F.sections;
  const cur = secs.find((s) => s.key === sel) ?? null;
  const save = (next: ResolvedSection[]) => layout.mutate(toItems(next));
  const move = (i: number, dir: number) => { const j = i + dir; if (j < 0 || j >= secs.length) return; const n = secs.slice(); [n[i], n[j]] = [n[j]!, n[i]!]; save(n); };
  const update = (key: string, change: Partial<ResolvedSection>) => save(secs.map((s) => (s.key === key ? { ...s, ...change } : s)));
  const addSection = (key: string, name: string) => {
    const k = key === "custom" ? `custom:${Math.random().toString(36).slice(2, 10)}` : key;
    layout.mutate([...toItems(secs), { key: k, ...(key === "custom" ? { title: name, layout: "text" as const } : {}) }]);
    setAdding(false); setSel(k);
  };
  const addable = [
    ...v.sectionCatalog.filter((c) => !secs.some((s) => s.key === c.key)).map((c) => ({ key: c.key, name: c.name, from: "Built from the deal" })),
    ...v.library.filter((l) => !secs.some((s) => s.key === `lib:${l.id}`)).map((l) => ({ key: `lib:${l.id}`, name: l.title, from: "Your company's library" })),
    { key: "custom", name: "Blank section", from: "Write your own" },
  ];
  const link = (token: string) => `${window.location.origin}/p/${token}`;
  const copy = async (token: string) => { try { await navigator.clipboard.writeText(link(token)); setCopied(token); } catch { setCopied(null); } };
  const blocked = v.gates.send ?? v.gates.discount;
  const gateLine = d.truth >= 80 ? "Strong. Send it." : d.truth >= v.sendLine ? "OK to send. A fix or two makes it strong." : `Below ${v.sendLine}%. A manager needs to OK it.`;
  const err = [fix, patch, saveLines, okDiscount, okSend, send, basis, layout, assist].map((x) => x.error as Error | null).find(Boolean);
  const dirtyLines = lines && JSON.stringify(lines) !== JSON.stringify(v.lines.map((l) => ({ product: l.product, unit: l.unit, qty: l.qty, listPrice: l.list_price, discountPct: l.discount_pct, recurring: l.recurring })));
  const setLine = (i: number, k: keyof Line, val: string | boolean) => setLines((ls) => ls!.map((l, j) => j !== i ? l : { ...l, [k]: typeof val === "boolean" || k === "product" || k === "unit" ? val : Number(val) || 0 }));
  const fn = v.forecastNumbers;
  const fill = F.fill ?? 0;
  const es = cur ? (draftText?.key === cur.key ? draftText : { key: cur.key, heading: cur.heading ?? "", text: cur.text ?? "" }) : null;
  const canText = !!cur && (cur.layout === "text" || cur.key.startsWith("custom:") || !!cur.library);

  return (
    <>
      <div className="page-head no-print">
        <div>
          <div className="crumb"><Link to="/proposals">Proposals</Link> / <Link to={`/deals/${v.dealId}`}>{v.dealName}</Link>{v.versions[0] ? ` · version ${v.versions[0].version} sent ${v.versions[0].sentAt}` : " · not sent yet"}</div>
          <h1>{v.accountName ?? v.dealName} proposal</h1>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <div className="seg" role="tablist" aria-label="Format">
            {([["one", "Executive one-pager"], ["full", "Full proposal"]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={fmt === k} onClick={() => { setFmt(k); setSel(null); setAdding(false); }}>{l}</button>)}
          </div>
          <label className="note" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={highlight} onChange={(e) => setHighlight(e.target.checked)} />Show sources</label>
          {v.canEdit && <button className={`btn${editing ? " primary" : ""}`} onClick={() => { setEditing(!editing); setSel(null); setAdding(false); }}>{editing ? "Done editing" : "Edit"}</button>}
          <button className="btn" onClick={() => window.print()}>Download PDF</button>
          {v.canEdit && <button className="btn primary" disabled={!!blocked} title={blocked ?? undefined} onClick={() => { setSending(v.suggestedRecipients.map((r) => ({ ...r }))); setSent(null); setEditing(false); }}>
            {v.gates.discount ? "Discount needs a manager's OK" : v.gates.send ? "Needs a manager's OK" : fmt === "one" ? "Send the one-pager" : "Send the full proposal"}</button>}
        </div>
      </div>
      {err && <div className="error no-print">{err.message}</div>}

      <div className="row" style={{ alignItems: "flex-start", gap: 18 }}>
        {editing && (
          <aside className="card no-print" style={{ flex: "1 1 220px", maxWidth: 260, padding: 12, display: "flex", flexDirection: "column", gap: 4, position: "sticky", top: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "2px 4px 6px" }}><span className="lbl">{fmt === "one" ? "One-pager sections" : "Full proposal sections"}</span><span className="note">{secs.filter((s) => !s.hidden).length} shown</span></div>
            {fmt === "one" && (
              <div style={{ padding: "0 4px 8px", display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ height: 8, borderRadius: 999, background: "#f1f5f9", overflow: "hidden" }}><div style={{ height: "100%", width: `${Math.min(100, fill)}%`, background: fill > 100 ? "var(--red)" : "var(--green)" }} /></div>
                <span style={{ fontSize: 12, fontWeight: 600, color: fill > 100 ? "var(--red)" : "var(--green)" }}>{fill > 100 ? "Too long for one page. Hide a section or shorten one." : `Fits on one page (${fill}% full)`}</span>
              </div>
            )}
            {secs.map((s, i) => (
              <div key={s.key} className={`outline-row${sel === s.key ? " on" : ""}`} style={{ opacity: s.hidden ? 0.5 : 1 }}>
                <button onClick={() => setSel(s.key)} style={{ flex: "1 1 auto", minWidth: 0, textAlign: "left", background: "none", border: 0, padding: "4px 2px", display: "flex", flexDirection: "column", gap: 3 }}>
                  <span style={{ fontSize: 14, fontWeight: 600 }}>{s.name}</span>
                  <span><span className={`pill ${SOURCE[s.source]![1]}`} style={{ fontSize: 11, padding: "2px 7px" }}>{s.required ? "Required" : SOURCE[s.source]![0]}</span></span>
                </button>
                <button className="ico" aria-label={`Move ${s.name} up`} disabled={layout.isPending} onClick={() => move(i, -1)}>↑</button>
                <button className="ico" aria-label={`Move ${s.name} down`} disabled={layout.isPending} onClick={() => move(i, 1)}>↓</button>
                <button className="ico" aria-label={s.hidden ? `Show ${s.name}` : `Hide ${s.name}`} disabled={layout.isPending || (s.required && fmt === "full")} title={s.required ? "Your company requires this section" : undefined}
                  onClick={() => update(s.key, { hidden: !s.hidden })}>{s.hidden ? "◌" : "●"}</button>
              </div>
            ))}
            <button className="btn" style={{ marginTop: 6, justifyContent: "center" }} onClick={() => setAdding(!adding)}>+ Add a section</button>
            {adding && (
              <div className="tile accent" style={{ padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                {addable.map((a) => (
                  <button key={a.key} className="tile" style={{ textAlign: "left", padding: "8px 10px", cursor: "pointer" }} onClick={() => addSection(a.key, a.name)}>
                    <b style={{ fontSize: 13 }}>{a.name}</b><div className="note" style={{ fontSize: 12 }}>{a.from}</div>
                  </button>
                ))}
              </div>
            )}
          </aside>
        )}

        <div className="doc-card" style={{ flex: "999 1 440px", minWidth: 0 }}>
          <ProposalPages brand={v.brand} format={fmt} facts={F.facts} sections={secs} segs={v.segs} highlight={highlight} buyer={v.accountName ?? undefined}
            selected={editing ? sel : null} onSelect={editing ? (k) => { setSel(k); setNote(null); setDraftText(null); } : undefined} />
        </div>

        <aside className="no-print panel" style={{ flex: "1 1 270px", maxWidth: 340, minWidth: 0, display: "flex", flexDirection: "column", gap: 14, position: "sticky", top: 16 }}>
          {editing ? (
            !cur || !es ? <div className="card empty">Click a section on the page, or in the list, to change it.</div> : (
              <div className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
                <b style={{ fontSize: 15 }}>{cur.name}</b>
                <label className="field" style={{ fontSize: 12 }}>Heading
                  <input value={es.heading} placeholder="Selverity's heading" onChange={(e) => setDraftText({ ...es, heading: e.target.value })} />
                </label>
                {cur.layouts.length > 1 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}><span className="lbl">Layout</span>
                    <div className="seg" role="tablist" aria-label="Layout" style={{ flexWrap: "wrap" }}>{cur.layouts.map((l) => <button key={l} role="tab" aria-selected={cur.layout === l} disabled={layout.isPending} onClick={() => update(cur.key, { layout: l })}>{LAYOUT_NAMES[l]}</button>)}</div>
                  </div>
                )}
                {canText && (
                  <label className="field" style={{ fontSize: 12 }}>Words
                    <textarea rows={6} value={es.text} placeholder={cur.library?.body ?? ((v.segs[cur.key] ?? []).map((g) => g.text).join(" ") || "Write this section")} onChange={(e) => setDraftText({ ...es, text: e.target.value })} />
                  </label>
                )}
                {draftText?.key === cur.key && (
                  <div style={{ display: "flex", gap: 8 }}>
                    <button className="btn primary" disabled={layout.isPending} onClick={() => { update(cur.key, { heading: draftText.heading.trim() || null, text: draftText.text.trim() || null }); setDraftText(null); }}>Save</button>
                    <button className="btn" onClick={() => setDraftText(null)}>Cancel</button>
                  </div>
                )}
                {(cur.heading || cur.text) && !cur.key.startsWith("custom:") && <button className="linkish" style={{ alignSelf: "flex-start" }} onClick={() => update(cur.key, { heading: null, text: null })}>Go back to Selverity's version</button>}
                <label className="note" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}><input type="checkbox" checked={cur.locked} onChange={() => update(cur.key, { locked: !cur.locked })} style={{ marginTop: 3 }} />Keep my wording. Numbers on the page still update when the value model or quote changes.</label>
                <div style={{ borderTop: "1px solid var(--line)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                  <span className="lbl">Ask Selverity</span>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button className="btn" disabled={assist.isPending} onClick={() => assist.mutate({ key: cur.key, action: "shorter" })}>Shorter</button>
                    <button className="btn" disabled={assist.isPending} onClick={() => assist.mutate({ key: cur.key, action: "buyer_words" })}>Use the buyer's words</button>
                    {cur.layouts.includes("chart") && <button className="btn" disabled={assist.isPending} onClick={() => assist.mutate({ key: cur.key, action: "chart" })}>Show as a chart</button>}
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input aria-label="Tell Selverity what to change" placeholder="e.g. Lead with the deadline" value={instruction} onChange={(e) => setInstruction(e.target.value)} />
                    <button className="btn primary" disabled={!instruction.trim() || assist.isPending} onClick={() => assist.mutate({ key: cur.key, action: "rewrite", instruction })}>{assist.isPending ? "…" : "Rewrite"}</button>
                  </div>
                  <span className="note" style={{ fontSize: 12 }}>Selverity only uses what's in the deal and never changes a number or a quote.</span>
                  {note && <div className="success" style={{ fontWeight: 500, fontSize: 13 }}>{note}</div>}
                </div>
              </div>
            )
          ) : (
            <>
              <div className="card" style={{ display: "flex", gap: 12, alignItems: "center", padding: 14 }}>
                <Gauge truth={d.truth} line={v.sendLine} />
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <b style={{ fontSize: 14 }}>{gateLine}</b>
                  <span className="note" style={{ fontSize: 12 }}>How much is in the buyer's own words. The tick is the {v.sendLine}% send line.</span>
                  {v.gates.discount && <button className="linkish" style={{ textAlign: "left" }} onClick={() => setTab("pricing")}>{v.gates.discount}</button>}
                </div>
              </div>
              {v.canApprove && v.gates.send && <button className="btn primary" disabled={okSend.isPending} onClick={() => okSend.mutate()}>OK {v.owner.split(" ")[0]} to send it at {d.truth}%</button>}

              <div className="card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}><span className="lbl">Forecast</span>
                  <span className={`pill ${fn.basis === "actual" ? "verified" : fn.basis === "initial" ? "claimed" : "missing"}`}>{fn.basis === "actual" ? "Actual" : fn.basis === "initial" ? "Initial" : "Deal amount"}</span></div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <div className="tile" style={{ padding: 10, borderWidth: 2, borderColor: fn.basis === "initial" ? "var(--orange)" : "var(--line)" }}>
                    <div className="note" style={{ fontSize: 12 }}>Initial · one-pager</div>
                    {v.canEdit ? <input aria-label="Starting number" inputMode="numeric" value={initial} placeholder={String(fn.actual)} onChange={(e) => setInitial(e.target.value.replace(/[^0-9]/g, ""))}
                      onBlur={() => { const n = Number(initial); if (initial && n !== fn.initial) patch.mutate({ initialAmount: n }); }} style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 18, padding: "4px 6px" }} />
                      : <div style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 20 }}>{fn.initial ? moneyK(fn.initial) : "—"}</div>}
                  </div>
                  <div className="tile" style={{ padding: 10, borderWidth: 2, borderColor: fn.basis === "actual" ? "var(--green)" : "var(--line)" }}>
                    <div className="note" style={{ fontSize: 12 }}>Actual · full proposal</div>
                    <div style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 20 }}>{moneyK(fn.actual)}</div>
                    <div className="note" style={{ fontSize: 11 }}>priced from the quote</div>
                  </div>
                </div>
                <span className="note" style={{ fontSize: 13 }}>
                  {fn.basis === "actual" ? `The forecast uses the full proposal's ${moneyK(fn.actual)}${fn.initial ? `, ${moneyK(Math.abs(fn.actual - fn.initial))} ${fn.actual >= fn.initial ? "above" : "below"} the first estimate` : ""}.`
                    : fn.basis === "initial" ? `The forecast uses the one-pager's ${moneyK(fn.initial ?? 0)} until the full proposal is priced and sent.`
                    : `The forecast uses the deal amount, ${moneyK(fn.dealAmount)}. Sending the one-pager sets the initial number; sending the full proposal sets the actual.`}
                </span>
                {v.canEdit && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {fn.basis !== "initial" && fn.initial !== null && <button className="btn" disabled={basis.isPending} onClick={() => basis.mutate("initial")}>Forecast the initial</button>}
                    {fn.basis !== "actual" && <button className="btn" disabled={basis.isPending} onClick={() => basis.mutate("actual")}>Forecast the actual</button>}
                  </div>
                )}
              </div>

              {sending && (
                <div className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
                  {sent ? (
                    <>
                      <b>Version {sent.version} is ready. Send each person their own link.</b>
                      <span className="note">Selverity doesn't email it for you. Each link shows you what that person reads.</span>
                      {sent.links.map((l) => (
                        <div key={l.token} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          <span style={{ flex: "1 1 120px", fontWeight: 600 }}>{l.name}</span>
                          <button className="btn" onClick={() => copy(l.token)}>{copied === l.token ? "Copied" : "Copy link"}</button>
                        </div>
                      ))}
                      <button className="btn" onClick={() => { setSending(null); setTab("sent"); }}>Done</button>
                    </>
                  ) : (
                    <>
                      <b>Send the {fmt === "one" ? "one-pager" : "full proposal"} to</b>
                      {sending.map((r, i) => (
                        <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 6 }}>
                          <input aria-label="Name" placeholder="Name" value={r.name} onChange={(e) => setSending(sending.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
                          <input aria-label="Title" placeholder="Title" value={r.title ?? ""} onChange={(e) => setSending(sending.map((x, j) => j === i ? { ...x, title: e.target.value } : x))} />
                          <button className="btn" aria-label={`Remove ${r.name || "person"}`} onClick={() => setSending(sending.filter((_, j) => j !== i))}>✕</button>
                        </div>
                      ))}
                      <button className="linkish" style={{ alignSelf: "flex-start" }} onClick={() => setSending([...sending, { name: "", title: null }])}>Add a person</button>
                      <span className="note" style={{ fontSize: 12 }}>{fmt === "one" ? "Sending the one-pager forecasts its initial number until the full proposal goes out." : "Sending the full proposal forecasts its priced actual."}</span>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button className="btn primary" disabled={send.isPending || !sending.some((r) => r.name.trim())} onClick={() => send.mutate(sending.filter((r) => r.name.trim()))}>Make the links</button>
                        <button className="btn" onClick={() => setSending(null)}>Cancel</button>
                      </div>
                    </>
                  )}
                </div>
              )}

              <div className="seg" role="tablist" aria-label="Panel" style={{ display: "flex" }}>
                {([["fix", "Fix"], ["pricing", "Pricing"], ["sent", "After send"]] as const).map(([k, label]) => (
                  <button key={k} role="tab" aria-selected={tab === k} style={{ flex: 1 }} onClick={() => setTab(k)}>{label}</button>
                ))}
              </div>

              {tab === "fix" && (
                d.fixes.length === 0 ? <div className="card empty">Nothing to fix. Every line is backed by the buyer.</div> : d.fixes.map((f) => (
                  <div key={f.key} className="card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><b style={{ fontSize: 14, lineHeight: 1.35 }}>{f.title}</b><span style={{ fontWeight: 700, color: "var(--green)", whiteSpace: "nowrap" }}>+{f.gain}%</span></div>
                    {f.asked ? <span className="note">Asked {f.asked}. The note is on Today; the score moves when {f.to?.split(" ")[0] ?? "they"} answer{f.to ? "s" : ""}.</span>
                      : v.canEdit && <button className="btn primary" style={{ alignSelf: "flex-start" }} disabled={fix.isPending} onClick={() => fix.mutate(f.key)}>
                          {f.action === "use_quote" ? `Use ${f.to?.split(" ")[0]}'s words` : `Draft the ask to ${f.to?.split(" ")[0] ?? "them"}`}</button>}
                  </div>
                ))
              )}

              {tab === "pricing" && lines && pov && (
                <div className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
                  <label style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                    <input type="checkbox" checked={v.settings.phased} disabled={!v.canEdit || patch.isPending || (!v.settings.phased && (!pov.price || !pov.days))}
                      onChange={(e) => patch.mutate({ phased: e.target.checked, povPrice: Number(pov.price) || null, povDays: Number(pov.days) || null, povScope: pov.scope })} style={{ width: 18, height: 18, marginTop: 2 }} />
                    <span><b style={{ fontSize: 14 }}>Offer a phased start</b><div className="note">Adds "Prove the value" and "Realize the value" to the pricing. Off unless you choose it.</div></span>
                  </label>
                  {v.canEdit && (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                      <label className="field" style={{ fontSize: 12 }}>Step 1 price<input inputMode="numeric" value={pov.price} onChange={(e) => setPov({ ...pov, price: e.target.value })} /></label>
                      <label className="field" style={{ fontSize: 12 }}>Days<input inputMode="numeric" value={pov.days} onChange={(e) => setPov({ ...pov, days: e.target.value })} /></label>
                      <label className="field" style={{ fontSize: 12, gridColumn: "1 / -1" }}>What step 1 covers<input value={pov.scope} onChange={(e) => setPov({ ...pov, scope: e.target.value })} /></label>
                      <button className="btn" style={{ gridColumn: "1 / -1", justifySelf: "start" }} disabled={patch.isPending} onClick={() => patch.mutate({ povPrice: Number(pov.price) || null, povDays: Number(pov.days) || null, povScope: pov.scope })}>Save step 1</button>
                    </div>
                  )}
                  <div style={{ borderTop: "1px solid var(--line)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div className="lbl">Quote for the full proposal</div>
                    {lines.map((l, i) => (
                      <div key={i} className="tile" style={{ padding: 10, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                        <input aria-label="Product" value={l.product} disabled={!v.canEdit} onChange={(e) => setLine(i, "product", e.target.value)} style={{ gridColumn: "1 / -1", fontWeight: 600 }} />
                        <label className="field" style={{ fontSize: 12 }}>Qty<input inputMode="decimal" value={l.qty} disabled={!v.canEdit} onChange={(e) => setLine(i, "qty", e.target.value)} /></label>
                        <label className="field" style={{ fontSize: 12 }}>List price<input inputMode="decimal" value={l.listPrice} disabled={!v.canEdit} onChange={(e) => setLine(i, "listPrice", e.target.value)} /></label>
                        <label className="field" style={{ fontSize: 12 }}>Discount %<input inputMode="decimal" value={l.discountPct} disabled={!v.canEdit} onChange={(e) => setLine(i, "discountPct", e.target.value)} style={l.discountPct > v.discountLimit ? { borderColor: "var(--amber)" } : undefined} /></label>
                        <div style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", gap: 4 }}>
                          <b>{moneyK(l.qty * l.listPrice * (1 - l.discountPct / 100))}{l.recurring ? " / yr" : " once"}</b>
                          {v.canEdit && <label className="note" style={{ display: "flex", gap: 6 }}><input type="checkbox" checked={!l.recurring} onChange={(e) => setLine(i, "recurring", !e.target.checked)} />One-time</label>}
                        </div>
                      </div>
                    ))}
                    {v.canEdit && (
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button className="btn" onClick={() => setLines([...lines, { product: "New item", unit: null, qty: 1, listPrice: 0, discountPct: 0, recurring: true }])}>Add a line</button>
                        {dirtyLines && <button className="btn primary" disabled={saveLines.isPending} onClick={() => saveLines.mutate(lines)}>Save the quote</button>}
                      </div>
                    )}
                  </div>
                  {v.gates.discount && (
                    <div className="tile" style={{ background: "var(--amber-bg)", borderColor: "#fde68a", fontSize: 13, display: "flex", flexDirection: "column", gap: 8 }}>
                      {v.gates.discount}
                      {v.canApprove && <>
                        <input aria-label="Reason for the discount" placeholder="Why, e.g. matches their 2-year commitment" value={reason} onChange={(e) => setReason(e.target.value)} />
                        <button className="btn primary" style={{ alignSelf: "flex-start" }} disabled={reason.trim().length < 3 || okDiscount.isPending} onClick={() => okDiscount.mutate(reason.trim())}>Approve {d.totals.maxDiscount}%</button>
                      </>}
                    </div>
                  )}
                  {v.gates.discountApprovedBy && <div className="note">{d.totals.maxDiscount}% approved by {v.gates.discountApprovedBy.name}: "{v.gates.discountApprovedBy.reason}"</div>}
                </div>
              )}

              {tab === "sent" && (
                !v.activity ? <div className="card empty">Not sent yet. Once it is, you'll see who read what here.</div> : (
                  <div className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
                    <span className="note">{v.activity.format === "one" ? "One-pager" : "Full proposal"} v{v.activity.version} sent {v.activity.sentAt} at {v.activity.truth}% · {v.activity.opens} opens · {v.activity.people} people</span>
                    {v.activity.moves.map((x, i) => <div key={i} style={{ background: "var(--accent-soft)", borderRadius: 10, padding: 12, fontSize: 14, lineHeight: 1.45 }}><b>Next move:</b> {x.text}</div>)}
                    <div className="lbl">What they read</div>
                    {v.activity.heat.map((h) => (
                      <div key={h.key} style={{ display: "grid", gridTemplateColumns: "110px 1fr auto", gap: 8, alignItems: "center", fontSize: 13 }}>
                        <span>{h.name}</span>
                        <div style={{ height: 8, borderRadius: 999, background: "#f1f5f9", overflow: "hidden" }}><div style={{ width: `${Math.min(100, h.reads * 20)}%`, height: "100%", background: "var(--accent)" }} /></div>
                        <span className="note">{h.reads ? `${h.reads} · ${h.who.join(", ")}` : "—"}</span>
                      </div>
                    ))}
                    <div className="lbl">Activity</div>
                    {v.activity.feed.map((e, i) => <div key={i} style={{ display: "flex", gap: 10, fontSize: 14, borderTop: "1px solid var(--line)", paddingTop: 8 }}><span className="note" style={{ width: 48, flex: "0 0 48px" }}>{e.when}</span><span>{e.what}</span></div>)}
                    <div className="lbl">Links</div>
                    {v.activity.recipients.map((r) => (
                      <div key={r.token} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14, flexWrap: "wrap" }}>
                        <span style={{ flex: "1 1 140px" }}>{r.name}{r.sharedBy ? <span className="note"> · shared by {r.sharedBy.split(" ")[0]}</span> : null}{!r.opened && <span className="note"> · not opened</span>}</span>
                        <a className="btn" href={`${link(r.token)}?preview=1`} target="_blank" rel="noreferrer">View as {r.name.split(" ")[0]}</a>
                      </div>
                    ))}
                    {v.versions.length > 1 && <div className="note">Earlier: {v.versions.slice(1).map((x) => `v${x.version} ${x.sentAt} at ${x.truth}%`).join(" · ")}</div>}
                  </div>
                )
              )}
            </>
          )}
        </aside>
      </div>
    </>
  );
}
