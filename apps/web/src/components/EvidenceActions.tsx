import { createContext, useContext, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { forBuyer } from "@verity/core";
import { api, QUESTION_LABELS, STATUS_LABELS } from "../api";
import { LogForm } from "./AskForms";
import { BuyerConfirmCard, type ConfirmData } from "./BuyerConfirm";
import { Icon, Pill, shortDate } from "./ui";

/** Whose evidence this is. Only the owner of an open deal gets it, so nobody else sees a label they can't act on. */
interface Acting { deal: { id: string; name: string }; open: string | null; setOpen: (key: string | null) => void }
const Context = createContext<Acting | null>(null);

/** Makes the status labels inside it open what a rep can do about them, one at a time. */
export function EvidenceActions({ deal, children }: { deal: { id: string; name: string } | null; children: ReactNode }) {
  const [open, setOpen] = useState<string | null>(null);
  return <Context.Provider value={deal && { deal, open, setOpen }}>{children}</Context.Provider>;
}
export const useOpenEvidence = () => useContext(Context)?.open ?? null;

/** What a label is about: one piece of evidence, or a whole question. */
export interface About { questionKey: string; status: string; /** What was heard, when there is something to correct or confirm. */ summary?: string; fromRep?: boolean; speaker?: string | null }

/** A status label. "To confirm", "Contradicted", "At risk" and "Missing" open their choices; "Confirmed" has nothing to do. */
export function StatusLabel({ id, status }: { id: string; status: string }) {
  const c = useContext(Context);
  const pill = <Pill kind={status}>{STATUS_LABELS[status] ?? status}{c && status !== "verified" && <Icon name="chevron" size={12} />}</Pill>;
  if (!c || status === "verified") return pill;
  const on = c.open === id;
  return <button type="button" className="pillbtn" aria-expanded={on} title="See what you can do about this" onClick={() => c.setOpen(on ? null : id)}>{pill}</button>;
}

/** The choices for a label, shown under what it describes. */
export function EvidenceMenu({ id, about }: { id: string; about: About }) {
  const c = useContext(Context);
  return c?.open === id ? <Menu about={about} deal={c.deal} close={() => c.setOpen(null)} /> : null;
}

const WHY: Record<string, string> = {
  claimed: "This is waiting on the buyer. It turns Confirmed when they agree, or say it on a call or in an email Selverity has.",
  contradicted: "The buyer said this, and it doesn't match what was entered. Their next answer replaces it.",
  at_risk: "What the buyer said doesn't match what was entered. It clears when they answer again.",
  missing: "Nothing has been heard on this yet.",
};

function Menu({ about, deal, close }: { about: About; deal: { id: string; name: string }; close: () => void }) {
  const qc = useQueryClient();
  const [view, setView] = useState<"menu" | "email" | "link" | "note">("menu");
  const [saved, setSaved] = useState<string | undefined>();
  // What the choices were opened for: saving changes the evidence underneath.
  const [first] = useState(about);
  const q = useQuery({ queryKey: ["confirm", deal.id], queryFn: () => api<ConfirmData>(`/deals/${deal.id}/confirm`) });
  const refresh = () => qc.invalidateQueries({ predicate: (x) => x.queryKey[0] !== "ask" && x.queryKey[0] !== "me" });
  const speaker = first.speaker && q.data?.people.some((p) => p.name === first.speaker) ? first.speaker : "";

  if (view === "note") return (
    <div className="evact">
      <LogForm id={deal.id} name={deal.name} fill={{ questionKey: first.questionKey as never, summary: first.fromRep ? first.summary ?? "" : "", ...(speaker ? { buyerName: speaker } : {}) }} done={saved} onDone={setSaved} onCancel={close} />
      {saved && <button className="linkbtn" onClick={close}>Close</button>}
    </div>
  );
  const sent = q.data?.requests.find((r) => !r.completedAt && !r.expired && r.items.some((i) => i.questionKey === first.questionKey && !i.answer));
  if (view !== "menu") {
    // On the buyer's own words, ask about the rep's newest note on the question: that's what would replace them.
    const own = forBuyer(first.summary ?? "").slice(0, 500);
    const draft = q.data?.draft.filter((d) => d.questionKey === first.questionKey) ?? [];
    const asked = sent?.items.find((i) => i.questionKey === first.questionKey && !i.answer);
    const line = (first.fromRep ? draft.find((d) => d.statement === own) : draft[0] ?? (asked && { questionKey: first.questionKey, askId: null, statement: asked.statement })) ?? { questionKey: first.questionKey, askId: null, statement: own };
    return <div className="evact"><BuyerConfirmCard dealId={deal.id} only startWith={{ name: speaker, lines: [line], emailIt: view === "email" }} onAnswered={refresh} onCancel={close} /></div>;
  }
  const ask = first.status !== "missing";
  return (
    <div className="evact" role="group" aria-label={`${QUESTION_LABELS[first.questionKey]} What you can do`}>
      <p className="note">{sent ? `Sent to ${sent.buyerName} ${shortDate(sent.emailedAt ?? sent.createdAt)}. Waiting for their answer.` : WHY[first.status]}</p>
      <div className="evbtns">
        {ask && q.data?.canCheck && <button className="btn primary" onClick={() => setView("email")}>{sent ? "Email them again" : "Email the buyer to confirm"}</button>}
        {ask && q.data && <button className={`btn${q.data.canCheck ? "" : " primary"}`} onClick={() => setView("link")}>Get a link to send</button>}
        <button className={`btn${ask ? "" : " primary"}`} onClick={() => setView("note")}>{ask ? "Update what you heard" : "Add what you heard"}</button>
        <button className="btn" onClick={close}>Close</button>
      </div>
      {q.error && <div className="error">{(q.error as Error).message}</div>}
    </div>
  );
}
