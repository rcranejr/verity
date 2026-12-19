import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProposalFacts } from "@verity/core";
import { api, type BrandingData } from "../api";
import { ProposalPages, type Brand } from "../components/ProposalPages";
import { Skeleton } from "../components/ui";

const COLORS = [["Indigo", "#3442B8"], ["Teal", "#0F6E6E"], ["Crimson", "#A3253A"], ["Forest", "#1F6B3A"], ["Graphite", "#2E3440"]] as const;
const FONTS = [["space_grotesk", "Space Grotesk", "'Space Grotesk', sans-serif"], ["fraunces", "Fraunces", "'Fraunces', serif"], ["plex", "IBM Plex Sans", "'IBM Plex Sans', sans-serif"]] as const;
const KINDS = { story: "Customer story", security: "Security", team: "Team", terms: "Terms", custom: "Other" } as const;
type Lib = BrandingData["library"][number];

/** A sample proposal, only for previewing the brand. */
const SAMPLE: ProposalFacts = {
  accountName: "Sample Buyer", title: "Routing that runs itself", preparedFor: "Alex Rivera, CFO", dateLabel: "December 2026",
  waiting: { weekly: 26000, kind: "said", sinceFirstMet: 412000, firstMet: "Sep", byClose: 520000, closeLabel: "Jan 30", points: [0, 100, 200, 300, 400, 520], todayIndex: 4 },
  today: [], after: [], solution: [], value: null, roi: { drivers: [], total: 1350000, confirmed: 1200000, investment: 184000, oneTime: 0, net: 1166000, paybackMonths: 1.6, roi3: 634, net3: 3498000, confirmedOnly: { net: 1016000, roi3: 552, paybackMonths: 1.8 } },
  whyNow: null, whyUs: null, pricing: null, plan: null, next: null,
};

export function Branding() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["branding"], queryFn: () => api<BrandingData>("/branding") });
  const [b, setB] = useState<BrandingData | null>(null);
  const [edit, setEdit] = useState<(Omit<Lib, "id"> & { id?: string }) | null>(null);
  const [logoErr, setLogoErr] = useState<string | null>(null);
  useEffect(() => { if (q.data) setB(q.data); }, [q.data]);
  const done = (r: BrandingData) => { qc.setQueryData(["branding"], r); setB(r); qc.invalidateQueries({ queryKey: ["proposal"] }); };
  const save = useMutation({ mutationFn: (x: Partial<BrandingData>) => api<BrandingData>("/admin/branding", { method: "PUT", body: JSON.stringify(x) }), onSuccess: done });
  const saveLib = useMutation({
    mutationFn: (x: Omit<Lib, "id"> & { id?: string }) => api<BrandingData>(x.id ? `/admin/proposal-library/${x.id}` : "/admin/proposal-library", { method: x.id ? "PUT" : "POST", body: JSON.stringify({ kind: x.kind, title: x.title, body: x.body, stat: x.stat || null, required: x.required }) }),
    onSuccess: (r) => { done(r); setEdit(null); },
  });
  const del = useMutation({ mutationFn: (id: string) => api<BrandingData>(`/admin/proposal-library/${id}`, { method: "DELETE" }), onSuccess: done });
  if (q.isLoading || !b) return <Skeleton height={500} />;
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  const dirty = JSON.stringify({ ...b, library: undefined }) !== JSON.stringify({ ...q.data, library: undefined });
  const onLogo = (file: File | undefined) => {
    setLogoErr(null);
    if (!file) return;
    if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type)) return setLogoErr("Use a PNG, JPG, WebP or SVG file.");
    if (file.size > 290_000) return setLogoErr("Keep the logo under 300 KB.");
    const r = new FileReader();
    r.onload = () => setB({ ...b, logo: String(r.result) });
    r.readAsDataURL(file);
  };
  const brand: Brand = b;
  const err = [save, saveLib, del].map((m) => m.error as Error | null).find(Boolean);

  return (
    <>
      <div className="page-head"><div>
        <div className="crumb">Admin / Proposals</div>
        <h1>Your brand on every proposal</h1>
        <div className="note">Set it once. Every one-pager, full proposal and buyer link uses it.</div>
      </div>
        <button className="btn primary" disabled={!dirty || save.isPending} onClick={() => save.mutate({ companyName: b.companyName, logo: b.logo, mainColor: b.mainColor, headingFont: b.headingFont, coverStyle: b.coverStyle, footer: b.footer, discountLimit: b.discountLimit, sendLine: b.sendLine })}>
          {save.isPending ? "Saving…" : dirty ? "Save changes" : "Saved"}</button>
      </div>
      {err && <div className="error">{err.message}</div>}
      <div className="row">
        <section className="card panel" style={{ flex: "1 1 340px", maxWidth: 420, display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}><span className="lbl">Logo</span>
            <div style={{ height: 90, border: "2px dashed var(--line)", borderRadius: 12, display: "flex", alignItems: "center", justifyContent: "center", background: "#fafaf7" }}>
              {b.logo ? <img src={b.logo} alt="Your logo" style={{ maxHeight: 60, maxWidth: "80%", objectFit: "contain" }} /> : <span className="note">No logo yet. Your company name shows instead.</span>}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <label className="btn" style={{ cursor: "pointer" }}>Upload a logo<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" style={{ display: "none" }} onChange={(e) => onLogo(e.target.files?.[0])} /></label>
              {b.logo && <button className="btn" onClick={() => setB({ ...b, logo: null })}>Remove</button>}
            </div>
            {logoErr && <div className="error">{logoErr}</div>}
          </div>
          <label className="field">Company name<input value={b.companyName} onChange={(e) => setB({ ...b, companyName: e.target.value })} /></label>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}><span className="lbl">Main color</span>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {COLORS.map(([n, c]) => <button key={c} aria-label={n} aria-pressed={b.mainColor.toLowerCase() === c.toLowerCase()} onClick={() => setB({ ...b, mainColor: c })}
                style={{ width: 40, height: 40, borderRadius: 10, background: c, border: "2px solid #fff", boxShadow: `0 0 0 ${b.mainColor.toLowerCase() === c.toLowerCase() ? 3 : 1}px #15171c` }} />)}
              <input aria-label="Hex color" value={b.mainColor} onChange={(e) => setB({ ...b, mainColor: e.target.value })} style={{ width: 110 }} />
            </div>
            {!/^#[0-9A-Fa-f]{6}$/.test(b.mainColor) && <span className="error">Use a 6-digit hex code, like #3442B8.</span>}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}><span className="lbl">Heading font</span>
            <div className="seg" role="tablist" aria-label="Heading font" style={{ flexWrap: "wrap" }}>{FONTS.map(([k, n, css]) => <button key={k} role="tab" aria-selected={b.headingFont === k} style={{ fontFamily: css }} onClick={() => setB({ ...b, headingFont: k })}>{n}</button>)}</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}><span className="lbl">Cover</span>
            <div className="seg" role="tablist" aria-label="Cover style">{([["dark", "Dark"], ["brand", "Brand color"], ["light", "Light"]] as const).map(([k, n]) => <button key={k} role="tab" aria-selected={b.coverStyle === k} onClick={() => setB({ ...b, coverStyle: k })}>{n}</button>)}</div>
          </div>
          <label className="field">Footer<input value={b.footer ?? ""} placeholder="Confidential · prepared for {buyer}" onChange={(e) => setB({ ...b, footer: e.target.value || null })} /><span className="note" style={{ fontWeight: 400 }}>{"{buyer}"} becomes the buyer's company name.</span></label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <label className="field">Discount limit %<input inputMode="numeric" value={b.discountLimit} onChange={(e) => setB({ ...b, discountLimit: Number(e.target.value.replace(/[^0-9.]/g, "")) || 0 })} /></label>
            <label className="field">Send line %<input inputMode="numeric" value={b.sendLine} onChange={(e) => setB({ ...b, sendLine: Math.min(100, Number(e.target.value.replace(/[^0-9]/g, "")) || 0) })} /></label>
          </div>
          <span className="note">Over the discount limit, a manager approves. Below the send line (share in the buyer's own words), a manager OKs sending.</span>
        </section>

        <section style={{ flex: "999 1 480px", minWidth: 0, display: "flex", flexDirection: "column", gap: 14 }}>
          <span className="lbl">Preview: the cover of a full proposal</span>
          <div style={{ maxWidth: 520, transform: "scale(1)", pointerEvents: "none" }}>
            <ProposalPages brand={brand} format="full" facts={SAMPLE} sections={[{ key: "cover", hidden: false, locked: false, required: false, name: "Cover", heading: null, text: null, layout: "numbers", layouts: ["numbers"], source: "deal", library: null }]} segs={{}} highlight={false} />
          </div>

          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="card-head" style={{ marginBottom: 0 }}><h2>Section library</h2><button className="btn" onClick={() => setEdit({ kind: "story", title: "", body: "", stat: "", required: false })}>Add a section</button></div>
            <span className="note">Approved sections reps can add to any proposal. Required ones go in every full proposal.</span>
            {b.library.map((l) => (
              <div key={l.id} className="tile" style={{ display: "flex", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
                <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><b>{l.title}</b><span className="pill missing">{KINDS[l.kind]}</span>{l.required && <span className="pill commit">Required</span>}{l.stat && <span className="pill verified">{l.stat}</span>}</div>
                  <div className="note" style={{ marginTop: 4 }}>{l.body.length > 160 ? `${l.body.slice(0, 160)}…` : l.body}</div>
                </div>
                <button className="btn" onClick={() => setEdit({ ...l, stat: l.stat ?? "" })}>Edit</button>
                <button className="btn" disabled={del.isPending} onClick={() => del.mutate(l.id)}>Delete</button>
              </div>
            ))}
            {edit && (
              <div className="tile accent" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <label className="field">Kind<select value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value as Lib["kind"] })}>{Object.entries(KINDS).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
                  <label className="field">Title<input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label>
                </div>
                <label className="field">Text<textarea rows={4} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></label>
                {edit.kind === "story" && <label className="field">Big number (optional)<input value={edit.stat ?? ""} placeholder="e.g. −14%" onChange={(e) => setEdit({ ...edit, stat: e.target.value })} /></label>}
                <label className="note" style={{ display: "flex", gap: 8 }}><input type="checkbox" checked={edit.required} onChange={(e) => setEdit({ ...edit, required: e.target.checked })} />Required in every full proposal</label>
                <div style={{ display: "flex", gap: 8 }}><button className="btn primary" disabled={!edit.title.trim() || saveLib.isPending} onClick={() => saveLib.mutate(edit)}>Save section</button><button className="btn" onClick={() => setEdit(null)}>Cancel</button></div>
              </div>
            )}
          </div>
        </section>
      </div>
    </>
  );
}
