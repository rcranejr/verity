import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, type AdminUser, type Me } from "../api";
import { CrmChoices } from "../components/CrmChoices";
import { Icon, Pill, Skeleton } from "../components/ui";

type Provider = "hubspot" | "salesforce";
interface Run { id: string; trigger: string; started_at: string; finished_at: string | null; status: "running" | "ok" | "error"; error: string | null;
  summary: { owners?: number; deals?: number; dealsSkippedUnknownOwner?: number; activities?: number | null; writeBack?: { pushed: number; failed: number; errors?: string[] }; newRecords?: { sent: number }; warnings?: string[] } }
interface ProviderStatus {
  provider: Provider; name: string; configured: boolean; redirectUri: string | null;
  connection: null | { status: "connected" | "error"; external_account_id: string; external_account_name: string | null; scopes: string[] | null;
    connected_at: string; connected_by: string | null; last_synced_at: string | null; last_error: string | null };
  runs: Run[];
  writeBack: { waiting: number; errors: string[] } | null;
  newRecords: { waiting: number; errors: string[]; reconnect: boolean } | null;
}
interface Owner { crm_owner_id: string; email: string | null; name: string | null; active: boolean; user_id: string | null; user_name: string | null; user_role: string | null; deals: number }
interface Stages { crmStages: { id: string; label: string; pipeline: string | null; probability: number | null; isClosed: boolean; isWon: boolean }[]; mapping: Record<string, string>; verityStages: { key: string; label: string }[] }

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never");
const SETTINGS: Record<Provider, string> = { hubspot: "HUBSPOT_CLIENT_ID and HUBSPOT_CLIENT_SECRET", salesforce: "SALESFORCE_CLIENT_ID and SALESFORCE_CLIENT_SECRET" };

/** Admin: connect the company's CRM, watch syncs, choose who becomes a user, and map stages. */
export function Integrations({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const q = useQuery({
    queryKey: ["integrations"], queryFn: () => api<{ tokenKeyConfigured: boolean; providers: ProviderStatus[]; testData: null | { granted: boolean; lastFill: { created_at: string; details: { companies: number; deals: number } } | null } }>("/integrations"),
    refetchInterval: (query) => (query.state.data?.providers.some((p) => p.runs[0]?.status === "running") ? 2000 : false),
  });
  const connect = useMutation({
    mutationFn: (p: Provider) => api<{ authorizeUrl: string }>(`/integrations/${p}/connect`, { method: "POST" }),
    onSuccess: (r) => { window.location.href = r.authorizeUrl; },
  });
  const sync = useMutation({
    mutationFn: (p: Provider) => api(`/integrations/${p}/sync`, { method: "POST" }),
    onSettled: () => { qc.invalidateQueries({ queryKey: ["integrations"] }); qc.invalidateQueries({ queryKey: ["owners"] }); },
  });
  const fill = useMutation({
    mutationFn: () => api<{ created: { companies: number; contacts: number; deals: number }; sync: { status: string } }>("/integrations/hubspot/test-data", { method: "POST" }),
    onSettled: () => { qc.invalidateQueries({ queryKey: ["integrations"] }); qc.invalidateQueries({ queryKey: ["owners"] }); },
  });
  const disconnect = useMutation({
    mutationFn: (p: Provider) => api(`/integrations/${p}/disconnect`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["integrations"] }),
  });

  if (me.role !== "admin" && me.role !== "revops") return <div className="error">Only admins can manage CRM connections.</div>;
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  if (!q.data) return <><Skeleton height={80} /><Skeleton height={240} /></>;
  const connectedParam = params.get("connected");
  const errorParam = params.get("error");
  const err = (connect.error ?? sync.error ?? disconnect.error ?? fill.error) as ApiError | null;

  return (
    <>
      <div className="page-head"><div><div className="crumb">CRM connection</div><h1>How Selverity and your CRM work together</h1></div></div>
      {connectedParam && <div className="success" onClick={() => setParams({})}>Connected. Selverity is running the first sync now; it usually takes under a minute.</div>}
      {errorParam && <div className="error" onClick={() => setParams({})}>{errorParam}</div>}
      {err && <div className="error">{err.message}</div>}
      {!q.data.tokenKeyConfigured && (
        <div className="error">This server can't store CRM credentials yet: the CRM_TOKEN_KEY setting is missing.</div>
      )}

      <CrmChoices />

      {q.data.providers.map((p) => {
        const c = p.connection;
        const last = p.runs[0];
        return (
          <section key={p.provider} className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="card-head" style={{ marginBottom: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <h2>{p.name}</h2>
                {c ? <Pill kind={c.status === "connected" ? "verified" : "at_risk"}>{c.status === "connected" ? "Connected" : "Sync error"}</Pill>
                  : p.configured ? <Pill kind="missing">Not connected</Pill> : <Pill kind="missing">Not set up</Pill>}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                {c ? (
                  <>
                    <button className="btn primary" disabled={sync.isPending || last?.status === "running"} onClick={() => sync.mutate(p.provider)}>
                      <Icon name="upload" />{sync.isPending || last?.status === "running" ? "Syncing…" : "Sync now"}
                    </button>
                    {me.role === "admin" && <button className="btn" onClick={() => { if (confirm(`Disconnect ${p.name}? Selverity keeps the deals it already has, but stops syncing.`)) disconnect.mutate(p.provider); }}>Disconnect</button>}
                  </>
                ) : (
                  <button className="btn primary" disabled={!p.configured || !q.data.tokenKeyConfigured || connect.isPending || me.role !== "admin"} onClick={() => connect.mutate(p.provider)}>
                    Connect {p.name}
                  </button>
                )}
              </div>
            </div>

            {!p.configured && (
              <div className="note">
                To turn this on, add {SETTINGS[p.provider]} to the server's settings (in Render: the service's Environment page), from your {p.name} app.
                The app's redirect URL must be exactly: <code style={{ userSelect: "all" }}>{p.redirectUri}</code>
              </div>
            )}

            {c && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12, fontSize: 14 }}>
                <div><div className="lbl">Account</div>{c.external_account_name ?? c.external_account_id}<div className="note">ID {c.external_account_id}</div></div>
                <div><div className="lbl">Connected</div>{when(c.connected_at)}<div className="note">by {c.connected_by ?? "—"}</div></div>
                <div><div className="lbl">Last sync</div>{last ? when(last.finished_at ?? last.started_at) : "never"}<div className="note">Every 15 minutes, plus Sync now</div></div>
              </div>
            )}
            {c?.last_error && <div className="error">Last sync failed: {c.last_error}</div>}
            {p.writeBack && p.writeBack.waiting > 0 && (
              <div className={p.writeBack.errors.length ? "error" : "note"}>
                {p.writeBack.waiting} approved change{p.writeBack.waiting === 1 ? "" : "s"} waiting to be written to {p.name}.
                {p.writeBack.errors.length ? <> {p.name} refused: {p.writeBack.errors.join("; ")}</> : " They go out on the next sync, or click Sync now."}
              </div>
            )}

            {c && p.newRecords?.reconnect && (
              <div className="error">{p.name} hasn&rsquo;t allowed Selverity to add companies and people yet, so new deals and customers can&rsquo;t go there. {me.role === "admin" ? "Click Disconnect, then Connect again and approve." : "Ask an admin to disconnect and connect it again."}</div>
            )}
            {c && p.newRecords && p.newRecords.waiting > 0 && !p.newRecords.reconnect && (
              <div className={p.newRecords.errors.length ? "error" : "note"}>
                {p.newRecords.waiting} new record{p.newRecords.waiting === 1 ? "" : "s"} (deals, customers or people) waiting to go to {p.name}.
                {p.newRecords.errors.length ? <> What&rsquo;s stopping them: {p.newRecords.errors.join("; ")}.</> : " They go out on the next sync, or click Sync now."}
              </div>
            )}

            {p.runs.length > 0 && (
              <div>
                <div className="lbl" style={{ marginBottom: 6 }}>Recent syncs</div>
                {p.runs.map((r) => (
                  <div key={r.id} style={{ display: "flex", gap: 12, fontSize: 13, padding: "6px 0", borderTop: "1px solid var(--line)", flexWrap: "wrap", alignItems: "baseline" }}>
                    <span style={{ width: 120 }}>{when(r.started_at)}</span>
                    <Pill kind={r.status === "ok" ? "verified" : r.status === "running" ? "commit" : "at_risk"}>{r.status === "ok" ? "OK" : r.status === "running" ? "Running" : "Failed"}</Pill>
                    <span className="note">{r.trigger}</span>
                    <span style={{ flex: 1, minWidth: 240 }}>
                      {r.status === "error" ? r.error : r.status === "ok" ? (
                        <>
                          {r.summary.deals ?? 0} deals · {r.summary.owners ?? 0} owners · {r.summary.activities ?? "no"} activities
                          {r.summary.writeBack && r.summary.writeBack.pushed > 0 ? ` · ${r.summary.writeBack.pushed} approved change${r.summary.writeBack.pushed === 1 ? "" : "s"} written to the CRM` : ""}
                          {r.summary.newRecords?.sent ? ` · ${r.summary.newRecords.sent} new record${r.summary.newRecords.sent === 1 ? "" : "s"} sent to the CRM` : ""}
                          {r.summary.writeBack && r.summary.writeBack.failed > 0 ? <span style={{ color: "var(--red)" }}> · {r.summary.writeBack.failed} couldn't be written: {(r.summary.writeBack.errors ?? []).join("; ")}</span> : null}
                          {r.summary.dealsSkippedUnknownOwner ? <span style={{ color: "var(--amber)" }}> · {r.summary.dealsSkippedUnknownOwner} deal{r.summary.dealsSkippedUnknownOwner === 1 ? "" : "s"} skipped: owner isn't a Selverity user yet (add them below)</span> : null}
                          {r.summary.warnings?.map((w) => <div key={w} className="note" style={{ color: "var(--amber)" }}>{w}</div>)}
                        </>
                      ) : null}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {c && p.provider === "hubspot" && q.data.testData && (
              <div style={{ border: "1px dashed var(--line)", borderRadius: 12, padding: 14, display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
                <div style={{ flex: "1 1 380px" }}>
                  <div style={{ fontWeight: 600 }}>Fill my test CRM <Pill kind="missing">Staging only</Pill></div>
                  <div className="note">
                    Creates 6 made-up companies with buying teams and about 8 deals across your stages, owned by you, in the connected HubSpot test account, then syncs.
                    {q.data.testData.lastFill && <> Last filled {when(q.data.testData.lastFill.created_at)}. Running it again only adds what's missing.</>}
                  </div>
                  {!q.data.testData.granted && (
                    <div className="note" style={{ color: "var(--amber)", marginTop: 4 }}>
                      Needs two more HubSpot permissions (create companies and contacts). Upload the updated Selverity app in HubSpot, then click Disconnect and Connect HubSpot again.
                    </div>
                  )}
                </div>
                <button className="btn" disabled={!q.data.testData.granted || fill.isPending || me.role !== "admin"}
                  onClick={() => { if (confirm("Create made-up companies, contacts and deals in the connected HubSpot account? Only do this in a test account.")) fill.mutate(); }}>
                  {fill.isPending ? "Filling…" : "Fill my test CRM"}
                </button>
                {fill.isSuccess && <div className="success" style={{ flexBasis: "100%" }}>Created {fill.data.created.companies} companies, {fill.data.created.contacts} contacts and {fill.data.created.deals} deals in HubSpot (skipping any that already existed), and synced them. Open Deals to see them.</div>}
              </div>
            )}
            {c && <Owners provider={p.provider} canEdit={me.role === "admin"} />}
            {c && <StageMapping provider={p.provider} canEdit={me.role === "admin"} />}
          </section>
        );
      })}
      <div className="note">Selverity stores CRM access tokens encrypted and never shows them. Disconnecting deletes them. To fully revoke access, also uninstall the Selverity app in your CRM.</div>
    </>
  );
}

function Owners({ provider, canEdit }: { provider: Provider; canEdit: boolean }) {
  const qc = useQueryClient();
  const owners = useQuery({ queryKey: ["owners", provider], queryFn: () => api<Owner[]>(`/integrations/${provider}/owners`) });
  const users = useQuery({ queryKey: ["admin-users"], queryFn: () => api<AdminUser[]>("/admin/users") });
  const [picks, setPicks] = useState<Record<string, { role: string; managerId: string }>>({});
  const importUsers = useMutation({
    mutationFn: () => api<{ created: number }>(`/integrations/${provider}/owners/import`, { method: "POST", body: JSON.stringify({
      people: Object.entries(picks).map(([crmOwnerId, v]) => ({ crmOwnerId, role: v.role, managerId: v.managerId || null })) }) }),
    onSuccess: () => { setPicks({}); qc.invalidateQueries({ queryKey: ["owners"] }); qc.invalidateQueries({ queryKey: ["admin-users"] }); },
  });
  const managers = (users.data ?? []).filter((u) => u.active && ["manager", "vp", "cro", "cco", "admin"].includes(u.role));
  const list = owners.data ?? [];
  const unmatched = list.filter((o) => !o.user_id && o.email && o.active);
  return (
    <div>
      <div className="card-head" style={{ marginBottom: 6 }}>
        <div className="lbl">People in the CRM</div>
        {canEdit && Object.keys(picks).length > 0 && (
          <button className="btn primary" disabled={importUsers.isPending} onClick={() => importUsers.mutate()}>Add {Object.keys(picks).length} as Selverity user{Object.keys(picks).length === 1 ? "" : "s"}</button>
        )}
      </div>
      {list.length === 0 ? <div className="note">No CRM users yet. They appear after the first sync.</div> : (
        <table>
          <thead><tr><th>Name</th><th>Email</th><th>In Selverity</th><th>{unmatched.length && canEdit ? "Add as" : ""}</th></tr></thead>
          <tbody>{list.map((o) => {
            const pick = picks[o.crm_owner_id];
            return (
              <tr key={o.crm_owner_id}>
                <td>{o.name ?? "—"}{!o.active && <span className="note"> · inactive</span>}</td>
                <td className="note">{o.email ?? "no email"}</td>
                <td>{o.user_id ? <><Pill kind="verified">{o.user_role}</Pill> <span className="note">{o.deals} deals</span></> : <Pill kind="missing">Not a user</Pill>}</td>
                <td>{!o.user_id && o.email && o.active && canEdit && (
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input type="checkbox" aria-label={`Add ${o.name ?? o.email}`} checked={!!pick}
                      onChange={(e) => { const next = { ...picks }; if (e.target.checked) next[o.crm_owner_id] = { role: "rep", managerId: "" }; else delete next[o.crm_owner_id]; setPicks(next); }} />
                    {pick && (
                      <>
                        <select value={pick.role} onChange={(e) => setPicks({ ...picks, [o.crm_owner_id]: { ...pick, role: e.target.value } })}>
                          {["rep", "manager", "vp", "cro", "cco", "revops", "admin", "se", "csm"].map((r) => <option key={r} value={r}>{r}</option>)}
                        </select>
                        <select value={pick.managerId} onChange={(e) => setPicks({ ...picks, [o.crm_owner_id]: { ...pick, managerId: e.target.value } })}>
                          <option value="">No manager</option>
                          {managers.map((m) => <option key={m.id} value={m.id}>Reports to {m.name}</option>)}
                        </select>
                      </>
                    )}
                  </div>
                )}</td>
              </tr>
            );
          })}</tbody>
        </table>
      )}
      {importUsers.isSuccess && <div className="success" style={{ marginTop: 8 }}>Added {importUsers.data.created}. Their deals arrive on the next sync. Click Sync now to pull them in right away.</div>}
      {importUsers.error && <div className="error" style={{ marginTop: 8 }}>{(importUsers.error as Error).message}</div>}
    </div>
  );
}

function StageMapping({ provider, canEdit }: { provider: Provider; canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["stages", provider], queryFn: () => api<Stages>(`/integrations/${provider}/stages`) });
  const [mapping, setMapping] = useState<Record<string, string>>({});
  useEffect(() => { if (q.data) setMapping(q.data.mapping); }, [q.data]);
  const save = useMutation({
    mutationFn: () => api(`/integrations/${provider}/stages`, { method: "PUT", body: JSON.stringify({ mapping }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["stages", provider] }),
  });
  if (q.isLoading) return <Skeleton height={120} />;
  if (q.error || !q.data) return <div className="error">Couldn't read the CRM's stages: {(q.error as Error)?.message}</div>;
  const changed = JSON.stringify(mapping) !== JSON.stringify(q.data.mapping);
  return (
    <div>
      <div className="card-head" style={{ marginBottom: 6 }}>
        <div className="lbl">Stage mapping</div>
        {canEdit && <button className="btn" disabled={!changed || save.isPending} onClick={() => save.mutate()}>Save mapping</button>}
      </div>
      <div className="note" style={{ marginBottom: 6 }}>How each CRM stage counts in Selverity's forecast. Saving re-reads every deal on the next sync.</div>
      <table>
        <thead><tr><th>CRM stage</th><th style={{ textAlign: "right" }}>CRM probability</th><th>Counts in Selverity as</th></tr></thead>
        <tbody>{q.data.crmStages.map((st) => (
          <tr key={st.id}>
            <td>{st.pipeline ? <span className="note">{st.pipeline} · </span> : null}{st.label}</td>
            <td style={{ textAlign: "right" }} className="note">{st.probability === null ? "—" : `${Math.round(st.probability * 100)}%`}</td>
            <td>
              <select disabled={!canEdit} value={mapping[st.id] ?? ""} onChange={(e) => setMapping({ ...mapping, [st.id]: e.target.value })} aria-label={`Selverity stage for ${st.label}`}>
                {q.data.verityStages.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
              </select>
            </td>
          </tr>
        ))}</tbody>
      </table>
      {save.isSuccess && !changed && <div className="success" style={{ marginTop: 8 }}>Saved. Deals pick up the new mapping on the next sync.</div>}
    </div>
  );
}
