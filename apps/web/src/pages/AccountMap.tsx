import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SpaceStatus } from "@verity/core";
import { api, moneyK, ROLE_LABELS, type AccountMap as MapData, type AccountMapCell as Cell, type CompanyHome, type Guide, type PlanRole } from "../api";
import { Avatar, shortDate, Skeleton } from "../components/ui";

const SAYS: Record<SpaceStatus, string> = { owned: "They own it", in_pipeline: "In a deal", open: "Open", not_fit: "Not a fit", unknown: "Don\u2019t know yet" };
const SOURCE: Record<string, string> = { filing: "Filing", linkedin: "LinkedIn", jobs: "Job posts", news: "News", web: "Website", call: "On a call" };
interface Pick { unit: string; product: string }

/** One account: their teams down, what we sell across, and the money in every square. */
export function AccountMap({ h }: { h: CompanyHome }) {
  const id = h.account!.id, qc = useQueryClient();
  const q = useQuery({ queryKey: ["map", id], queryFn: () => api<MapData>(`/accounts/${id}/map`) });
  const [pick, setPick] = useState<Pick | null>(null), [all, setAll] = useState(false), [extra, setExtra] = useState<string[]>([]), [team, setTeam] = useState("");
  const side = useRef<HTMLElement>(null), chose = useRef(false);
  useEffect(() => { if (chose.current && window.innerWidth < 1000) side.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [pick]);
  if (q.isLoading) return <><Skeleton height={90} /><Skeleton height={420} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Account not found"}</div>;
  const m = q.data, t = m.totals;
  const teams = [...m.teams, ...extra.filter((e) => !m.teams.some((x) => x.name === e)).map((name) => ({ name, note: null, people: [] }))];
  const products: { id: string | null; name: string }[] = [...m.products, ...(all || !m.products.length ? m.others : [])];
  const find = (unit: string, product: string) => m.cells.find((c) => c.unit === unit && c.product === product);
  const best = [...m.cells].filter((c) => c.status === "open").sort((a, b) => b.amount - a.amount)[0] ?? m.cells.find((c) => c.status === "in_pipeline") ?? m.cells[0];
  const at = pick ?? (best ? { unit: best.unit, product: best.product } : null);
  const refresh = (d?: MapData) => { if (d) qc.setQueryData(["map", id], d); for (const k of ["map", "guide", "company", "accounts-home", "cockpit", "build"]) void qc.invalidateQueries({ queryKey: [k] }); };
  return (
    <>
      <div className="amap-head">
        <h1>{m.headline}</h1>
        <ul className="amap-key" aria-label="The money here">
          <li className="owned"><b>{moneyK(t.owned)}</b> they own</li><li className="in_pipeline"><b>{moneyK(t.deals)}</b> {t.dealCount === 0 ? "in deals" : `in ${t.dealCount} deal${t.dealCount === 1 ? "" : "s"}`}</li><li className="open"><b>{moneyK(t.open)}</b> still open</li>
        </ul>
      </div>
      {teams.length > 0 && products.length > 0 ? (
        <div className="amap">
          <section className="card amap-grid" aria-label="What they could buy, by team">
            <div className="scroll"><table style={{ ["--n" as string]: products.length }}>
              <thead><tr><th scope="col">Their teams</th>{products.map((p) => <th key={p.name} scope="col">{p.name}</th>)}</tr></thead>
              <tbody>{teams.map((u) => (
                <tr key={u.name}><th scope="row">{u.name}{(u.note || u.people.length > 0) && <span>{u.people.length ? u.people.join(", ") : u.note}</span>}</th>
                  {products.map((p) => { const c = find(u.name, p.name), s = c?.status ?? "unknown", on = at?.unit === u.name && at.product === p.name; return (
                    <td key={p.name} data-product={p.name}><button className={`sq ${s}`} aria-pressed={on} aria-label={`${u.name}, ${p.name}: ${SAYS[s]}${c?.amount ? `, ${moneyK(c.amount)}` : ""}`} onClick={() => { chose.current = true; setPick({ unit: u.name, product: p.name }); }}>
                      {!!c?.amount && <b>{moneyK(c.amount)}</b>}<span>{s === "open" && c && !c.amount ? "Open, no size yet" : SAYS[s]}</span></button></td>); })}
                </tr>))}</tbody>
            </table></div>
            <div className="amap-foot">
              {m.canEdit && <form onSubmit={(e: FormEvent) => { e.preventDefault(); const n = team.trim(); if (!n) return; setExtra([...extra, n]); chose.current = true; setPick({ unit: n, product: products[0]!.name }); setTeam(""); }}>
                <input aria-label="A team to add" placeholder="Add a team" maxLength={80} value={team} onChange={(e) => setTeam(e.target.value)} /><button className="btn" disabled={!team.trim()}>Add</button></form>}
              {m.products.length > 0 && m.others.length > 0 && <button className="btn link" onClick={() => setAll(!all)}>{all ? "Hide what isn\u2019t mapped" : `Show ${m.others.length} more of what you sell`}</button>}
              {(m.unplaced.length > 0 || t.notPlaced > 0) && <p className="note">{m.unplaced.length > 0 && <>Not on a square yet: {m.unplaced.map((d, i) => <span key={d.id}>{i > 0 && ", "}<Link to={`/deals/${d.id}`}>{d.name}</Link>, {moneyK(d.amount)}</span>)}. Pick a square to place {m.unplaced.length === 1 ? "it" : "them"}. </>}{t.notPlaced > 0 && <>{moneyK(t.notPlaced)} of what they pay for isn&rsquo;t on a square yet.</>}</p>}
            </div>
          </section>
          {at && <Square key={`${at.unit}|${at.product}`} innerRef={side} h={h} m={m} unit={at.unit} product={products.find((p) => p.name === at.product) ?? { id: null, name: at.product }} c={find(at.unit, at.product)} refresh={refresh} />}
        </div>
      ) : (
        <section className="card amap-none">
          <h2>{products.length ? "Let Selverity fill this in" : "Say what you sell first"}</h2>
          <p>{products.length ? `It reads up on ${m.account.name}, finds the teams there and works out what each could use. Or add the first team yourself.` : "The grid sets their teams against what you sell."}</p>
          <div className="g-btns">{products.length ? <Link className="btn light" to={`/accounts/${id}/plan?start=1`}>Research them</Link> : <Link className="btn light" to="/what-we-sell">Set up what you sell</Link>}
            {m.canEdit && products.length > 0 && <form className="g-btns" onSubmit={(e) => { e.preventDefault(); if (team.trim()) { setExtra([team.trim()]); setPick({ unit: team.trim(), product: products[0]!.name }); setTeam(""); } }}><input aria-label="A team to add" placeholder="Add a team" maxLength={80} value={team} onChange={(e) => setTeam(e.target.value)} /><button className="btn" disabled={!team.trim()}>Add</button></form>}</div>
        </section>
      )}
      <div className="cotwo">
        <section className="card apeople">
          <h2>Who we know</h2>
          {m.people.length ? <ul>{m.people.slice(0, 8).map((p) => <li key={p.name}><Avatar name={p.name} size={40} /><div><b>{p.name}</b><span>{[p.title, p.role && p.role !== "unknown" ? ROLE_LABELS[p.role as PlanRole] : null].filter(Boolean).join(". ")}</span><span className={p.contacted ? "yes" : "no"}>{p.contacted ? "You\u2019ve talked" : "Not spoken to yet"}</span></div></li>)}</ul> : <p className="note">Nobody has a name here yet.</p>}
          <Link className="btn link" to={`/accounts/${id}/details?section=people`}>Open the buying group</Link>
        </section>
        <section className="card achange">
          <h2>What&rsquo;s changing there</h2>
          {m.signals.length ? <ul>{m.signals.map((s) => <li key={s.headline}><b>{s.headline}</b><span className="note">{SOURCE[s.source] ?? s.source}, {shortDate(s.occurred_at)}</span></li>)}</ul> : <p className="note">Nothing new found lately.</p>}
        </section>
      </div>
      <section className="codocs" aria-label="More about this account"><span>More</span><Link to={`/accounts/${id}/details`}>Everything behind this</Link><Link to={`/accounts/${id}/mutual-plan`}>Shared dates</Link>{h.account!.website && <a href={`https://${h.account!.website.replace(/^https?:\/\//, "")}`} target="_blank" rel="noreferrer">{h.account!.website}</a>}</section>
    </>
  );
}

/** One square: what it's worth, why we think so, and the way on to the plan or the deal. */
function Square({ h, m, unit, product, c, refresh, innerRef }: { h: CompanyHome; m: MapData; unit: string; product: { id: string | null; name: string }; c: Cell | undefined; refresh: (d?: MapData) => void; innerRef: React.RefObject<HTMLElement | null> }) {
  const nav = useNavigate(), id = m.account.id, [editing, setEditing] = useState(false), s = c?.status ?? "unknown";
  const play = useMutation({
    mutationFn: () => api<Guide>(`/accounts/${id}/guide/bets`, { method: "POST", body: JSON.stringify({ unit, productId: product.id, product: product.name, statement: (c?.why ?? `${product.name} could help ${unit}.`).slice(0, 600) }) }),
    onSuccess: (g) => { refresh(); const b = g.bets.find((x) => x.unit === unit && (product.id ? x.product?.id === product.id : x.place?.product === product.name)); nav(`/accounts/${id}/plan${b ? `?play=${b.id}` : ""}`); },
  });
  return (
    <section className="card amap-side" ref={innerRef} aria-label={`${product.name}, ${unit}`} aria-live="polite">
      <div><div className="note">{unit}</div><h2>{product.name}</h2></div>
      <div className={`amt ${s}`}>{!!c?.amount && <b>{moneyK(c.amount)}</b>}<span>{SAYS[s]}{c?.deal ? `: ${c.deal.name}` : ""}</span></div>
      {c?.why && <p>{c.why}{c.source?.title && <span className="note">{c.source.url ? <a href={c.source.url} target="_blank" rel="noreferrer">{c.source.title}</a> : c.source.title}</span>}</p>}
      {c?.against && <p className="no">What points against it: {c.against}</p>}
      {(s === "open" || s === "unknown") && (c?.question ? <p><span className="note">Ask them</span>&ldquo;{c.question}&rdquo;</p> : s === "unknown" && <p className="note">Nobody has found out if {unit} needs this.</p>)}
      <div className="g-btns">
        {c?.deal && <Link className="btn light" to={`/deals/${c.deal.id}`}>Open the deal</Link>}
        {c?.playId ? s !== "owned" && <Link className={`btn${c.deal ? "" : " light"}`} to={`/accounts/${id}/plan?play=${c.playId}`}>Open it in the plan</Link> : s === "open" && m.canEdit && <button className="btn light" disabled={play.isPending} onClick={() => play.mutate()}>{play.isPending ? "Adding it\u2026" : "Make it a play"}</button>}
        {m.canEdit && !editing && <button className="btn" onClick={() => setEditing(true)}>{c ? "Change this" : "Fill this in"}</button>}
      </div>
      {play.error && <div className="error" role="alert">{(play.error as Error).message}</div>}
      {editing && <EditSquare h={h} m={m} unit={unit} product={product} c={c} done={(d) => { if (d) refresh(d); setEditing(false); }} />}
    </section>
  );
}

function EditSquare({ h, m, unit, product, c, done }: { h: CompanyHome; m: MapData; unit: string; product: { id: string | null; name: string }; c: Cell | undefined; done: (d?: MapData) => void }) {
  const [status, setStatus] = useState<SpaceStatus>(c?.status ?? "open"), [amount, setAmount] = useState(c?.amount ? String(c.amount) : c?.typical ? String(c.typical) : ""), [dealId, setDeal] = useState(c?.deal?.id ?? h.deals.find((d) => !d.isClosed && m.unplaced.some((u) => u.id === d.id))?.id ?? "");
  const sized = status === "owned" || status === "open" || (status === "in_pipeline" && !dealId);
  const save = useMutation({ mutationFn: () => api<MapData>(`/accounts/${m.account.id}/map/square`, { method: "PUT", body: JSON.stringify({ unit, productId: product.id, product: product.name, status, amount: sized && amount ? Number(amount.replace(/[^0-9.]/g, "")) : null, dealId: status === "in_pipeline" ? dealId || null : null }) }), onSuccess: (d) => done(d) });
  return (
    <form className="amap-edit" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className="field">Where it stands<select value={status} onChange={(e) => setStatus(e.target.value as SpaceStatus)}>{(Object.keys(SAYS) as SpaceStatus[]).map((k) => <option key={k} value={k}>{SAYS[k]}</option>)}</select></label>
      {status === "in_pipeline" && m.deals.length > 0 && <label className="field">Which deal<select value={dealId} onChange={(e) => setDeal(e.target.value)}><option value="">Not one of these</option>{m.deals.map((d) => <option key={d.id} value={d.id}>{d.name}, {moneyK(d.amount)}</option>)}</select></label>}
      {sized && <label className="field">Size, $ a year<input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="80000" /></label>}
      {save.error && <div className="error" role="alert">{(save.error as Error).message}</div>}
      <div className="g-btns"><button className="btn primary" disabled={save.isPending}>{save.isPending ? "Saving\u2026" : "Save"}</button><button type="button" className="btn" onClick={() => done()}>Cancel</button></div>
    </form>
  );
}
