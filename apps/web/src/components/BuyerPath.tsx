import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { WHAT_MATTERS, type BuyerPerson } from "@verity/core";
import { api, type DealRoom } from "../api";
import { Avatar, Icon, Pill } from "./ui";

const first = (n: string) => n.split(" ")[0]!;

const STATE: Record<string, string> = { verified: "Answered", claimed: "To confirm", at_risk: "At risk", missing: "Open" };

/** An answer's view of a deal, from the buyer's chair: the question they're on, then what matters most to each person there. */
export function BuyerPath({ room, onSaved }: { room: DealRoom; onSaved: () => void }) {
  const { path, people, deal } = room, [all, setAll] = useState(false);
  const at = path.steps.find((s) => s.key === path.current);
  const shown = all ? people : people.slice(0, 4);
  return (
    <section className="card bpath" aria-label="In the buyer's shoes">
      <div>
        <div className="note">{!at ? "This deal is closed" : deal.is_won ? "They bought. Now they're asking" : at.status === "at_risk" ? "They may be back to asking" : "They may be asking"}</div>
        <h2 className="bq">{at ? <>&ldquo;{at.question}&rdquo;</> : "They chose not to go ahead."}</h2>
        {at && <div style={{ color: "var(--ink-2)" }}>{at.help}</div>}
      </div>
      <ol className="bsteps">
        {path.steps.filter((s) => !(s.untracked && s.key !== path.current)).map((s) => {
          const now = s.key === path.current, state = s.key === "paid_off" ? "After they buy" : now && s.status === "missing" ? "They're here" : STATE[s.status];
          return (
            <li key={s.key} className={`${s.status}${now ? " now" : ""}`} aria-current={now ? "step" : undefined}>
              <i aria-hidden="true">{s.status === "verified" && <Icon name="check" size={11} />}</i><span>{s.question}</span><em>{state}</em>
            </li>
          );
        })}
      </ol>
      <div>
        <h3>What matters most to them</h3>
        {people.length === 0 && <div className="note" style={{ marginTop: 6 }}>Nobody on their side has a name here yet. They show up as they talk to you, or when you add them to the account plan.</div>}
        {shown.map((p) => <Person key={p.name} p={p} dealId={deal.id} canAct={room.canAct} onSaved={onSaved} />)}
        {people.length > 4 && <button className="btn link" style={{ marginTop: 12 }} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${people.length - 4} more`}</button>}
      </div>
    </section>
  );
}

/** The people on the buyer's side, and what matters most to each of them. */
export function DealPeople({ room, onSaved }: { room: DealRoom; onSaved: () => void }) {
  const { people, deal } = room, [all, setAll] = useState(false);
  return (
    <section className="card copeople">
      <h2>Who decides, and what matters to them</h2>
      {people.length === 0 && <div className="note">Nobody on their side has a name here yet. They show up as they talk to you, or when you add them to the account plan.</div>}
      {(all ? people : people.slice(0, 3)).map((p) => <Person key={p.name} p={p} dealId={deal.id} canAct={room.canAct} onSaved={onSaved} />)}
      {people.length > 3 && <button className="btn link" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${people.length - 3} more`}</button>}
    </section>
  );
}

function Person({ p, dealId, canAct, onSaved }: { p: BuyerPerson; dealId: string; canAct: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState(false), [text, setText] = useState("");
  const m = useMutation({
    mutationFn: () => api(`/deals/${dealId}/note`, { method: "POST", body: JSON.stringify({ heardFrom: p.name, points: [{ questionKey: "criteria", summary: text.trim() }] }) }),
    onSuccess: () => { setOpen(false); setText(""); onSaved(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (text.trim().length >= 3) m.mutate(); };
  return (
    <div className="bperson">
      <Avatar name={p.name} size={40} />
      <div className="who"><b>{p.name}</b><div className="note">{p.title ?? (p.heard ? "" : "Not heard from yet")}</div></div>
      <div className="what">
        {p.matters ? <><div>{p.matters.quoted ? <>&ldquo;{p.matters.text}&rdquo;</> : p.matters.text}</div>{!p.matters.confirmed && <Pill kind="claimed">To confirm</Pill>}</>
          : !open && <div className="note">Ask {first(p.name)}: <b style={{ color: "var(--ink)" }}>&ldquo;{WHAT_MATTERS}&rdquo;</b></div>}
        {open ? (
          <form onSubmit={submit}>
            <input autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={500} aria-label={`What ${p.name} said matters most`} placeholder="In their words. One line is fine." />
            <button className="btn primary" disabled={text.trim().length < 3 || m.isPending}>{m.isPending ? "Saving…" : "Save"}</button>
            <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
          </form>
        ) : canAct && !p.matters && <button className="btn small" onClick={() => setOpen(true)} aria-label={`Add what ${p.name} said`}>They told me</button>}
        {m.error && <div className="error">{(m.error as Error).message}</div>}
        {p.next && (p.next.why === "changed" || (p.matters && p.next.step !== "matters")) && <div className="note">{p.next.why === "changed" ? `${first(p.name)} raised a doubt. Go back to` : `Not heard from ${first(p.name)} yet on`} &ldquo;{p.next.question}&rdquo;</div>}
      </div>
    </div>
  );
}
