import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, moneyK, type ProposalView } from "../api";
import { ProposalDoc } from "../components/ProposalDoc";
import { Skeleton } from "../components/ui";

type Tab = "fix" | "pricing" | "sent";
type Line = { product: string; unit: string | null; qty: number; listPrice: number; discountPct: number; recurring: boolean };

/** The gauge: how much of the proposal is in the buyer's own words, with a tick at the send line. */
function Gauge({ truth, line }: { truth: number; line: number }) {
  const C = 2 * Math.PI * 40;
  const color = truth >= 80 ? "var(--green)" : truth >= line ? "var(--accent)" : "var(--amber)";
  return (
    <div style={{ position: "relative", width: 96, height: 96, flex: "0 0 96px" }}>
      <svg width="96" height="96" viewBox="0 0 96 96" role="img" aria-label={`${truth} percent of the proposal is in the buyer's words`}>
        <circle cx="48" cy="48" r="40" fill="none" stroke="#eeeee9" strokeWidth="10" />
        <circle cx="48" cy="48" r="40" fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${(truth / 100) * C} ${C}`} transform="rotate(-90 48 48)" style={{ transition: "stroke-dasharray .5s" }} />
        <line x1="48" y1="2" x2="48" y2="14" stroke="var(--ink)" strokeWidth="2" transform={`rotate(${line * 3.6} 48 48)`} />
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "var(--display)", fontSize: 24, fontWeight: 700 }}>{truth}%</div>
    </div>
  );
}

export function ProposalPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["proposal", id], queryFn: () => api<ProposalView>(`/proposals/${id}`) });
  const set = (v: ProposalView) => { qc.setQueryData(["proposal", id], v); qc.invalidateQueries({ queryKey: ["proposals"] }); };
  const call = (path: string, method: string, body?: unknown) => api<ProposalView>(`/proposals/${id}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const fix = useMutation({ mutationFn: (key: string) => call(`/fixes/${key}`, "POST"), onSuccess: set });
  const patch = useMutation({ mutationFn: (b: Record<string, unknown>) => call("", "PATCH", b), onSuccess: set });
  const saveLines = useMutation({ mutationFn: (l: Line[]) => call("/lines", "PUT", l), onSuccess: set });
  const sync = useMutation({ mutationFn: () => call("/sync-forecast", "POST"), onSuccess: set });
  const okDiscount = useMutation({ mutationFn: (reason: string) => call("/discount-approval", "POST", { reason }), onSuccess: set });
  const okSend = useMutation({ mutationFn: () => call("/send-approval", "POST"), onSuccess: set });
  const send = useMutation({
    mutationFn: (recipients: { name: string; title: string | null; email: string | null }[]) =>
      api<{ version: number; links: { name: string; token: string }[] }>(`/proposals/${id}/send`, { method: "POST", body: JSON.stringify({ recipients: recipients.map((r) => ({ ...r, email: r.email || null })) }) }),
    onSuccess: (r) => { setSent(r); qc.invalidateQueries({ queryKey: ["proposal", id] }); qc.invalidateQueries({ queryKey: ["proposals"] }); },
  });
  const [tab, setTab] = useState<Tab>("fix");
  const [lines, setLines] = useState<Line[] | null>(null);
  const [pov, setPov] = useState<{ price: string; days: string; scope: string } | null>(null);
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState<{ name: string; title: string | null; email: string | null }[] | null>(null);
  const [sent, setSent] = useState<{ version: number; links: { name: string; token: string }[] } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const v = q.data;
  useEffect(() => {
    if (!v) return;
    setLines(v.lines.map((l) => ({ product: l.product, unit: l.unit, qty: l.qty, listPrice: l.list_price, discountPct: l.discount_pct, recurring: l.recurring })));
    setPov({ price: v.settings.povPrice?.toString() ?? "", days: v.settings.povDays?.toString() ?? "", scope: v.settings.povScope ?? "" });
  }, [v?.lines, v?.settings]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isLoading) return <><Skeleton height={60} /><Skeleton height={600} /></>;
  if (q.error || !v) return <div className="error">{(q.error as Error)?.message}</div>;
  const d = v.draft;
  const link = (token: string) => `${window.location.origin}/p/${token}`;
  const copy = async (token: string) => { try { await navigator.clipboard.writeText(link(token)); setCopied(token); } catch { setCopied(null); } };
  const blocked = v.gates.send ?? v.gates.discount;
  const gateLine = d.truth >= 80 ? "Strong. Send it." : d.truth >= v.sendLine ? "OK to send. A fix or two makes it strong." : `Below ${v.sendLine}%. A manager needs to OK it.`;
  const err = [fix, patch, saveLines, sync, okDiscount, okSend, send].map((m) => m.error as Error | null).find(Boolean);
  const dirtyLines = lines && JSON.stringify(lines) !== JSON.stringify(v.lines.map((l) => ({ product: l.product, unit: l.unit, qty: l.qty, listPrice: l.list_price, discountPct: l.discount_pct, recurring: l.recurring })));
  const setLine = (i: number, k: keyof Line, val: string | boolean) => setLines((ls) => ls!.map((l, j) => j !== i ? l : { ...l, [k]: typeof val === "boolean" || k === "product" || k === "unit" ? val : Number(val) || 0 }));

  return (
    <>
      <div className="page-head no-print">
        <div>
          <div className="crumb"><Link to="/proposals">Proposals</Link> / <Link to={`/deals/${v.dealId}`}>{v.dealName}</Link>{v.versions[0] ? ` · version ${v.versions[0].version} sent ${v.versions[0].sentAt}` : " · not sent yet"}</div>
          <h1>{v.accountName ?? v.dealName} proposal</h1>
          <div className="note">Drafted by Verity from the account plan, the demo story, the value model, the quote and the mutual plan. It updates as they change.</div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="btn" onClick={() => window.print()}>Download PDF</button>
          {v.canEdit && <button className="btn primary" disabled={!!blocked} title={blocked ?? undefined} onClick={() => { setSending(v.suggestedRecipients.map((r) => ({ ...r, email: "" }))); setSent(null); }}>{v.gates.discount ? "Discount needs a manager's OK" : v.gates.send ? "Needs a manager's OK" : `Send to ${v.accountName ?? "the buyer"}`}</button>}
        </div>
      </div>
      {err && <div className="error no-print">{err.message}</div>}

      <div className="row" style={{ alignItems: "flex-start" }}>
        <div className="card doc-card" style={{ flex: "999 1 560px", minWidth: 0, padding: "36px 40px" }}>
          {editingTitle !== null ? (
            <div className="no-print" style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
              <input aria-label="Headline" value={editingTitle} onChange={(e) => setEditingTitle(e.target.value)} style={{ flex: "1 1 300px" }} />
              <button className="btn primary" onClick={() => { patch.mutate({ title: editingTitle }); setEditingTitle(null); }}>Save</button>
              <button className="btn" onClick={() => setEditingTitle(null)}>Cancel</button>
            </div>
          ) : v.canEdit && <button className="linkish no-print" style={{ float: "right" }} onClick={() => setEditingTitle(v.settings.title ?? d.title)}>Edit headline</button>}
          <ProposalDoc title={d.title} preparedFor={d.preparedFor} sections={d.sections} highlight />
        </div>

        <aside className="no-print panel" style={{ flex: "1 1 300px", maxWidth: 380, minWidth: 0, display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="card" style={{ display: "flex", gap: 14, alignItems: "center", padding: 18 }}>
            <Gauge truth={d.truth} line={v.sendLine} />
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <b style={{ fontSize: 15 }}>{gateLine}</b>
              <span className="note">How much of this proposal is in the buyer's own words. The tick is the {v.sendLine}% send line.</span>
              {v.gates.sendApprovedBy && <span className="note">OK'd to send by {v.gates.sendApprovedBy}.</span>}
              {v.gates.discount && <button className="linkish" style={{ alignSelf: "flex-start", textAlign: "left" }} onClick={() => setTab("pricing")}>{v.gates.discount}</button>}
            </div>
          </div>
          {v.canApprove && v.gates.send && <button className="btn primary" disabled={okSend.isPending} onClick={() => okSend.mutate()}>OK {v.owner.split(" ")[0]} to send it at {d.truth}%</button>}

          {sending && (
            <div className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
              {sent ? (
                <>
                  <b>Version {sent.version} is ready. Send each person their own link.</b>
                  <span className="note">Verity doesn't email it for you. Each link shows you what that person reads.</span>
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
                  <b>Who should get it?</b>
                  {sending.map((r, i) => (
                    <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 6 }}>
                      <input aria-label="Name" placeholder="Name" value={r.name} onChange={(e) => setSending(sending.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
                      <input aria-label="Title" placeholder="Title" value={r.title ?? ""} onChange={(e) => setSending(sending.map((x, j) => j === i ? { ...x, title: e.target.value } : x))} />
                      <button className="btn" aria-label={`Remove ${r.name || "person"}`} onClick={() => setSending(sending.filter((_, j) => j !== i))}>✕</button>
                    </div>
                  ))}
                  <button className="linkish" style={{ alignSelf: "flex-start" }} onClick={() => setSending([...sending, { name: "", title: null, email: null }])}>Add a person</button>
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
                {f.asked ? <span className="note">Asked {f.asked}. The draft note is on Today; the score moves when {f.to?.split(" ")[0] ?? "they"} answer{f.to ? "s" : ""}.</span>
                  : v.canEdit && <button className="btn primary" style={{ alignSelf: "flex-start" }} disabled={fix.isPending} onClick={() => fix.mutate(f.key)}>
                      {f.action === "use_quote" ? `Use ${f.to?.split(" ")[0]}'s words` : `Draft the ask to ${f.to?.split(" ")[0] ?? "them"}`}</button>}
                {f.action === "use_quote" && !f.asked && <span className="note">{f.ask}</span>}
              </div>
            ))
          )}

          {tab === "pricing" && lines && pov && (
            <div className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
              <label style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                <input type="checkbox" checked={v.settings.phased} disabled={!v.canEdit || patch.isPending || (!v.settings.phased && (!pov.price || !pov.days))}
                  onChange={(e) => patch.mutate({ phased: e.target.checked, povPrice: Number(pov.price) || null, povDays: Number(pov.days) || null, povScope: pov.scope })} style={{ width: 18, height: 18, marginTop: 2 }} />
                <span><b style={{ fontSize: 14 }}>Offer a phased start</b><div className="note">Adds "Prove the value" and "Realize the value" to the proposal. Off unless you choose it.</div></span>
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
                <div className="lbl">Quote</div>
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
                <div className="tile" style={{ background: "var(--amber-bg)", borderColor: "#ecd3a3", fontSize: 13, display: "flex", flexDirection: "column", gap: 8 }}>
                  {v.gates.discount}
                  {v.canApprove && <>
                    <input aria-label="Reason for the discount" placeholder="Why, e.g. matches their 2-year commitment" value={reason} onChange={(e) => setReason(e.target.value)} />
                    <button className="btn primary" style={{ alignSelf: "flex-start" }} disabled={reason.trim().length < 3 || okDiscount.isPending} onClick={() => okDiscount.mutate(reason.trim())}>Approve {d.totals.maxDiscount}%</button>
                  </>}
                </div>
              )}
              {v.gates.discountApprovedBy && <div className="note">{d.totals.maxDiscount}% approved by {v.gates.discountApprovedBy.name}: "{v.gates.discountApprovedBy.reason}"</div>}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 14 }}>
                <span>Forecast <b>{moneyK(v.forecast.dealAmount)}</b> · quote <b>{moneyK(v.forecast.quoteAnnual)}</b></span>
                {v.forecast.inSync ? <span className="pill verified">In sync</span> : v.canEdit && <button className="btn primary" disabled={sync.isPending} onClick={() => sync.mutate()}>Update the forecast</button>}
              </div>
            </div>
          )}

          {tab === "sent" && (
            !v.activity ? <div className="card empty">Not sent yet. Once it is, you'll see who read what here.</div> : (
              <div className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
                <span className="note">Version {v.activity.version} sent {v.activity.sentAt} at {v.activity.truth}% · {v.activity.opens} opens · {v.activity.people} people</span>
                {v.activity.moves.map((m, i) => (
                  <div key={i} style={{ background: "var(--accent-soft)", borderRadius: 10, padding: 12, fontSize: 14, lineHeight: 1.45 }}><b>Next move:</b> {m.text}</div>
                ))}
                <div className="lbl">What they read</div>
                {v.activity.heat.map((h) => (
                  <div key={h.key} style={{ display: "grid", gridTemplateColumns: "110px 1fr auto", gap: 8, alignItems: "center", fontSize: 13 }}>
                    <span>{h.name}</span>
                    <div style={{ height: 8, borderRadius: 999, background: "#eeeee9", overflow: "hidden" }}><div style={{ width: `${Math.min(100, h.reads * 20)}%`, height: "100%", background: "var(--accent)" }} /></div>
                    <span className="note">{h.reads ? `${h.reads} · ${h.who.join(", ")}` : "—"}</span>
                  </div>
                ))}
                <div className="lbl">Activity</div>
                {v.activity.feed.map((e, i) => (
                  <div key={i} style={{ display: "flex", gap: 10, fontSize: 14, borderTop: "1px solid var(--line)", paddingTop: 8 }}><span className="note" style={{ width: 48, flex: "0 0 48px" }}>{e.when}</span><span>{e.what}</span></div>
                ))}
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
        </aside>
      </div>
    </>
  );
}
