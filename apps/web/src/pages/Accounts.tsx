import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, moneyK, type AccountOverview } from "../api";
import { Icon, Pill, Skeleton } from "../components/ui";

const STATUS: Record<AccountOverview["planStatus"], [string, string]> = { none: ["missing", "No plan"], draft: ["claimed", "Draft"], ready: ["verified", "Ready"] };

export function Accounts() {
  const { data, isLoading, error } = useQuery({ queryKey: ["accounts-overview"], queryFn: () => api<AccountOverview[]>("/accounts/overview") });
  const total = (data ?? []).reduce((a, x) => a + x.whiteSpaceOpen, 0);
  return (
    <>
      <div className="page-head"><div><div className="crumb">Account planning</div><h1>Accounts</h1>
        <div className="note">Account truth is how much of each account's story the buyer has said or done themselves.{total ? ` ${moneyK(total)} of white space mapped.` : ""}</div></div></div>
      {error && <div className="error">{(error as Error).message}</div>}
      <section className="card" style={{ padding: 8, overflowX: "auto" }}>
        {isLoading ? <Skeleton height={240} /> : (
          <table style={{ minWidth: 980 }}>
            <thead><tr><th>Account</th><th style={{ textAlign: "right" }}>Open pipeline</th><th style={{ width: 150 }}>Account truth</th><th style={{ width: 170 }}>Story progress</th><th>Biggest gap</th><th>New outside</th><th style={{ textAlign: "right" }}>White space</th><th>Plan</th></tr></thead>
            <tbody>
              {data?.map((a) => (
                <tr key={a.id}>
                  <td><Link to={`/accounts/${a.id}`} style={{ fontWeight: 600, color: "var(--ink)" }}>{a.name}</Link>
                    <div className="note">{a.ownerName ?? "No owner"} · {a.openDeals} open deal{a.openDeals === 1 ? "" : "s"}</div></td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{a.openAmount ? moneyK(a.openAmount) : "—"}</td>
                  <td>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <b style={{ width: 38, color: a.forecastable ? "var(--green)" : "var(--ink)" }}>{a.truth}%</b>
                      <div className="bar" style={{ flex: 1 }}><div style={{ width: `${Math.max(a.truth, 2)}%`, background: a.forecastable ? "var(--green)" : "var(--accent)" }} /></div>
                    </div>
                    {a.gained4w !== 0 && <div className="note" style={{ color: a.gained4w > 0 ? "var(--green)" : "var(--red)" }}>{a.gained4w > 0 ? "+" : ""}{a.gained4w} in 4 weeks</div>}
                  </td>
                  <td>
                    <div style={{ display: "flex", gap: 3 }} aria-label={a.chapters.map((c) => `${c.short} ${c.public ? "public" : `${c.pct}%`}`).join(", ")}>
                      {a.chapters.map((c) => <div key={c.short} title={`${c.short}: ${c.public ? "public record" : `${c.pct}%`}`} style={{ flex: 1, height: 10, borderRadius: 3, background: c.public ? (c.pct ? "#9aa0ae" : "var(--line)") : c.pct >= 100 ? "var(--green)" : c.pct > 0 ? "#c98a00" : "var(--line)" }} />)}
                    </div>
                  </td>
                  <td>{a.topGap ? <><span style={{ fontSize: 14 }}>{a.topGap.title}</span> <span className="note" style={{ color: "var(--green)" }}>+{a.topGap.gain}</span></> : <span className="note">Nothing missing</span>}</td>
                  <td>{a.newSignals ? <span className="pill commit">{a.newSignals} this week</span> : <span className="note">—</span>}</td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{a.whiteSpaceOpen ? moneyK(a.whiteSpaceOpen) : "—"}</td>
                  <td><Pill kind={STATUS[a.planStatus][0]}>{STATUS[a.planStatus][1]}</Pill></td>
                </tr>
              ))}
              {data?.length === 0 && <tr><td colSpan={8} className="empty">No accounts yet. They appear when the CRM is connected.</td></tr>}
            </tbody>
          </table>
        )}
      </section>
      <NewAccount />
    </>
  );
}

/** Start a plan for any company: Verity researches it on the web and drafts the plan. */
function NewAccount() {
  const nav = useNavigate();
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const m = useMutation({
    mutationFn: () => api<{ id: string }>("/accounts", { method: "POST", body: JSON.stringify({ name, website: website || null }) }),
    onSuccess: ({ id }) => nav(`/accounts/${id}?research=1`),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(); };
  return (
    <form onSubmit={submit} className="card" style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
      <div style={{ flex: "1 1 100%", display: "flex", gap: 12, alignItems: "center" }}>
        <span style={{ display: "grid", placeItems: "center", width: 40, height: 40, borderRadius: 10, background: "var(--accent-soft)", color: "var(--accent)" }}><Icon name="spark" /></span>
        <div><b>Plan a new account</b><div className="note">Enter the company and its website. Verity researches it on the web and drafts the plan, with a link for every fact.</div></div>
      </div>
      <label style={{ flex: "2 1 240px", display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>Company name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ridgeline Logistics" /></label>
      <label style={{ flex: "2 1 240px", display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>Website<input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="e.g. ridgeline.com" /></label>
      <button className="btn primary" disabled={name.trim().length < 2 || m.isPending}>Create and research</button>
      {m.error && <div className="error" style={{ flex: "1 1 100%" }}>{(m.error as Error).message}</div>}
    </form>
  );
}
