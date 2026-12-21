import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import logo from "../../../../packages/brand/selverity-white.svg";
import { api, ApiError } from "../api";
import { Avatar, Icon } from "../components/ui";

const DEMO: [string, string, string][] = [
  ["jordan@demo.verity", "Jordan Reyes", "Rep"], ["sam@demo.verity", "Sam Okafor", "Rep"], ["alex@demo.verity", "Alex Kim", "Manager"],
  ["morgan@demo.verity", "Morgan Ellis", "Solutions engineer"], ["avery@demo.verity", "Avery Brooks", "Customer success"], ["riley@demo.verity", "Riley Chen", "Customer success"],
  ["chris@demo.verity", "Chris Hale", "VP"], ["taylor@demo.verity", "Taylor Grant", "CRO"], ["jamie@demo.verity", "Jamie Rivera", "Chief Customer Officer"], ["admin@demo.verity", "Demo Admin", "Admin"],
];

/**
 * Development sign-in for the demo company. In production this page sends people to the
 * company's single sign-on (Okta, Microsoft, Google) through the SSO provider instead.
 */
export function SignIn({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const [email, setEmail] = useState("jordan@demo.verity");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [accessCode, setAccessCode] = useState("");
  const [org, setOrg] = useState("demo");
  const pickOrg = (id: string) => { setOrg(id); if (id !== "demo") setEmail(""); else setEmail("jordan@demo.verity"); };
  const [resetDone, setResetDone] = useState(false);
  const config = useQuery({ queryKey: ["dev-config"], queryFn: () => api<{ accessCodeRequired: boolean; canResetDemo: boolean; orgs: { id: string; name: string }[] }>("/dev/config"), retry: false });
  const needsCode = !!config.data?.accessCodeRequired;
  const resetDemo = async () => {
    setBusy(true); setError(null);
    try { await api("/dev/reset-demo", { method: "POST", body: JSON.stringify({ accessCode }) }); setResetDone(true); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const signIn = async (address: string) => {
    if (needsCode && !accessCode.trim()) { setError("Enter the access code first."); return; }
    setBusy(true); setError(null);
    try {
      const { token } = await api<{ token: string }>("/dev/sign-in", { method: "POST", body: JSON.stringify({ email: address, org, accessCode: accessCode || undefined }) });
      onSignedIn(token);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? "Development sign-in is turned off on this server." : (err as Error).message);
    } finally { setBusy(false); }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); signIn(email); };
  return (
    <div style={{ minHeight: "100vh", display: "flex", flexWrap: "wrap" }}>
      <section style={{ flex: "1 1 420px", background: "linear-gradient(160deg, #0f2a4a 0%, #0a1d33 60%, #163a60 100%)", color: "#fff", padding: "56px 56px", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 32 }}>
        <img src={logo} alt="Selverity" style={{ width: 210, maxWidth: "100%" }} />
        <div style={{ maxWidth: 480 }}>
          <div style={{ fontFamily: "var(--display)", fontSize: 40, fontWeight: 600, lineHeight: 1.1 }}>Evidence over opinion.</div>
          <p style={{ color: "#cbd5e1", fontSize: 17, lineHeight: 1.6 }}>Every deal answer, forecast and coaching tip backed by what the buyer actually said.</p>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 24 }}>
            {["Proof score across every methodology", "Forecasts built on buyer evidence", "Reality check on every rep entry"].map((t) => (
              <div key={t} style={{ display: "flex", gap: 10, alignItems: "center", color: "#e2e8f0" }}><span style={{ color: "var(--accent-2)" }}><Icon name="check" /></span>{t}</div>
            ))}
          </div>
        </div>
        <div style={{ color: "#7fa1c9", fontSize: 13 }}>{needsCode ? "Staging" : "Development build"} · demo data only</div>
      </section>
      <section style={{ flex: "1 1 420px", display: "grid", placeItems: "center", padding: 32 }}>
        <form onSubmit={submit} style={{ width: "min(400px, 100%)", display: "flex", flexDirection: "column", gap: 16 }}>
          <h1 style={{ fontSize: 26 }}>Sign in</h1>
          <div className="note">Production sign-in uses your company's single sign-on. This {needsCode ? "staging site" : "development build"} signs in to the demo company.</div>
          {(config.data?.orgs.length ?? 0) > 1 && (
            <div className="seg" role="tablist" aria-label="Company">
              {config.data!.orgs.map((o) => <button type="button" key={o.id} role="tab" aria-selected={org === o.id} onClick={() => pickOrg(o.id)}>{o.name}</button>)}
            </div>
          )}
          {needsCode && (
            <label className="field">Access code
              <input type="password" autoComplete="current-password" value={accessCode} onChange={(e) => setAccessCode(e.target.value)} placeholder="From your Render settings" />
            </label>
          )}
          {org === "demo" && <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {DEMO.map(([e, name, role]) => (
              <button type="button" key={e} disabled={busy} onClick={() => signIn(e)} className="card"
                style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", textAlign: "left", cursor: "pointer" }}>
                <Avatar name={name} size={34} />
                <span style={{ flex: 1 }}><b style={{ display: "block", fontSize: 14 }}>{name}</b><span className="note">{role} · {e}</span></span>
                <span style={{ color: "var(--muted)" }}>→</span>
              </button>
            ))}
          </div>}
          <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600, color: "var(--muted)" }}>
            {org === "demo" ? "Or enter an email" : "Your email"}
            <div style={{ display: "flex", gap: 8 }}>
              <input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" style={{ flex: 1 }} />
              <button className="btn primary" disabled={busy}>Sign in</button>
            </div>
          </label>
          {error && <div className="error" role="alert">{error}</div>}
          {config.data?.canResetDemo && org === "demo" && (
            <div className="note">
              Demo dates are set when the demo is built. {resetDone ? <b style={{ color: "var(--green)" }}>Demo rebuilt for today.</b> :
                <button type="button" className="btn" style={{ marginTop: 6 }} disabled={busy} onClick={resetDemo}>Rebuild demo for today</button>}
            </div>
          )}
        </form>
      </section>
    </div>
  );
}
