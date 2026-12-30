import { createContext, useContext, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Side, SidesApart } from "@verity/core";
import { api, moneyK, type Me } from "../api";

const Ctx = createContext<{ side: Side; pick: (s: Side) => void }>({ side: "ours", pick: () => {} });
/** The side this person is looking from: our stages and calls, or the buyer's questions. */
export const useSide = () => useContext(Ctx).side;

/** Holds the choice for every screen. It changes at once and is saved for next time, on every device. */
export function SideProvider({ me, children }: { me: Me; children: ReactNode }) {
  const qc = useQueryClient();
  const show = (side: Side) => qc.setQueriesData<Me>({ queryKey: ["me"] }, (m) => m && { ...m, side });
  const m = useMutation({ mutationFn: (side: Side) => api("/me/side", { method: "PUT", body: JSON.stringify({ side }) }), scope: { id: "side" } });
  return <Ctx.Provider value={{ side: me.side, pick: (s) => { if (s !== me.side) { show(s); m.mutate(s); } } }}>{children}</Ctx.Provider>;
}

/** Flip between the two sides at any time. */
export function SideSwitch() {
  const { side, pick } = useContext(Ctx);
  return (
    <div className="sides" role="group" aria-label="See it from">
      {([["ours", "Our side"], ["buyer", "Buyer's side"]] as const).map(([k, l]) => <button key={k} aria-pressed={side === k} onClick={() => pick(k)}>{l}</button>)}
    </div>
  );
}

/** One line where our side is ahead of the buyer. Shown on both sides, so nobody has to flip to find it. The buyer's side already has their question. */
export function ApartLine({ apart }: { apart: SidesApart | null }) {
  const side = useSide();
  return apart && <div className="apart" role="note">{side === "buyer" ? `${apart.ours}.` : apart.line}</div>;
}

/** The open deals where the two sides don't fit, biggest first. */
export function ApartCard({ count, amount, deals }: { count: number; amount: number; deals: { id: string; name: string; amount: number; line: string }[] }) {
  if (!count) return null;
  return (
    <section id="apart" className="card apartcard" aria-label="Where the two sides disagree">
      <div className="card-head"><h2>Where the two sides disagree</h2><span className="note">{count} deal{count === 1 ? "" : "s"}, {moneyK(amount)}</span></div>
      {deals.map((d) => <Link key={d.id} to={`/deals/${d.id}`}><b>{d.name}</b><span>{d.line}</span><b>{moneyK(d.amount)}</b></Link>)}
    </section>
  );
}
