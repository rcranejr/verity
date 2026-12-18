import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, money, type AccountSummary } from "../api";
import { Avatar, Icon, Pill, Skeleton, scoreColor } from "../components/ui";

const STATUS: Record<AccountSummary["planStatus"], [string, string]> = { none: ["missing", "No plan"], draft: ["claimed", "Draft"], ready: ["verified", "Ready"] };

export function Accounts() {
  const { data, isLoading, error } = useQuery({ queryKey: ["accounts"], queryFn: () => api<AccountSummary[]>("/accounts") });
  return (
    <>
      <div className="page-head"><div><div className="crumb">Account Planning</div><h1>Accounts</h1></div></div>
      <NewAccount />
      {error && <div className="error">{(error as Error).message}</div>}
      <section className="card" style={{ padding: 8, overflowX: "auto" }}>
        {isLoading ? <Skeleton height={240} /> : (
          <table style={{ minWidth: 760 }}>
            <thead><tr><th>Account</th><th>Owner</th><th style={{ textAlign: "right" }}>Open pipeline</th><th>Plan</th><th>Value</th><th>Vision</th><th>Readiness</th></tr></thead>
            <tbody>
              {data?.map((a) => (
                <tr key={a.id}>
                  <td><Link to={`/accounts/${a.id}`} style={{ fontWeight: 600, color: "var(--ink)" }}>{a.name}</Link><div className="note">{a.openDeals} open deal{a.openDeals === 1 ? "" : "s"}</div></td>
                  <td>{a.ownerName && <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><Avatar name={a.ownerName} size={26} />{a.ownerName}</span>}</td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{money(a.openAmount)}</td>
                  <td><Pill kind={STATUS[a.planStatus][0]}>{STATUS[a.planStatus][1]}</Pill></td>
                  <td>{a.value === null ? <span className="note">—</span> : <b style={{ color: scoreColor(a.value) }}>{a.value}</b>}</td>
                  <td>{a.vision === null ? <span className="note">—</span> : <b style={{ color: scoreColor(a.vision) }}>{a.vision}</b>}</td>
                  <td>{a.readiness === null ? <span className="note">—</span> : `${a.readiness}%`}</td>
                </tr>
              ))}
              {data?.length === 0 && <tr><td colSpan={7} className="empty">No accounts yet. They appear when the CRM is connected.</td></tr>}
            </tbody>
          </table>
        )}
      </section>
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
