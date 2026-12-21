import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { Icon, Skeleton } from "./ui";

interface GateCheck { key: string; label: string; meaning: string; cleared: boolean; missing: string[] }
interface Gates { ontologyVersion: string; current: number; gates: GateCheck[]; stageGap: string | null }

/**
 * The buyer journey for one deal, checked against the gate rules in the published ontology. A gate clears only on
 * buyer evidence, and when one doesn't, the rule that failed says exactly what's missing.
 */
export function BuyerJourney({ dealId }: { dealId: string }) {
  const q = useQuery({ queryKey: ["deal", dealId, "gates"], queryFn: () => api<Gates>(`/deals/${dealId}/gates`) });
  if (q.isLoading) return <Skeleton height={120} />;
  if (q.error || !q.data) return null;
  const { gates, current, ontologyVersion, stageGap } = q.data;
  const working = gates[current - 1];
  return (
    <section className="card">
      <div className="card-head">
        <h2>Buyer journey</h2>
        <span className="note">Each gate clears on buyer evidence, checked against Selverity's rules (ontology {ontologyVersion})</span>
      </div>
      {stageGap && <div className="stagegap" role="note"><Icon name="alert" size={14} /> {stageGap}</div>}
      <ol className="journey" aria-label="Journey gates">
        {gates.map((g, i) => {
          const state = i + 1 < current ? "done" : i + 1 === current ? "now" : g.cleared ? "ahead-ok" : "ahead";
          return (
            <li key={g.key} className={`gate ${state}`} title={g.meaning}>
              <span className="mark">{state === "done" || state === "ahead-ok" ? <Icon name="check" size={13} /> : i + 1}</span>
              <span className="name">{g.label}</span>
            </li>
          );
        })}
      </ol>
      {working ? (
        <div className="journey-why">
          <div className="lbl">To clear {working.label}</div>
          <ul>{working.missing.map((m) => <li key={m}>{m}</li>)}</ul>
        </div>
      ) : <div className="note" style={{ marginTop: 12 }}>Every gate is cleared.</div>}
    </section>
  );
}
