import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  COMPANY_ROLES, EXTENSION_PUBLISHERS, FEATURES, JOURNEY_GATES, LEADER_ROLES, ONTOLOGY_VERSION, PLANS, PULSE_PARTS, ROLES,
  CONCEPTS, TENANT_STATUSES, TRUTH_WEIGHT_BOUNDS, DEFAULT_WEIGHTS, type Requirement,
} from "@verity/core";
import "./styles.css";

// ------------------------------------------------------------------------------------------------ api

const TOKEN = "verity.console.token";
const store = {
  get: () => { try { return localStorage.getItem(TOKEN); } catch { return null; } },
  set: (t: string) => { try { localStorage.setItem(TOKEN, t); } catch { /* storage unavailable */ } },
  clear: () => { try { localStorage.removeItem(TOKEN); } catch { /* storage unavailable */ } },
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = store.get();
  const res = await fetch(`/api/console${path}`, {
    ...init,
    headers: { ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && path !== "/sign-in") { store.clear(); window.dispatchEvent(new Event("console:signed-out")); }
    throw new Error(body?.error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

interface Staff { id: string; name: string; email: string; role: "owner" | "support" | "viewer" }
interface Tenant { id: string; name: string; orgId: string; plan: string; status: string; region: string; createdAt: string; users: number; deals: number; lastActivity: string | null }
interface TenantDetail extends Omit<Tenant, "users" | "deals" | "lastActivity"> {
  overrides: Record<string, boolean>; features: string[]; roles: { role: string; n: number }[];
  activity: { at: string; action: string; details: Record<string, unknown>; staff: string | null }[];
}
interface Activity { at: string; action: string; details: Record<string, unknown>; staff: string | null; customer: string | null }

const when = (s: string | null) => (s ? new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "None yet");
const planName = (k: string) => PLANS.find((p) => p.key === k)?.name ?? k;
const featureName = (k: string) => FEATURES.find((f) => f.key === k)?.label ?? k;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function describe(a: { action: string; details: Record<string, unknown> }) {
  const d = a.details as { feature?: string; enabled?: boolean | null; after?: { plan?: string; status?: string } };
  if (a.action === "feature_switched") return `${featureName(d.feature ?? "")}: ${d.enabled === null ? "back to plan default" : d.enabled ? "switched on" : "switched off"}`;
  if (a.action === "customer_updated") return [d.after?.plan && `Plan set to ${planName(d.after.plan)}`, d.after?.status && `Status set to ${d.after.status}`].filter(Boolean).join(", ");
  if (a.action === "signed_in") return "Signed in";
  return a.action;
}

// ------------------------------------------------------------------------------------------------ app

type View = { name: "customers" } | { name: "customer"; id: string } | { name: "ontology" } | { name: "plans" } | { name: "activity" };

function readView(): View {
  const h = location.hash.slice(1);
  if (h.startsWith("customer-")) return { name: "customer", id: h.slice(9) };
  if (h === "ontology" || h === "plans" || h === "activity") return { name: h };
  return { name: "customers" };
}

function App() {
  const [staff, setStaff] = useState<Staff | null>(null);
  const [checked, setChecked] = useState(false);
  const [view, setView] = useState<View>(readView);

  useEffect(() => {
    const onHash = () => setView(readView());
    const out = () => setStaff(null);
    addEventListener("hashchange", onHash);
    addEventListener("console:signed-out", out);
    if (store.get()) api<Staff>("/me").then(setStaff).catch(() => {}).finally(() => setChecked(true));
    else setChecked(true);
    return () => { removeEventListener("hashchange", onHash); removeEventListener("console:signed-out", out); };
  }, []);

  if (!checked) return null;
  if (!staff) return <SignIn onIn={setStaff} />;
  const go = (hash: string) => { location.hash = hash; };
  const tab = (hash: string, label: string, on: boolean) => <a href={`#${hash}`} className={on ? "on" : undefined}>{label}</a>;
  return (
    <div className="frame">
      <header>
        <div className="brand">verity<span>.</span> <small>Console</small></div>
        <nav>
          {tab("customers", "Customers", view.name === "customers" || view.name === "customer")}
          {tab("ontology", "Ontology", view.name === "ontology")}
          {tab("plans", "Plans", view.name === "plans")}
          {tab("activity", "Activity", view.name === "activity")}
        </nav>
        <div className="who">{staff.name} · {cap(staff.role)} <button onClick={() => { store.clear(); setStaff(null); }}>Sign out</button></div>
      </header>
      <main>
        {view.name === "customers" && <Customers open={(id) => go(`customer-${id}`)} />}
        {view.name === "customer" && <Customer id={view.id} canChange={staff.role !== "viewer"} />}
        {view.name === "ontology" && <Ontology />}
        {view.name === "plans" && <Plans />}
        {view.name === "activity" && <ActivityLog />}
      </main>
    </div>
  );
}

function SignIn({ onIn }: { onIn: (s: Staff) => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const { token } = await api<{ token: string }>("/sign-in", { method: "POST", body: JSON.stringify({ email, code }) });
      store.set(token);
      onIn(await api<Staff>("/me"));
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="signin">
      <form onSubmit={submit}>
        <div className="brand big">verity<span>.</span></div>
        <h1>Verity Console</h1>
        <p className="mute">For Verity staff only. Customers sign in to Verity itself.</p>
        <label htmlFor="email">Work email</label>
        <input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <label htmlFor="code">Console access code</label>
        <input id="code" type="password" autoComplete="current-password" value={code} onChange={(e) => setCode(e.target.value)} required />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </div>
  );
}

function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => { api<T>(path).then(setData).catch((e) => setError((e as Error).message)); }, [path]);
  useEffect(load, [load]);
  return { data, error, reload: load };
}

function Customers({ open }: { open: (id: string) => void }) {
  const { data, error } = useLoad<Tenant[]>("/tenants");
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="mute">Loading customers…</p>;
  const users = data.reduce((a, t) => a + t.users, 0);
  return (
    <>
      <div className="head">
        <h1>{data.length} customer{data.length === 1 ? "" : "s"}, {users} people</h1>
        <p className="mute">Every company running Verity. Open one to change its plan, status or features.</p>
      </div>
      <div className="stats">
        {PLANS.map((p) => <div key={p.key}><b>{data.filter((t) => t.plan === p.key).length}</b><span>{p.name}</span></div>)}
        {TENANT_STATUSES.map((s) => <div key={s}><b>{data.filter((t) => t.status === s).length}</b><span>{cap(s)}</span></div>)}
      </div>
      <div className="scroll">
        <table>
          <thead><tr><th>Customer</th><th>Plan</th><th>Status</th><th className="n">People</th><th className="n">Deals</th><th>Last activity</th></tr></thead>
          <tbody>
            {data.map((t) => (
              <tr key={t.id} onClick={() => open(t.id)} className="click">
                <td><a href={`#customer-${t.id}`}>{t.name}</a><div className="mute small">{t.orgId}</div></td>
                <td>{planName(t.plan)}</td>
                <td><span className={`status ${t.status}`}>{cap(t.status)}</span></td>
                <td className="n">{t.users}</td><td className="n">{t.deals}</td>
                <td>{when(t.lastActivity)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Customer({ id, canChange }: { id: string; canChange: boolean }) {
  const { data, error, reload } = useLoad<TenantDetail>(`/tenants/${id}`);
  const [busy, setBusy] = useState("");
  const [fail, setFail] = useState("");
  const act = async (what: string, path: string, method: string, body: object) => {
    setBusy(what); setFail("");
    try { await api(path, { method, body: JSON.stringify(body) }); reload(); }
    catch (e) { setFail((e as Error).message); } finally { setBusy(""); }
  };
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="mute">Loading…</p>;
  const planFeatures = new Set<string>(PLANS.find((p) => p.key === data.plan)?.features ?? []);
  return (
    <>
      <div className="head">
        <a href="#customers" className="crumb">All customers</a>
        <h1>{data.name}</h1>
        <p className="mute">{planName(data.plan)} plan · {cap(data.status)} · {data.roles.reduce((a, r) => a + r.n, 0)} people · customer since {new Date(data.createdAt).toLocaleDateString()}</p>
      </div>
      {!canChange && <p className="note">Your Console role can view customers but not change them.</p>}
      {fail && <p className="error" role="alert">{fail}</p>}
      <div className="two">
        <section className="panel">
          <h2>Plan and status</h2>
          <label htmlFor="plan">Plan</label>
          <select id="plan" value={data.plan} disabled={!canChange || !!busy} onChange={(e) => act("plan", `/tenants/${id}`, "PATCH", { plan: e.target.value })}>
            {PLANS.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
          </select>
          <label htmlFor="status">Status</label>
          <select id="status" value={data.status} disabled={!canChange || !!busy} onChange={(e) => act("status", `/tenants/${id}`, "PATCH", { status: e.target.value })}>
            {TENANT_STATUSES.map((s) => <option key={s} value={s}>{cap(s)}</option>)}
          </select>
          <h2 className="gap">People by role</h2>
          <ul className="roles">{data.roles.map((r) => <li key={r.role}><span>{ROLES.find((x) => x.key === r.role)?.label ?? r.role}</span><b>{r.n}</b></li>)}</ul>
        </section>
        <section className="panel">
          <h2>Features</h2>
          <p className="mute small">The plan sets the default. A switch here applies to this customer only, and shows on their menu the next time they load Verity.</p>
          <ul className="features">
            {FEATURES.map((f) => {
              const on = data.features.includes(f.key);
              const override = data.overrides[f.key];
              return (
                <li key={f.key}>
                  <div><b>{f.label}</b><div className="mute small">{f.core ? "Always on" : override === undefined ? `From the ${planName(data.plan)} plan` : `Set for this customer (plan default: ${planFeatures.has(f.key) ? "on" : "off"})`}</div></div>
                  <div className="ctl">
                    {override !== undefined && canChange && <button className="link" disabled={!!busy} onClick={() => act(f.key, `/tenants/${id}/features/${f.key}`, "PUT", { enabled: null })}>Use plan default</button>}
                    <button role="switch" aria-checked={on} aria-label={f.label} className={`switch${on ? " on" : ""}`} disabled={f.core || !canChange || !!busy}
                      onClick={() => act(f.key, `/tenants/${id}/features/${f.key}`, "PUT", { enabled: !on })}><span /></button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
      <section className="panel">
        <h2>What Verity staff changed here</h2>
        {data.activity.length ? <ul className="log">{data.activity.map((a, i) => <li key={i}><span>{when(a.at)}</span><b>{a.staff ?? "Verity"}</b> {describe(a)}</li>)}</ul> : <p className="mute">Nothing yet.</p>}
      </section>
    </>
  );
}

function req(r: Requirement): string[] {
  const q = (k: string) => ({ why_change: "Why change?", worth: "What is it worth?", decider: "Who decides and pays?", champion: "Who is fighting for us?", process: "How do they buy?", criteria: "What will they judge us on?", competition: "Who else are we up against?", why_now: "Why now?" } as Record<string, string>)[k] ?? k;
  switch (r.kind) {
    case "always": return [];
    case "verified": return [`${q(r.question)} verified`];
    case "verified_or_claimed": return [`${q(r.question)} at least claimed`];
    case "fact": return [{ buyerEvidence: "The buyer met with us", proposalSent: "Proposal sent", isWon: "Deal won" }[r.fact]];
    case "all": return r.of.flatMap(req);
    case "any": return [`One of: ${r.of.flatMap(req).join(" / ")}`];
  }
}

function Range({ label, value, lo, hi, min, max, fmt }: { label: string; value: number; lo: number; hi: number; min: number; max: number; fmt: (v: number) => string }) {
  const p = (v: number) => ((v - min) / (max - min)) * 100;
  return (
    <div className="range">
      <span>{label}</span>
      <div className="track"><div className="band" style={{ left: `${p(lo)}%`, width: `${Math.max(1.5, p(hi) - p(lo))}%` }} /><div className="mark" style={{ left: `${p(value)}%` }} /></div>
      <b>{fmt(value)}</b>
      <span className="mute small">{fmt(lo)} to {fmt(hi)}</span>
    </div>
  );
}

function Ontology() {
  return (
    <>
      <div className="head">
        <h1>Ontology {ONTOLOGY_VERSION}</h1>
        <p className="mute">The live rules every customer runs on. Only Verity changes these, by publishing a new version in code; customers build on top of them.</p>
      </div>
      <section className="panel">
        <h2>Concepts</h2>
        <div className="concepts">{CONCEPTS.map((c) => <div key={c.key} className={c.extensible ? "open" : "locked"}><b>{c.label}</b><p>{c.meaning}</p><span>{c.extensible ? "Customers can extend" : "Locked"}</span></div>)}</div>
      </section>
      <section className="panel">
        <h2>Journey gates</h2>
        <ol className="gates">{JOURNEY_GATES.map((g) => <li key={g.key}><b>{g.label}</b><p>{g.meaning}</p>{req(g.requires).map((t) => <span key={t}>{t}</span>)}</li>)}</ol>
      </section>
      <div className="two">
        <section className="panel">
          <h2>Deal Truth weights</h2>
          <p className="mute small">Marker: default. Band: what a customer may choose.</p>
          {(Object.keys(TRUTH_WEIGHT_BOUNDS) as (keyof typeof TRUTH_WEIGHT_BOUNDS)[]).map((k) => {
            const [lo, hi] = TRUTH_WEIGHT_BOUNDS[k];
            const days = k === "halfLifeDays";
            return <Range key={k} label={{ verified: "Verified", claimed: "Claimed by rep", contradicted: "Contradicted", halfLifeDays: "Half-life", recencyFloor: "Recency floor" }[k]}
              value={DEFAULT_WEIGHTS[k]} lo={lo} hi={hi} min={days ? 0 : -1} max={days ? 180 : 1} fmt={(v) => (days ? `${v} days` : String(v))} />;
          })}
        </section>
        <section className="panel">
          <h2>Pulse weights</h2>
          <p className="mute small">Must add up to 100%.</p>
          {PULSE_PARTS.map((p) => <Range key={p.key} label={p.label} value={p.weight} lo={p.bounds[0]} hi={p.bounds[1]} min={0} max={0.4} fmt={(v) => `${Math.round(v * 100)}%`} />)}
        </section>
      </div>
      <section className="panel">
        <h2>Roles</h2>
        <div className="scroll"><table>
          <thead><tr><th>Role</th><th>Leads a team</th><th>Whole company</th><th>Publishes changes</th></tr></thead>
          <tbody>{ROLES.map((r) => <tr key={r.key}><td>{r.label}</td><td>{LEADER_ROLES.includes(r.key) ? "Yes" : ""}</td><td>{COMPANY_ROLES.includes(r.key) ? "Yes" : ""}</td><td>{EXTENSION_PUBLISHERS.includes(r.key) ? "Yes" : ""}</td></tr>)}</tbody>
        </table></div>
      </section>
    </>
  );
}

function Plans() {
  return (
    <>
      <div className="head">
        <h1>Plans</h1>
        <p className="mute">Which features each plan turns on. Names and contents are placeholders until pricing is set; billing isn't connected yet.</p>
      </div>
      <div className="scroll"><table className="matrix">
        <thead><tr><th>Feature</th>{PLANS.map((p) => <th key={p.key}>{p.name}</th>)}</tr></thead>
        <tbody>{FEATURES.map((f) => <tr key={f.key}><td>{f.label}</td>{PLANS.map((p) => <td key={p.key}>{(p.features as readonly string[]).includes(f.key) ? <span className="yes">Included</span> : <span className="mute">No</span>}</td>)}</tr>)}</tbody>
      </table></div>
    </>
  );
}

function ActivityLog() {
  const { data, error } = useLoad<Activity[]>("/activity");
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="mute">Loading…</p>;
  return (
    <>
      <div className="head"><h1>Activity</h1><p className="mute">Everything Verity staff did in the Console, newest first. This log can't be edited or deleted.</p></div>
      <section className="panel">
        {data.length ? <ul className="log">{data.map((a, i) => <li key={i}><span>{when(a.at)}</span><b>{a.staff ?? "Verity"}</b> {describe(a)}{a.customer ? <em> · {a.customer}</em> : null}</li>)}</ul> : <p className="mute">Nothing yet.</p>}
      </section>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
