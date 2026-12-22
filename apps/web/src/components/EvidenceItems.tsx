import { STATUS_LABELS, type Evidence } from "../api";
import { Pill, shortDate } from "./ui";

const sourceLine = (e: Evidence) =>
  [e.speaker, e.source_type === "rep_entry" ? "rep entry" : e.source_type === "buyer_action" && e.source_ref.startsWith("confirm:") ? "Buyer Confirm" : e.source_type, e.source_ref.includes("@") ? e.source_ref.split("@").pop() : null, shortDate(e.occurred_at)]
    .filter(Boolean).join(" · ");

/** What backs one Deal Proof question: the buyer's words first-hand, or what the rep entered, with the source under each. */
export function EvidenceItems({ items, cited }: { items: Evidence[]; cited?: string[] }) {
  if (!items.length) return <div className="note">No evidence yet.</div>;
  // The pieces an answer cites always show, and so does the last thing the buyer said, even when newer notes would push them out.
  const buyer = items.find((e) => e.source_type !== "rep_entry");
  const must = items.filter((e) => cited?.includes(e.id) || e === buyer);
  const room = Math.max(0, 3 - must.length);
  const more = items.filter((e) => !must.includes(e)).slice(0, room);
  const shown = [...items.filter((e) => cited?.includes(e.id)), ...items.filter((e) => !cited?.includes(e.id) && (must.includes(e) || more.includes(e)))];
  return shown.map((e) => (
    <div key={e.id} className={`quote ${e.status === "contradicted" ? "bad" : e.source_type === "rep_entry" ? "rep" : ""}${cited?.includes(e.id) ? " cited" : ""}`}>
      <div>{e.quote ? <>&ldquo;{e.quote}&rdquo;</> : e.summary}</div>
      <div className="note" style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 2 }}>
        {sourceLine(e)}{e.status !== "verified" && <Pill kind={e.status}>{STATUS_LABELS[e.status]}</Pill>}
      </div>
    </div>
  ));
}
