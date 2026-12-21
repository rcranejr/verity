import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Me, type ModuleInfo } from "../api";
import { Pill } from "../components/ui";

const KINDS: [ModuleInfo["kind"], string, string][] = [
  ["qualification", "Qualification", "How deals are qualified and scored in the Deal Room."],
  ["discovery", "Discovery", "How reps uncover the problem and the future state. Scored from deal evidence and the account plan."],
  ["forecast", "Forecast management", "How the forecast is built, called and rolled up."],
  ["pipeline", "Pipeline management", "How deals move through stages and how pace is judged."],
  ["coaching", "Coaching", "Rep behavior scored from calls, used in the Manager Hub."],
];

/** Admin: turn methodology modules on and off. Licensed modules need a license reference. */
export function Modules({ me }: { me: Me }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["modules"], queryFn: () => api<ModuleInfo[]>("/modules") });
  const [licenses, setLicenses] = useState<Record<string, string>>({});
  const m = useMutation({
    mutationFn: ({ key, enabled, licenseRef }: { key: string; enabled: boolean; licenseRef?: string }) =>
      api(`/admin/modules/${key}`, { method: "PUT", body: JSON.stringify({ enabled, ...(licenseRef !== undefined ? { licenseRef } : {}) }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["modules"] }),
  });
  if (me.role !== "admin") return <div className="error">Only admins can manage methodologies.</div>;
  return (
    <>
      <div className="page-head"><div><div className="crumb">Admin</div><h1>Methodologies and modules</h1></div></div>
      <div className="card note" style={{ fontSize: 14 }}>
        <b style={{ color: "var(--ink)" }}>Included</b> modules come with Selverity. <b style={{ color: "var(--ink)" }}>Licensed</b> modules belong to the training company named,
        and stay off until you enter your license or agreement reference. Every methodology scores the same evidence, so turning one on or off never loses data.
      </div>
      {m.error && <div className="error">{(m.error as Error).message}</div>}
      {KINDS.map(([kind, title, hint]) => {
        const mods = q.data?.filter((x) => x.kind === kind) ?? [];
        if (!mods.length) return null;
        return (
          <section key={kind} className="card" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <h2>{title}</h2><div className="note" style={{ marginBottom: 8 }}>{hint}</div>
            {mods.map((x) => (
              <div key={x.key} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", gap: 16, alignItems: "center", padding: "14px 0", borderTop: "1px solid var(--line-soft)" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <b>{x.name}</b>
                    {x.core ? <Pill kind="commit">Core</Pill> : x.tier === "licensed" ? <Pill kind="claimed">Licensed · {x.rightsHolder}</Pill> : <Pill kind="verified">Included</Pill>}
                  </div>
                  <div className="note">{x.description}</div>
                  {x.tier === "licensed" && !x.enabled && (
                    <input aria-label={`License reference for ${x.name}`} placeholder="License or agreement reference" value={licenses[x.key] ?? ""}
                      onChange={(e) => setLicenses({ ...licenses, [x.key]: e.target.value })} style={{ maxWidth: 320, marginTop: 6 }} />
                  )}
                </div>
                {x.core ? <span className="note">Always on</span> : (
                  <button className={`btn ${x.enabled ? "" : "primary"}`} disabled={m.isPending || (x.tier === "licensed" && !x.enabled && !(licenses[x.key] ?? "").trim())}
                    onClick={() => m.mutate({ key: x.key, enabled: !x.enabled, licenseRef: x.tier === "licensed" && !x.enabled ? licenses[x.key] : undefined })}>
                    {x.enabled ? "Turn off" : "Turn on"}
                  </button>
                )}
              </div>
            ))}
          </section>
        );
      })}
    </>
  );
}
