import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CustomFieldDef } from "@verity/core";
import { api } from "../api";
import { Icon } from "./ui";

interface FieldRow extends CustomFieldDef {
  value: string | number | boolean | null; status: "verified" | "claimed" | null;
  evidence: { id: string; summary: string; quote: string | null } | null; setBy: string | null; setAt: string | null;
}
interface Evidence { id: string; summary: string; quote: string | null; source_type: string; occurred_at: string }
interface Fields { fields: FieldRow[]; evidence: Evidence[] }

type Draft = { value: string | boolean; evidenceId: string };
const toDraft = (f: FieldRow): Draft => ({ value: f.type === "boolean" ? f.value === true : f.value === null ? "" : String(f.value), evidenceId: f.evidence?.id ?? "" });
const shown = (f: FieldRow) => (f.value === null ? "—" : f.type === "boolean" ? (f.value ? "Yes" : "No") : f.type === "number" ? Number(f.value).toLocaleString() : String(f.value));

/**
 * The company's own fields on one deal or account. Anyone who can see the record fills them in. A value typed in
 * is claimed; on deal fields that ask for proof, pointing it at the buyer's own words makes it verified.
 */
export function CustomFields({ concept, id }: { concept: "deal" | "account"; id: string }) {
  const qc = useQueryClient();
  const key = ["fields", concept, id];
  const q = useQuery({ queryKey: key, queryFn: () => api<Fields>(`/records/${concept}/${id}/fields`) });
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>({ value: "", evidenceId: "" });
  const save = useMutation({
    mutationFn: (f: FieldRow) => api(`/records/${concept}/${id}/fields/${f.key}`, { method: "PUT",
      body: JSON.stringify({ value: f.type === "boolean" ? draft.value : draft.value === "" ? null : draft.value, evidenceId: draft.evidenceId || null }) }),
    onSuccess: () => { setEditing(null); qc.invalidateQueries({ queryKey: key }); },
  });
  if (!q.data || q.data.fields.length === 0) return null;
  const { fields, evidence } = q.data;

  return (
    <section className="card">
      <div className="card-head"><h2>Your fields</h2><span className="note">Typed-in values stay to confirm until they point to the buyer's own words</span></div>
      <dl className="cfvals">
        {fields.map((f) => (
          <div key={f.key} className="cfval">
            <dt>{f.label}{f.help && <span className="note"> · {f.help}</span>}</dt>
            {editing === f.key ? (
              <dd>
                <form className="cfedit" onSubmit={(e) => { e.preventDefault(); save.mutate(f); }}>
                  {f.type === "boolean" ? (
                    <label><input type="checkbox" checked={draft.value === true} onChange={(e) => setDraft({ ...draft, value: e.target.checked })} /> Yes</label>
                  ) : f.type === "choice" ? (
                    <select aria-label={f.label} value={String(draft.value)} onChange={(e) => setDraft({ ...draft, value: e.target.value })}>
                      <option value="">—</option>{(f.options ?? []).map((o) => <option key={o}>{o}</option>)}
                    </select>
                  ) : (
                    <input aria-label={f.label} type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"} value={String(draft.value)} maxLength={500}
                      onChange={(e) => setDraft({ ...draft, value: e.target.value })} autoFocus />
                  )}
                  {f.needsProof && (
                    <select aria-label="Backed by" value={draft.evidenceId} onChange={(e) => setDraft({ ...draft, evidenceId: e.target.value })}>
                      <option value="">No buyer evidence (to confirm)</option>
                      {evidence.map((ev) => <option key={ev.id} value={ev.id}>{(ev.quote ? `"${ev.quote}"` : ev.summary).slice(0, 90)}</option>)}
                    </select>
                  )}
                  <button className="btn primary small" disabled={save.isPending}>Save</button>
                  <button type="button" className="linkbtn" onClick={() => setEditing(null)}>Cancel</button>
                  {save.error && <span className="error">{(save.error as Error).message}</span>}
                </form>
              </dd>
            ) : (
              <dd>
                <span>{shown(f)}</span>
                {f.status && <span className={`pill ${f.status === "verified" ? "verified" : "claimed"}`}>{f.status === "verified" ? "Confirmed" : "To confirm"}</span>}
                {f.evidence && <span className="note" title={f.evidence.summary}><Icon name="quote" size={12} /> {(f.evidence.quote ?? f.evidence.summary).slice(0, 80)}</span>}
                <button className="linkbtn" aria-label={`Edit ${f.label}`} onClick={() => { setDraft(toDraft(f)); setEditing(f.key); }}>Edit</button>
              </dd>
            )}
          </div>
        ))}
      </dl>
    </section>
  );
}
