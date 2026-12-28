import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SellProduct, SellProfile } from "@verity/core";
import { api, money } from "../api";
import { Pill, Skeleton } from "../components/ui";

type Product = SellProduct & { id: string };
type Profile = Omit<SellProfile, "products"> & { id: string; isDefault: boolean; products: Product[] };
interface View { id?: string; canEdit: boolean; profiles: Profile[]; templates: { key: string; name: string; products: number }[] }

const lines = (xs: string[]) => xs.join("\n");
const unlines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
const WEIGHTS: [number, string][] = [[3, "Strong sign"], [2, "Good sign"], [1, "Small sign"]];
const NEW: Omit<Product, "id" | "key"> = { name: "", about: "", signals: [{ id: "", text: "", weight: 2 }], misfits: [], buyers: [], questions: [], proof: [], includedIn: [], typicalDeal: null, active: true };

/** What we sell. It decides the white space on every account plan, so a change here shows up on all of them. */
export function SellProfiles() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["sell-profiles"], queryFn: () => api<View>("/sell-profiles") });
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState("");
  const saved = (v: View) => { qc.setQueryData(["sell-profiles"], v); void qc.invalidateQueries({ predicate: (x) => ["build", "cockpit", "accounts-home", "accounts-overview"].includes(String(x.queryKey[0])) }); };
  const add = useMutation({ mutationFn: (body: unknown) => api<View>("/sell-profiles", { method: "POST", body: JSON.stringify(body) }), onSuccess: (v) => { saved(v); setPicked(v.id ?? null); setName(""); } });
  if (q.isLoading) return <Skeleton height={400} />;
  if (!q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const { canEdit, profiles, templates } = q.data;
  const p = profiles.find((x) => x.id === picked) ?? profiles[0];
  return (
    <>
      <div className="page-head"><div><div className="crumb">Account plans</div><h1>What you sell</h1>
        <div className="note" style={{ marginTop: 6, maxWidth: 680 }}>Your products, and the signs that an account needs them. Selverity looks for these signs when it researches a company, and they decide the white space on every plan.</div></div></div>
      {!canEdit && <div className="card note">You can read this. Admins and RevOps can change it.</div>}
      {profiles.length > 1 && <div className="seg" role="group" aria-label="Profile" style={{ alignSelf: "flex-start", flexWrap: "wrap" }}>{profiles.map((x) => <button key={x.id} aria-selected={x.id === p?.id} aria-pressed={x.id === p?.id} onClick={() => { setPicked(x.id); setOpen(null); }}>{x.name}</button>)}</div>}
      {p && <ProfileCard key={p.id} p={p} canEdit={canEdit} onSaved={saved} />}
      {p && <section className="card" style={{ display: "flex", flexDirection: "column" }}>
        <div className="card-head"><h2>Products</h2>{canEdit && <button className="btn" onClick={() => setOpen("new")}>Add a product</button>}</div>
        {open === "new" && <ProductForm profile={p} product={NEW} id={null} canEdit onSaved={(v) => { saved(v); setOpen(null); }} onClose={() => setOpen(null)} />}
        {!p.products.length && open !== "new" && <div className="empty">No products yet. Add the first one to see white space on your plans.</div>}
        {p.products.map((x) => (
          <div key={x.id} style={{ borderTop: "1px solid var(--line-soft)", padding: "14px 0" }}>
            <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
              <div style={{ flex: 1, minWidth: 0 }}><b>{x.name}</b> {!x.active && <Pill kind="missing">Off</Pill>}<div className="note">{x.about}</div>
                <div className="note">{x.signals.length} sign{x.signals.length === 1 ? "" : "s"} to look for · {x.typicalDeal === null ? "no typical deal size" : `typically ${money(x.typicalDeal)} a year`}</div></div>
              <button className="btn" aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)}>{open === x.id ? "Close" : canEdit ? "Change" : "Open"}</button>
            </div>
            {open === x.id && <ProductForm profile={p} product={x} id={x.id} canEdit={canEdit} onSaved={(v) => { saved(v); setOpen(null); }} onClose={() => setOpen(null)} />}
          </div>
        ))}
      </section>}
      {canEdit && <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div><h2>{p ? "Sell something else too?" : "Start here"}</h2><div className="note">Keep a separate profile for each line of business. You choose which one a plan uses.</div></div>
        <div className="evbtns">{templates.map((t) => <button key={t.key} className="btn primary" disabled={add.isPending} onClick={() => add.mutate({ template: t.key })}>Start with {t.name} ({t.products} products)</button>)}
          <form className="evbtns" onSubmit={(e) => { e.preventDefault(); add.mutate({ name }); }}><input aria-label="Name of a new profile" placeholder="Name a new profile" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /><button className="btn" disabled={!name.trim() || add.isPending}>Add an empty profile</button></form></div>
        {add.error && <div className="error">{(add.error as Error).message}</div>}
      </section>}
    </>
  );
}

function ProfileCard({ p, canEdit, onSaved }: { p: Profile; canEdit: boolean; onSaved: (v: View) => void }) {
  const start = { name: p.name, pitch: p.pitch, proofStep: p.proofStep, useCases: lines(p.useCases) };
  const [d, set] = useState(start);
  const m = useMutation({ mutationFn: (body: unknown) => api<View>(`/sell-profiles/${p.id}`, { method: "PATCH", body: JSON.stringify(body) }), onSuccess: onSaved });
  const dirty = JSON.stringify(d) !== JSON.stringify(start);
  return (
    <form className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }} onSubmit={(e) => { e.preventDefault(); m.mutate({ ...d, useCases: unlines(d.useCases) }); }}>
      <div className="card-head" style={{ marginBottom: 0 }}><h2>{p.name}</h2>{p.isDefault ? <Pill kind="commit">Used for new plans</Pill> : canEdit && <button type="button" className="btn" disabled={m.isPending} onClick={() => m.mutate({ isDefault: true })}>Use for new plans</button>}</div>
      <fieldset disabled={!canEdit} className="plain">
        <label className="field">Name<input value={d.name} maxLength={100} onChange={(e) => set({ ...d, name: e.target.value })} /></label>
        <label className="field">What you do, and for whom<textarea rows={2} maxLength={1000} value={d.pitch} onChange={(e) => set({ ...d, pitch: e.target.value })} /></label>
        <label className="field">How a buyer tries it before buying<textarea rows={2} maxLength={1000} value={d.proofStep} onChange={(e) => set({ ...d, proofStep: e.target.value })} /></label>
        <label className="field">Use cases, one per line<textarea rows={4} value={d.useCases} onChange={(e) => set({ ...d, useCases: e.target.value })} /></label>
      </fieldset>
      {m.error && <div className="error">{(m.error as Error).message}</div>}
      {canEdit && <button className="btn primary" style={{ alignSelf: "flex-end" }} disabled={!dirty || !d.name.trim() || m.isPending}>{m.isPending ? "Saving…" : "Save"}</button>}
    </form>
  );
}

function ProductForm({ profile, product, id, canEdit, onSaved, onClose }: { profile: Profile; product: Omit<Product, "id" | "key">; id: string | null; canEdit: boolean; onSaved: (v: View) => void; onClose: () => void }) {
  const [d, set] = useState({ ...product, misfits: lines(product.misfits), buyers: lines(product.buyers), questions: lines(product.questions), proof: lines(product.proof.map((x) => (x.url ? `${x.text} | ${x.url}` : x.text))), typicalDeal: product.typicalDeal === null ? "" : String(product.typicalDeal) });
  const m = useMutation({
    mutationFn: () => api<View>(`/sell-profiles/${profile.id}/products${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", body: JSON.stringify({
      name: d.name, about: d.about, active: d.active, includedIn: d.includedIn, signals: d.signals.filter((s) => s.text.trim()), misfits: unlines(d.misfits), buyers: unlines(d.buyers), questions: unlines(d.questions),
      proof: unlines(d.proof).map((x) => { const at = x.lastIndexOf(" | "); return at < 0 ? { text: x, url: null } : { text: x.slice(0, at).trim(), url: x.slice(at + 3).trim() }; }),
      typicalDeal: d.typicalDeal.trim() ? Number(d.typicalDeal.replace(/[^0-9.]/g, "")) : null }) }),
    onSuccess: onSaved,
  });
  const area = (label: string, k: "misfits" | "buyers" | "questions" | "proof", hint?: string) => <label className="field">{label}{hint && <span className="note" style={{ fontWeight: 400 }}>{hint}</span>}<textarea rows={3} value={d[k]} onChange={(e) => set({ ...d, [k]: e.target.value })} /></label>;
  const bundles = profile.products.filter((x) => x.id !== id);
  return (
    <form className="product-form" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <fieldset disabled={!canEdit} className="plain">
        <label className="field">Product name<input value={d.name} maxLength={100} onChange={(e) => set({ ...d, name: e.target.value })} /></label>
        <label className="field">What it does<textarea rows={2} maxLength={1000} value={d.about} onChange={(e) => set({ ...d, about: e.target.value })} /></label>
        <div className="field">Signs an account needs it
          <span className="note" style={{ fontWeight: 400 }}>A strong fit needs two different signs: two good ones, or a strong one and any other.</span>
          {d.signals.map((s, i) => (
            <div key={i} className="signal-row">
              <input aria-label={`Sign ${i + 1}`} value={s.text} maxLength={300} onChange={(e) => set({ ...d, signals: d.signals.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
              <select aria-label={`How much sign ${i + 1} counts`} value={s.weight} onChange={(e) => set({ ...d, signals: d.signals.map((x, j) => (j === i ? { ...x, weight: Number(e.target.value) } : x)) })}>{WEIGHTS.map(([w, l]) => <option key={w} value={w}>{l}</option>)}</select>
              <button type="button" className="btn" aria-label={`Remove sign ${i + 1}`} onClick={() => set({ ...d, signals: d.signals.filter((_, j) => j !== i) })}>×</button>
            </div>
          ))}
          {canEdit && d.signals.length < 12 && <button type="button" className="btn" style={{ alignSelf: "flex-start" }} onClick={() => set({ ...d, signals: [...d.signals, { id: "", text: "", weight: 2 }] })}>Add a sign</button>}
        </div>
        {area("What rules it out", "misfits", "One per line")}
        {area("Job titles that own the problem", "buyers", "One per line")}
        {area("Questions to ask", "questions", "One per line")}
        {area("Customer proof", "proof", "One per line. Add a link after a bar: Story | https://…")}
        <label className="field">Typical deal ($ a year)<input inputMode="numeric" value={d.typicalDeal} placeholder="Leave empty to show fit without dollars" onChange={(e) => set({ ...d, typicalDeal: e.target.value })} /></label>
        {bundles.length > 0 && <div className="field">Already included in<span className="note" style={{ fontWeight: 400 }}>So its size isn't counted twice when they'd buy the bundle.</span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 16px", fontWeight: 400 }}>{bundles.map((x) => <label key={x.id} style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={d.includedIn.includes(x.key)} onChange={(e) => set({ ...d, includedIn: e.target.checked ? [...d.includedIn, x.key] : d.includedIn.filter((k) => k !== x.key) })} />{x.name}</label>)}</div></div>}
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}><input type="checkbox" checked={d.active} onChange={(e) => set({ ...d, active: e.target.checked })} />Show this product in white space</label>
      </fieldset>
      {m.error && <div className="error" role="alert">{(m.error as Error).message}</div>}
      <div className="evbtns" style={{ justifyContent: "flex-end" }}><button type="button" className="btn" onClick={onClose}>{canEdit ? "Cancel" : "Close"}</button>{canEdit && <button className="btn primary" disabled={!d.name.trim() || m.isPending}>{m.isPending ? "Saving…" : "Save the product"}</button>}</div>
    </form>
  );
}
