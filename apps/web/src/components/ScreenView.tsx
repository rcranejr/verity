import { Fragment, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BUYER_QUESTIONS, isDealLike, recordSource, SCREEN_QUESTION_LABELS, type QuestionKey, type ScreenDef, type ScreenField, type ScreenGroup, type ScreenOf } from "@verity/core";
import { api, money, moneyK, STATUS_LABELS } from "../api";
import { BuyerConfirmCard, type ConfirmData } from "./BuyerConfirm";
import { Bar, Icon, Pill, shortDate } from "./ui";

type Value = string | number | boolean | null;
export interface ShownRecord {
  id: string; values: Record<string, Value>; state: Record<string, "verified" | "claimed">;
  said: Record<string, { who: string | null; text: string; at: string }>;
  /** The deal's proposal, and its summary when the screen shows it. */
  hasProposal: boolean; dealId: string | null; accountId: string | null; /** Its own page. */ link: string | null; summary: { text: string; said: boolean | null; source: string | null }[];
  /** This person owns the deal and its buyer still has to answer. */
  canAsk: boolean; askedAt: string | null;
}
export interface ShownScreen { count: number; amount: number; confirmed: number; more: number; groups: ScreenGroup[]; records: ShownRecord[] }

/** One value, with its proof: where the buyer stands, and who said so. */
function Cell({ f, r }: { f: ScreenField; r: ShownRecord }) {
  const v = r.values[f.key] ?? null;
  if (f.key === "p.summary") return r.summary.length ? <ul className="ssummary">{r.summary.map((x, i) => <li key={i}><span>{x.text}</span>{x.said !== null && <span title={x.source ?? undefined}><Pill kind={x.said ? "verified" : "claimed"}>{STATUS_LABELS[x.said ? "verified" : "claimed"]}</Pill></span>}</li>)}
    {r.summary.every((x) => x.said === null) && <li className="note">What the buyer wants isn&rsquo;t in the account plan yet.</li>}</ul>
    : <span className="note">{r.hasProposal ? "No summary yet" : "No proposal"}</span>;
  if (f.question) {
    const s = String(v ?? "missing"), said = r.said[f.key];
    return <span className="scell" title={said && s !== "missing" ? said.text : undefined}><Pill kind={s}>{STATUS_LABELS[s] ?? s}</Pill>{s === "verified" && said?.who && <span className="note">{said.who.replace(/\s*\([^)]*\)$/, "")}</span>}</span>;
  }
  if (v === null || v === "") return <span className="note">Not set</span>;
  const shown = f.type === "money" ? money(Number(v)) : f.type === "date" ? shortDate(String(v)) : f.type === "boolean" ? (v ? "Yes" : "No") : f.type === "choice" ? f.options?.find((o) => o.key === v)?.label ?? String(v) : String(v);
  if (f.key === "proof") return <span className="sproof"><Bar value={Number(v)} /><b>{v}%</b></span>;
  if (f.proof && f.type === "choice" && f.options?.some((o) => o.key === "at_risk")) return <Pill kind={String(v)}>{shown}</Pill>;
  if (f.proof) { const s = r.state[f.key] ?? "claimed"; return <span className="scell"><b>{shown}</b><Pill kind={s}>{STATUS_LABELS[s]}</Pill></span>; }
  return <>{shown}</>;
}

/** Opens on what the rep already heard about this question, or the question itself when nothing was. */
function AskBuyer({ dealId, question, close }: { dealId: string; question: QuestionKey; close: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["confirm", dealId], queryFn: () => api<ConfirmData>(`/deals/${dealId}/confirm`) });
  // Kept from the first load: sending clears the draft underneath the form.
  const [line, setLine] = useState<{ questionKey: string; askId: string | null; statement: string; kind: "claim" | "question" } | null>(null);
  if (q.data && !line) {
    const heard = q.data.draft.find((d) => d.questionKey === question);
    setLine(heard ? { ...heard, questionKey: question, kind: "claim" } : { questionKey: question, askId: null, statement: BUYER_QUESTIONS[question] ?? "", kind: "question" });
  }
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  return line && <BuyerConfirmCard dealId={dealId} only startWith={{ name: "", lines: [line], emailIt: true }} onAnswered={() => void qc.invalidateQueries({ queryKey: ["screen"] })} onCancel={close} />;
}

function AskCell({ r, open, toggle, preview }: { r: ShownRecord; open: boolean; toggle: () => void; preview?: boolean }) {
  if (r.askedAt) return <span className="note">Asked {shortDate(r.askedAt)}</span>;
  if (r.canAsk) return <button className="btn sask" aria-expanded={open} disabled={preview} onClick={toggle}>{open ? "Close" : "Ask the buyer"}</button>;
  return null;
}

const plural = (of: ScreenOf) => { const one = recordSource(of).one; return one === "person" ? "people" : `${one.replace(/y$/, "ie")}s`; };
const counted = (n: number, of: ScreenOf) => `${n} ${n === 1 ? recordSource(of).one : plural(of)}`;
/** Another button on a row: goes somewhere, or opens a form under it. */
export interface RowMore { key: string; label: string; go?: () => void; form?: (close: () => void) => ReactNode }
/** The money on a screen, always with how much of it the buyer has confirmed when it's about deals. */
function Totals({ s, of, big, money: hasMoney }: { s: ShownScreen; of: ScreenOf; big?: boolean; money: boolean }) {
  if (!isDealLike({ of })) return hasMoney
    ? <div className={`stotals${big ? " only" : ""}`}><div><span className="num">{moneyK(s.amount)}</span><span className="note">across {counted(s.count, of)}</span></div></div>
    : big ? <div className="stotals only"><div><span className="num">{s.count}</span><span className="note">{s.count === 1 ? recordSource(of).one : plural(of)}</span></div></div> : <div className="note">{counted(s.count, of)}</div>;
  const pct = s.amount ? Math.round((s.confirmed / s.amount) * 100) : 0;
  return (
    <div className={`stotals${big ? " only" : ""}`}>
      <div><span className="num">{moneyK(s.amount)}</span><span className="note">{of === "proposals" ? "a year, in" : "across"} {counted(s.count, of)}</span></div>
      <div className="smeter"><div className="bar" role="img" aria-label={`${pct}% confirmed by buyers`}><div style={{ width: `${pct}%`, background: "var(--teal)" }} /></div>
        <span className="note"><b>{moneyK(s.confirmed)}</b> {of === "proposals" ? "on deals where the buyer told" : "Confirmed Revenue: the buyer told"} you the problem, what it&rsquo;s worth and who signs.</span></div>
    </div>
  );
}

/** Draws a screen from its definition. The same parts for a preview and a live screen. */
export function ScreenView({ def, fields, s, preview, more: rowMore }: { def: ScreenDef; fields: ScreenField[]; s: ShownScreen; preview?: boolean; /** More buttons for a row. */ more?: (r: ShownRecord) => RowMore[] }) {
  const [asking, setAsking] = useState<string | null>(null), [form, setForm] = useState<{ id: string; key: string } | null>(null);
  // On a proposal screen, "Proposal status" is just "Status".
  const cols = def.columns.map((c) => fields.find((f) => f.key === c)).filter((f): f is ScreenField => !!f)
    .map((f) => (def.of === "proposals" && f.key.startsWith("p.") ? { ...f, label: f.label.replace(/^Proposal ([a-z%])/, (_m, c: string) => c.toUpperCase()) } : f));
  const of = def.of ?? "deals", deals = isDealLike(def), hasMoney = deals || fields.some((f) => f.key === "amount");
  const by = new Map(s.records.map((r) => [r.id, r]));
  const link = (r: ShownRecord) => (preview || !r.link ? <b>{r.values.name}</b> : <Link to={r.link} style={{ fontWeight: 600 }}>{r.values.name}</Link>);
  const toggle = (r: ShownRecord) => () => { setForm(null); setAsking(asking === r.id ? null : r.id); };
  const buttons = (r: ShownRecord) => rowMore?.(r).map((m) => { const on = form?.id === r.id && form.key === m.key; return <button key={m.key} className="btn sask" disabled={preview} aria-expanded={m.form ? on : undefined} onClick={() => { setAsking(null); if (m.go) m.go(); else setForm(on ? null : { id: r.id, key: m.key }); }}>{on ? "Close" : m.label}</button>; });
  const formOn = (r?: ShownRecord) => (r && form?.id === r.id ? rowMore?.(r).find((m) => m.key === form.key)?.form?.(() => setForm(null)) : undefined);
  const groupSum = (g: ScreenGroup) => (hasMoney ? `${g.count}, ${moneyK(g.amount)}` : String(g.count));
  const more = s.more > 0 && <div className="note">Showing the first {s.records.length}. {s.more} more match, and the totals count them all.</div>;
  if (s.count === 0) return <div className="empty">No {plural(of)} match right now.</div>;

  if (def.view === "number") {
    const size = (g: ScreenGroup) => (hasMoney ? g.amount : g.count), max = Math.max(...s.groups.map(size), 1);
    return (
      <div className="sview"><Totals s={s} of={of} money={hasMoney} big />
        {s.groups.length > 0 && <ul className="sbars" aria-label={`By ${fields.find((f) => f.key === def.groupBy)?.label.toLowerCase()}`}>{s.groups.filter((g) => g.count).map((g) => (
          <li key={g.key}><span>{g.label}</span><div className="strack"><div style={{ width: `${(size(g) / max) * 100}%` }}><i style={{ width: `${g.amount ? (g.confirmed / g.amount) * 100 : 0}%` }} /></div></div><b>{hasMoney ? moneyK(g.amount) : g.count}</b><span className="note">{hasMoney ? counted(g.count, of) : ""}</span></li>
        ))}</ul>}
        {s.groups.length > 0 && deals && <div className="note skey"><i className="on" />{of === "proposals" ? "Buyer confirmed problem, value and who signs" : "Confirmed Revenue"}<i />The rest</div>}
      </div>
    );
  }
  const ask = asking && def.ask ? by.get(asking) : undefined;
  if (def.view === "board") return (
    <div className="sview"><Totals s={s} of={of} money={hasMoney} />
      {ask && <div className="saskpanel"><div className="note">{ask.values.name}</div><AskBuyer key={ask.id} dealId={ask.id} question={def.ask!} close={() => setAsking(null)} /></div>}
      {form && formOn(by.get(form.id)) && <div className="saskpanel"><div className="note">{by.get(form.id)!.values.name}</div>{formOn(by.get(form.id))}</div>}
      <div className="sboard" style={{ gridTemplateColumns: `repeat(${s.groups.length}, minmax(210px, 1fr))` }}>
        {s.groups.map((g) => (
          <section key={g.key} aria-label={g.label}>
            <header><b>{g.label}</b><span className="note">{g.count ? groupSum(g) : "None"}</span></header>
            {g.ids.map((i) => by.get(i)!).map((r) => (
              <article key={r.id}>{link(r)}
                <dl>{cols.filter((f) => f.key !== def.groupBy).map((f) => <Fragment key={f.key}><dt className={f.key === "p.summary" ? "wide" : undefined}>{f.label}</dt><dd className={f.key === "p.summary" ? "wide" : undefined}><Cell f={f} r={r} /></dd></Fragment>)}</dl>
                {def.ask && <AskCell r={r} preview={preview} open={asking === r.id} toggle={toggle(r)} />}{!!buttons(r)?.length && <div className="sbtns">{buttons(r)}</div>}
              </article>
            ))}
          </section>
        ))}
      </div>{more}
    </div>
  );
  const rows = def.groupBy ? s.groups.filter((g) => g.ids.length).map((g) => ({ g, rs: g.ids.map((i) => by.get(i)!) })) : [{ g: null, rs: s.records }];
  const showAsk = (!!def.ask && s.records.some((r) => r.canAsk || r.askedAt)) || s.records.some((r) => buttons(r)?.length), many = s.records.some((r) => (buttons(r)?.length ?? 0) + (r.canAsk || r.askedAt ? 1 : 0) > 1), width = cols.length + 1 + (showAsk && !many ? 1 : 0);
  const acts = (r: ShownRecord) => <div className="sbtns">{buttons(r)}{def.ask && <AskCell r={r} preview={preview} open={asking === r.id} toggle={toggle(r)} />}</div>;
  return (
    <div className="sview"><Totals s={s} of={of} money={hasMoney} />
      <div className="stable"><table>
        <thead><tr><th>{deals ? (of === "proposals" ? "Proposal" : "Deal") : fields.find((f) => f.key === "name")?.label ?? recordSource(of).label}</th>{cols.map((f) => <th key={f.key}>{f.label}</th>)}{showAsk && !many && <th><span className="sr">Actions</span></th>}</tr></thead>
        <tbody>{rows.map(({ g, rs }) => (
          <Fragment key={g?.key ?? "all"}>
            {g && <tr className="sgroup"><th colSpan={width} scope="rowgroup">{g.label}<span className="note"> {groupSum(g)}</span></th></tr>}
            {rs.map((r) => (
              <Fragment key={r.id}>
                <tr className={many ? "over" : undefined}><td>{link(r)}</td>{cols.map((f) => <td key={f.key} data-label={f.label} className={f.key === "p.summary" ? "ssum" : undefined}><Cell f={f} r={r} /></td>)}{showAsk && !many && <td className="sact">{acts(r)}</td>}</tr>
                {many && <tr className="sacts"><td colSpan={width}>{acts(r)}</td></tr>}
                {ask?.id === r.id && <tr className="sasking"><td colSpan={width}><AskBuyer dealId={r.id} question={def.ask!} close={() => setAsking(null)} /></td></tr>}
                {formOn(r) && <tr className="sasking"><td colSpan={width}>{formOn(r)}</td></tr>}
              </Fragment>
            ))}
          </Fragment>
        ))}</tbody>
      </table></div>{more}
    </div>
  );
}

export const askLabel = (k: QuestionKey) => SCREEN_QUESTION_LABELS[k];
export const AskNote = ({ ask }: { ask: QuestionKey }) => <span className="note"><Icon name="send" size={13} /> Each deal&rsquo;s owner gets an &ldquo;Ask the buyer&rdquo; button until {askLabel(ask).toLowerCase()} is confirmed.</span>;
