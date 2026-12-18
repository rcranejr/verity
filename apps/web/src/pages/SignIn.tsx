import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";

const DEMO: [string, string][] = [
  ["jordan@demo.verity", "Jordan Reyes · rep"], ["alex@demo.verity", "Alex Kim · manager"],
  ["chris@demo.verity", "Chris Hale · VP"], ["admin@demo.verity", "Demo Admin · admin"],
];

/**
 * Development sign-in for the demo company. In production this page sends people to the
 * company's single sign-on (Okta, Microsoft, Google) through the SSO provider instead.
 */
export function SignIn({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const [email, setEmail] = useState("jordan@demo.verity");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const { token } = await api<{ token: string }>("/dev/sign-in", { method: "POST", body: JSON.stringify({ email }) });
      onSignedIn(token);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? "Development sign-in is turned off on this server." : (err as Error).message);
    } finally { setBusy(false); }
  };
  return (
    <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 20 }}>
      <form onSubmit={submit} className="card" style={{ width: "min(420px, 100%)", display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ fontFamily: "var(--display)", fontSize: 28, fontWeight: 700 }}>verity<span style={{ color: "var(--accent-2)" }}>.</span></div>
        <div className="note">Development sign-in for the demo company. Production uses your company's single sign-on.</div>
        <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 14, fontWeight: 600 }}>
          Email
          <input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
        </label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {DEMO.map(([e, label]) => (
            <button type="button" key={e} className="btn" style={{ padding: "6px 10px", fontSize: 12 }} onClick={() => setEmail(e)}>{label}</button>
          ))}
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </div>
  );
}
