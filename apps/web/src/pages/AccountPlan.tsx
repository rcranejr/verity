import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { quarterFor, type Backed, type BetStage } from "@verity/core";
import { api, moneyK, type CompanyHome, type Guide, type GuideBet } from "../api";
import { BuyerConfirmCard } from "../components/BuyerConfirm";
import { CompanyBar } from "../components/CompanyBar";
import { StartDeal } from "../components/DealStart";
import { busy, RunList, runBuild, useRun, type Phase } from "../components/PlanBuilder";
import { EmailDraft, KnowSomeone, SomeoneReplied, type Act } from "../components/GuideForms";
import { PromiseForm, usePromiseChange } from "../components/Promises";
import { Icon, shortDate, Skeleton } from "../components/ui";

const RESEARCH: Phase[] = ["company", "people", "signals"];
const EVERYTHING: Phase[] = [...RESEARCH, "draft", "learn", "fit", "bets", "approach"];
const STAGE: Record<BetStage, string> = { hunch: "Our hunch", heard: "They\u2019ve talked", confirmed: "They\u2019ve confirmed the problem" };
const linkedIn = (words: string) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(words)}`;
const first = (s: string) => s.split(" ")[0]!;
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const typed = (s: string) => { const m = /^\$?\s*([\d,]*\.?\d+)\s*([km])?$/i.exec(s.trim()); return m ? Math.round(Number(m[1]!.replace(/,/g, "")) * ({ k: 1e3, m: 1e6 }[m[2]?.toLowerCase() ?? ""] ?? 1)) : null; };

function Source({ b }: { b: Backed }) {
  const words = b.quote ? `"${b.quote}"` : undefined;
  return b.url ? <a className="src" href={b.url} target="_blank" rel="noreferrer" title={words}>{b.title ?? new URL(b.url).hostname}</a> : b.title ? <span className="src" title={words}>{b.title}</span> : null;
}

/**
 * The plan on one page: the goal, the plays laid over the year, and on each play why we think so, who to win, what we do
 * and when, and what could stop it. Claude fills it in. A company nobody has spoken to gets the same page from research alone.
 */
export function AccountPlan() {
  const { id = "" } = useParams(), qc = useQueryClient(), [params, setParams] = useSearchParams(), run = useRun(id);
  const q = useQuery({ queryKey: ["guide", id], queryFn: () => api<Guide>(`/accounts/${id}/guide`) });
  const home = useQuery({ queryKey: ["company", "account", id], queryFn: () => api<CompanyHome>(`/accounts/${id}/company`) });
  const refresh = () => Promise.all(["guide", "map", "company", "build", "plan", "cockpit", "moves", "proposal-content", "confirm", "deal", "promises", "accounts-home"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const act = useMutation({
    mutationFn: ({ path, method, body }: Parameters<Act>[0]) => api<Guide>(`/accounts/${id}/guide${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
    onSuccess: (g) => { qc.setQueryData(["guide", id], g); void refresh(); },
  });
  const settings = useMutation({ mutationFn: (body: unknown) => api(`/accounts/${id}/build`, { method: "PATCH", body: JSON.stringify(body) }), onSuccess: refresh });
  /** Reads up on them, works out the plays, then plans the way in on the first three. */
  const fill = async (phases: Phase[]) => {
    await runBuild(id, phases, refresh);
    const g = await api<Guide>(`/accounts/${id}/guide`);
    if (g.claude) for (const b of g.bets.filter((x) => x.stage === "hunch" && !x.deal && !x.approach.tailored).slice(0, 3)) void runBuild(id, ["approach"], refresh, b.id);
  };
  // A new account starts its research by itself, once.
  const start = !!params.get("start") && !!q.data;
  useEffect(() => {
    if (!start) return;
    setParams({}, { replace: true });
    if (q.data!.claude && q.data!.canEdit) void fill([...RESEARCH, "draft", "learn", "fit", "bets"]);
  }, [start]); // eslint-disable-line react-hooks/exhaustive-deps
  if (params.get("move")) return <Navigate to={`/accounts/${id}/details?section=answers&move=${encodeURIComponent(params.get("move")!)}`} replace />;
  if (q.isLoading) return <><Skeleton height={60} /><Skeleton height={300} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Account not found"}</div>;
  const g = q.data, plays = g.plays.map((p) => g.bets.find((b) => b.id === p)!).filter(Boolean);
  const bet = plays.find((b) => b.id === params.get("play")) ?? plays.find((b) => b.id === g.currentId) ?? plays[0] ?? null;
  const doAct: Act = (a) => act.mutateAsync(a);
  const read = g.research.company ?? g.research.signals ?? g.research.people, reading = busy(run, ...EVERYTHING), failed = EVERYTHING.filter((p) => run.phases[p]?.state === "failed");
  const select = (p: string) => setParams({ play: p }, { replace: true });
  return (
    <div className="aplan">
      {home.data ? <CompanyBar h={home.data} on="plan" /> : <Skeleton height={48} />}
      <div className="aplan-top no-print">
        <label>They are <select value={g.motion} disabled={!g.canEdit || settings.isPending} onChange={(e) => settings.mutate({ motion: e.target.value })}><option value="win">not a client yet</option><option value="expand">already a client</option></select></label>
        {g.profile ? <label>I&rsquo;m selling {g.profiles.length > 1 ? <select value={g.profile.id} disabled={!g.canEdit || settings.isPending || run.active} onChange={(e) => settings.mutate({ profileId: e.target.value })}>{g.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select> : <Link to="/what-we-sell">{g.profile.name}</Link>}</label> : <Link to="/what-we-sell">Say what you sell first</Link>}
        <div className="g-btns">
          {g.claude && g.canEdit && <button className={`btn${read || g.bets.length ? "" : " light"}`} disabled={reading} onClick={() => void fill([...RESEARCH, "draft", "learn", "fit", "bets"])}>{reading ? "Reading up on them\u2026" : read ? "Refresh the research" : "Research them"}</button>}
          {plays.length > 0 && <button className="btn" onClick={() => window.print()}>Print or save as PDF</button>}
        </div>
      </div>
      {settings.error && <div className="error" role="alert">{(settings.error as Error).message}</div>}
      {act.error && <div className="error" role="alert">{(act.error as Error).message}</div>}
      {(reading || failed.length > 0) && <section className="card no-print"><RunList run={run} only={EVERYTHING} />
        {reading ? <p className="note">This takes a few minutes. The page fills in as it goes. You can use other screens, but keep this tab open.</p>
          : g.canEdit && <button className="btn" onClick={() => void fill(failed.some((p) => RESEARCH.includes(p)) ? [...failed.filter((p) => RESEARCH.includes(p)), "draft", "learn", "fit", "bets"] : failed.filter((p) => p !== "approach").length ? failed.filter((p) => p !== "approach") : ["bets"])}>Try again</button>}</section>}
      {g.parkedAt && <section className="card aplan-parked no-print"><span>You parked this one on {shortDate(g.parkedAt)}. It comes back if something changes there.</span>{g.canEdit && <button className="btn" onClick={() => void doAct({ path: "", method: "PATCH", body: { parked: false } })}>Bring it back now</button>}</section>}
      <GoalCard g={g} plays={plays} act={doAct} onPick={select} />
      <Plays g={g} plays={plays} on={bet?.id ?? null} pick={select} act={doAct} reading={reading} />
      {bet && <Play key={bet.id} g={g} h={home.data ?? null} bet={bet} act={doAct} refresh={refresh} planning={busy(run, "approach")} />}
      <BuiltOn g={g} plays={plays} refresh={refresh} fill={fill} reading={reading} />
      <section className="codocs no-print" aria-label="More about this plan"><span>More</span><Link to={`/accounts/${id}/details`}>Everything behind this plan</Link><Link to={`/accounts/${id}/mutual-plan`}>Shared dates</Link>
        {g.canEdit && !g.parkedAt && <button onClick={() => void doAct({ path: "", method: "PATCH", body: { parked: true } })}>Park this account</button>}</section>
    </div>
  );
}

/** From what they pay today to the goal, one play at a time. */
function GoalCard({ g, plays, act, onPick }: { g: Guide; plays: GuideBet[]; act: Act; onPick: (id: string) => void }) {
  const { goal } = g, [editing, setEditing] = useState(false), [text, setText] = useState(""), value = typed(text);
  const top = Math.max(goal.total, goal.target, 1), deals = plays.filter((p) => p.deal).length, h = (n: number) => `${Math.max(n > 0 ? 3 : 0, (n / top) * 150)}px`;
  const title = goal.target > 0 ? (goal.now > 0 ? (goal.target > goal.now ? `Grow from ${moneyK(goal.now)} to ${moneyK(goal.target)}` : `They pay ${moneyK(goal.now)} a year today`) : `Win ${moneyK(goal.target)} here`) : g.motion === "expand" ? `Grow ${g.account.name}` : `Win ${g.account.name}`;
  const sub = [plays.length ? `${plays.length} play${plays.length === 1 ? "" : "s"}${deals ? `, ${deals === plays.length ? (deals === 1 ? "already a deal" : "all already deals") : `${deals} already ${deals === 1 ? "a deal" : "deals"}`}` : ", none is a deal yet"}.` : g.ideas[0]?.amount ? `No plays yet. The biggest open spot is ${g.ideas[0].product}, ${g.ideas[0].unit}, worth about ${moneyK(g.ideas[0].amount)}.` : "No plays yet.",
    goal.short > 0 ? `They add up to ${moneyK(goal.total)}, so you\u2019re ${moneyK(goal.short)} short.` : "", goal.unsized ? `${goal.unsized} ${goal.unsized === 1 ? "has" : "have"} no size yet.` : ""].filter(Boolean).join(" ");
  return (
    <section className="agoal" aria-label="The goal">
      <div className="say">
        <div className="sub">The goal for the next 12 months</div>
        <h1>{title}</h1><p>{sub}</p>
        {g.canEdit && (editing ? <form className="no-print" onSubmit={(e: FormEvent) => { e.preventDefault(); void act({ path: "", method: "PATCH", body: { goal: text.trim() ? value : null } }).then(() => setEditing(false)); }}>
          <input autoFocus aria-label="The goal, a year" value={text} onChange={(e) => setText(e.target.value)} placeholder="$500K a year" /><button className="btn light" disabled={!!text.trim() && value === null}>Save</button>{goal.set && <button type="button" className="btn dark" onClick={() => void act({ path: "", method: "PATCH", body: { goal: null } }).then(() => setEditing(false))}>Use what the plays add up to</button>}<button type="button" className="btn dark" onClick={() => setEditing(false)}>Cancel</button></form>
          : <button className="btn dark no-print" onClick={() => { setText(goal.set ? `$${goal.target.toLocaleString("en-US")}` : ""); setEditing(true); }}>{goal.set ? "Change the goal" : "Set a goal"}</button>)}
      </div>
      {goal.steps.length > 0 && <ol className="stairs" style={{ ["--n" as string]: goal.steps.length + (goal.now > 0 ? 1 : 0) + (goal.short > 0 ? 1 : 0) }}>
        {goal.now > 0 && <li><b>{moneyK(goal.now)}</b><i className="was" style={{ height: h(goal.now) }} /><span>Today</span></li>}
        {goal.steps.map((s) => <li key={s.id ?? "rest"}><b>{moneyK(s.total)}</b><i className="add" style={{ height: h(s.add) }} />{s.total - s.add > 0 && <i className="was" style={{ height: h(s.total - s.add) }} />}{s.id ? <button onClick={() => onPick(s.id!)}>+{moneyK(s.add)} {s.title}</button> : <span>+{moneyK(s.add)} {s.title}</span>}</li>)}
        {goal.short > 0 && <li><b>{moneyK(goal.target)}</b><i className="gap" style={{ height: h(goal.short) }} /><i className="was" style={{ height: h(goal.total) }} /><span>{moneyK(goal.short)} still to find</span></li>}
      </ol>}
    </section>
  );
}

const standing = (b: GuideBet) => b.deal ? `In a deal, ${b.pencilled ? "no close date" : new Date(`${b.date}T23:59:59`) < new Date() ? `but the ${day(b.date)} date has passed` : `closes ${day(b.date)}`}` : `${b.stage === "hunch" && b.byHand ? "Your hunch" : STAGE[b.stage]}. ${b.touches.length ? "Started" : "Not started"}`;
/** The plays in order, over the next four quarters. */
function Plays({ g, plays, on, pick, act, reading }: { g: Guide; plays: GuideBet[]; on: string | null; pick: (id: string) => void; act: Act; reading: boolean }) {
  const [adding, setAdding] = useState(false);
  const add = async (i: Guide["ideas"][number]) => { const n = await act({ path: "/bets", method: "POST", body: { unit: i.unit, productId: i.productId, product: i.product, statement: (i.why ?? `${i.product} could help ${i.unit}.`).slice(0, 600) } }); const b = n.bets.find((x) => x.unit === i.unit && x.place?.product === i.product); if (b) pick(b.id); };
  return (
    <section className="card aplays" aria-label="The plays, in order">
      <div className="hd"><h2>The plays, in order</h2>{g.quarters.map((x) => <span key={x.start}>{x.label}</span>)}</div>
      {plays.length === 0 && <p className="note">{reading ? "Plays show up here as soon as the research points to one." : g.claude ? "Nothing yet. Research them and Selverity suggests where to start, or write your own." : "Claude is turned off on this server. Write your own play to get going."}</p>}
      {plays.map((b) => { const at = quarterFor(b.date, g.quarters); return (
        <button key={b.id} className={`play${b.id === on ? " on" : ""}`} aria-pressed={b.id === on} onClick={() => pick(b.id)}>
          <span className="nm"><b>{b.title}</b><span>{standing(b)}</span></span>
          <span className={`lay ${b.deal ? "deal" : "hunch"}${b.pencilled ? " pencil" : ""}`} style={{ gridColumn: (at ?? 3) + 2 }}>{b.amount ? moneyK(b.amount) : "No size"}{at === null && ", later"}<em>{day(b.date)}</em></span>
        </button>); })}
      {g.ideas.map((i) => <div key={`${i.unit}|${i.product}`} className="play idea no-print"><span className="nm"><b>{i.product}, {i.unit}</b><span>Open on the account. Not in the goal yet</span></span><span className="lay later" style={{ gridColumn: 5 }}>{i.amount ? moneyK(i.amount) : "No size"}</span>{g.canEdit && <button className="btn" onClick={() => void add(i)} aria-label={`Make ${i.product}, ${i.unit} a play`}>Make it a play</button>}</div>)}
      {g.canEdit && (adding ? <NewPlay g={g} act={act} close={(id) => { setAdding(false); if (id) pick(id); }} /> : <button className="btn link no-print" onClick={() => setAdding(true)}>Write my own play</button>)}
    </section>
  );
}

function NewPlay({ g, act, close }: { g: Guide; act: Act; close: (id?: string) => void }) {
  const [unit, setUnit] = useState(""), [statement, setStatement] = useState(""), [productId, setProduct] = useState("");
  const m = useMutation({ mutationFn: () => act({ path: "/bets", method: "POST", body: { unit, statement, productId: productId || null } }), onSuccess: (n) => close(n.bets.find((b) => !g.bets.some((o) => o.id === b.id))?.id) });
  return (
    <form className="amap-edit" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <label className="field">Which team<input autoFocus value={unit} maxLength={80} onChange={(e) => setUnit(e.target.value)} placeholder="Data governance" /></label>
      {g.profile && <label className="field">What you&rsquo;d sell them<select value={productId} onChange={(e) => setProduct(e.target.value)}><option value="">Not sure yet</option>{g.profile.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
      <label className="field wide">What do you think is going on there?<textarea rows={2} value={statement} maxLength={600} onChange={(e) => setStatement(e.target.value)} /></label>
      {m.error && <div className="error" role="alert">{(m.error as Error).message}</div>}
      <div className="g-btns"><button className="btn primary" disabled={!unit.trim() || !statement.trim() || m.isPending}>Add this play</button><button type="button" className="btn" onClick={() => close()}>Cancel</button></div>
    </form>
  );
}

type Panel = { email: "first" | "share" | "second" | "intro" | "after_reply"; to: string | null } | "know" | "replied" | "confirm" | "deal" | "link" | "edit" | null;
/** One play, with everything on it in view: the evidence, the people, the dates and the risks. */
function Play({ g, h, bet, act, refresh, planning }: { g: Guide; h: CompanyHome | null; bet: GuideBet; act: Act; refresh: () => Promise<unknown>; planning: boolean }) {
  const [panel, setPanel] = useState<Panel>(null), [adding, setAdding] = useState(false), box = useRef<HTMLDivElement>(null), change = usePromiseChange(), id = g.account.id;
  const open = (p: Panel) => { setPanel(p); setTimeout(() => box.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 60); };
  // What's left to do leads: the last thing done, then the next four.
  const [all, setAll] = useState(false), done = bet.moves.filter((m) => m.done), shown = all ? bet.moves : [...done.slice(-1), ...bet.moves.filter((m) => !m.done).slice(0, 4)];
  const hunch = bet.stage === "hunch", o = bet.outreach, warm = bet.touches.filter((t) => t.kind === "warm"), last = bet.touches[bet.touches.length - 1];
  const kind = !hunch ? "after_reply" as const : o.step === "share" ? "share" as const : o.step === "second" ? "second" as const : "first" as const;
  const stuck = hunch && (o.step === "change" || o.step === "stop"), waiting = hunch && o.step !== "first" && !o.due;
  const people = [...bet.approach.people, ...(bet.person && !bet.approach.people.some((p) => p.name === bet.person) ? [{ name: bet.person, title: g.people.find((p) => p.name === bet.person)?.title ?? null, why: "", contacted: true, email: null, url: null }] : [])].slice(0, 4);
  const write = <button className={`btn${bet.deal || waiting || stuck ? "" : " light"}`} onClick={() => open({ email: kind, to: bet.person ?? people[0]?.name ?? null })}>{!hunch ? "Write the follow-up" : waiting ? "Write the next one early" : kind === "share" ? "Send something useful" : kind === "second" ? "Write to a second person" : "Write the first email"}</button>;
  const risks: ReactNode[] = [
    ...(bet.contradicted ? [<li key="c">They took back something they&rsquo;d confirmed. Ask what changed.</li>] : []),
    ...(last?.outcome === "no" ? [<li key="n">{last.person} said no. Try someone else there.</li>] : []),
    ...(stuck ? [<li key="s">{o.sent} emails and no reply. {bet.approach.followUps.change ?? "Try another team, or let this one rest."}</li>] : []),
    ...bet.against.map((r) => <li key={r.text}>{r.text} <Source b={r} /></li>),
  ];
  return (
    <section className="card aplay" aria-label={bet.title}>
      <div className="hd">
        <div><div className="note">{standing(bet)}</div><h2>{bet.title}{bet.amount ? `, ${moneyK(bet.amount)}` : ""}</h2>{bet.saved && <p>{bet.statement}</p>}</div>
        <div className="g-btns no-print">
          {bet.deal && <Link className="btn light" to={`/deals/${bet.deal.id}`}>Open the deal</Link>}
          {g.canEdit && <>{write}
            {!bet.deal && (h?.canStart ? <button className="btn" onClick={() => open("deal")}>Start a deal from this</button> : <button className="btn" onClick={() => open("link")}>Tie it to a deal</button>)}</>}
        </div>
      </div>
      <div className="four">
        <div><h3>Why we think so</h3>
          <ul>{bet.said.map((s, i) => <li key={`s${i}`}>{s.confirmed ? <>&ldquo;{s.text}&rdquo;</> : s.text}<span className="src">{s.who ?? "The buyer"}, {shortDate(s.at)}. {s.confirmed ? <b className="yes">Confirmed</b> : <b className="no">Your note, to confirm</b>}</span></li>)}
            {bet.whyNow && <li><b>Why now:</b> {bet.whyNow.text} <Source b={bet.whyNow} /></li>}{bet.reasons.map((r) => <li key={r.text}>{r.text} <Source b={r} /></li>)}
            {!bet.said.length && !bet.whyNow && !bet.reasons.length && <li className="note">{bet.deal ? "Nothing a buyer said is on record yet." : "Only a hunch so far. Nothing public backs it."}</li>}</ul></div>
        <div><h3>Who to win</h3>
          <ul>{people.map((p) => <li key={p.name}><b>{p.name}</b>{p.title ? `, ${p.title}` : ""}<span className="src">{p.why || (p.contacted ? "You\u2019ve talked" : "Not spoken to yet")}{!p.contacted && <> <a className="no-print" href={p.url ?? linkedIn(`${p.name} ${g.account.name}`)} target="_blank" rel="noreferrer">{p.url ? "Where we found them" : "Check LinkedIn"}</a></>}</span></li>)}
            {warm.map((t) => <li key={t.id}><b>{t.person}</b> can introduce you<span className="src">{t.note} {g.canEdit && <button className="linkbtn no-print" onClick={() => open({ email: "intro", to: t.person })}>Ask for the introduction</button>}</span></li>)}
            {!people.length && <li>No name yet.<span className="src">{bet.titles.length ? <>Look for {bet.titles.slice(0, 2).map((t, i) => <span key={t}>{i > 0 && " or "}<a href={linkedIn(`${t} ${g.account.name}`)} target="_blank" rel="noreferrer">{t}</a></span>)}</> : <a href={linkedIn(`${bet.unit} ${g.account.name}`)} target="_blank" rel="noreferrer">Look for who runs {bet.unit}</a>}</span></li>}</ul></div>
        <div><h3>What we do, and when</h3>
          <ol className="moves">{shown.map((m, i) => <li key={m.id ?? i} className={m.done ? "done" : undefined}><time dateTime={m.due ?? undefined}>{m.due ? day(m.due) : "No date"}</time><div>{m.text}{m.who && <span className="src">{m.who}{m.from === "shared" ? (m.agreed ? ". They agreed the date" : ". Date not agreed yet") : ""}</span>}
            {m.done ? <span className="src yes">Done</span> : m.id && m.canChange && <button className="linkbtn no-print" disabled={change.isPending} onClick={() => change.mutate({ id: m.id!, kept: true }, { onSuccess: () => void refresh() })}>Mark it done</button>}</div></li>)}</ol>
          {(g.canEdit && !adding || bet.moves.length > shown.length || all) && <div className="more no-print">{g.canEdit && !adding && <button className="linkbtn" onClick={() => setAdding(true)}>Add a dated move</button>}{(all || bet.moves.length > shown.length) && <button className="linkbtn" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${bet.moves.length}`}</button>}</div>}</div>
        <div><h3 className="warn">What could stop it</h3>
          <ul>{risks}{!risks.length && <li className="note">Nothing found yet. That may only mean it isn&rsquo;t public.</li>}</ul></div>
      </div>
      {adding && <div className="no-print"><PromiseForm fixed={bet.saved ? { betId: bet.id, dealId: bet.deal?.id ?? null } : { dealId: bet.deal?.id ?? null }} label={"What you\u2019ll do"} placeholder="Ask Marcus who runs their routes" button="Add it" onAdded={() => { setAdding(false); void refresh(); }} /></div>}
      {(hunch ? !bet.deal && !stuck : !!bet.next) && <div className="ask">
        <span className="note">{hunch ? "Open with" : `Ask next${bet.person ? `, ${first(bet.person)} first` : ""}`}</span><p>&ldquo;{hunch ? bet.approach.opener : bet.next!.ask}&rdquo;</p>
        <span className="note">{hunch ? bet.approach.whyOpener : bet.next!.why}{hunch && bet.approach.avoid[0] ? ` ${bet.approach.avoid[0]}` : ""}</span>
      </div>}
      {bet.changed && <div className="ask"><span className="note">What their reply changes</span><p>{bet.changed.headline}</p>{bet.changed.changes.map((c) => <span key={c} className="note">{c}</span>)}</div>}
      {g.canEdit && <div className="acts no-print">
        <button className="btn" onClick={() => open("replied")}>{hunch ? "Someone replied" : "They told me something new"}</button>
        {hunch ? <button className="btn" onClick={() => open("know")}>I know someone there</button> : <button className="btn" onClick={() => open("confirm")}>Ask them to confirm what I heard</button>}
        {hunch && !bet.deal && g.claude && <button className="btn" disabled={planning} onClick={() => void runBuild(id, ["approach"], refresh, bet.id)}>{planning ? "Planning the way in\u2026" : bet.approach.tailored ? "Plan the way in again" : "Plan the way in"}</button>}
        {!bet.deal && <button className="btn" onClick={() => open("edit")}>Change size or date</button>}
        {bet.saved && !bet.deal && <button className="linkbtn" onClick={() => void act({ path: `/bets/${bet.id}`, method: "PATCH", body: { dropped: true } })}>Drop this play</button>}
      </div>}
      <div ref={box} className="panel guide no-print">
        {panel === "know" && <KnowSomeone bet={bet} act={act} close={(who) => setPanel(who ? { email: "intro", to: who } : null)} />}
        {panel === "replied" && <SomeoneReplied g={g} bet={bet} act={act} close={() => setPanel(null)} />}
        {panel && typeof panel === "object" && <EmailDraft key={panel.email + panel.to} g={g} bet={bet} kind={panel.email} to={panel.to} act={act} close={() => setPanel(null)} />}
        {panel === "confirm" && (bet.deal ? bet.deal.mine ? <BuyerConfirmCard dealId={bet.deal.id} only startWith={{ name: bet.person ?? "" }} onAnswered={() => void refresh()} onCancel={() => setPanel(null)} />
          : <section className="g-card g-row"><p>Only the owner of {bet.deal.name} can send this to the buyer.</p><button className="btn" onClick={() => setPanel(null)}>Close</button></section> : <LinkDeal g={g} bet={bet} act={act} close={() => setPanel(null)} />)}
        {panel === "link" && <LinkDeal g={g} bet={bet} act={act} close={() => setPanel(null)} />}
        {panel === "edit" && <SizeAndDate bet={bet} act={act} close={() => setPanel(null)} />}
        {panel === "deal" && h && <StartDeal h={h} close={() => setPanel(null)} from={{ title: bet.title.slice(0, 200), amount: bet.amount, date: bet.date, betId: bet.id, square: bet.place }} />}
        {panel === "deal" && g.openDeals.length > 0 && <LinkDeal g={g} bet={bet} act={act} close={() => setPanel(null)} />}
      </div>
      {(bet.touches.length > 0 || !hunch) && <details className="no-print"><summary>What&rsquo;s happened, and what&rsquo;s left to agree</summary>
        <div className="hist">
          <ul>{[...bet.touches].reverse().map((t) => <li key={t.id}>{shortDate(t.at)}. {t.kind === "sent" ? `You wrote to ${t.person ?? "them"}` : t.kind === "warm" ? `${t.person} can introduce you` : t.outcome === "referred" ? `${t.person} pointed you to ${t.referredTo}` : t.outcome === "no" ? `${t.person} said no` : `${t.person} talked with you`}{t.kind !== "warm" && t.note ? `: ${t.note}` : ""} {g.canEdit && t.canUndo && <button className="linkbtn" onClick={() => void act({ path: `/touches/${t.id}`, method: "DELETE" })}>Undo</button>}</li>)}{!bet.touches.length && <li className="note">Nothing recorded here yet.</li>}</ul>
          {!hunch && <ol>{bet.ahead.map((s) => <li key={s.key}><Icon name={s.state === "done" ? "check" : "dash"} size={16} /> {s.title}<span className="src">{s.state === "done" ? "Confirmed by the buyer" : s.state === "now" ? "Work on this one now" : s.unlocks}</span></li>)}</ol>}
        </div></details>}
    </section>
  );
}

function SizeAndDate({ bet, act, close }: { bet: GuideBet; act: Act; close: () => void }) {
  const [amount, setAmount] = useState(bet.amount ? `$${bet.amount.toLocaleString("en-US")}` : ""), [date, setDate] = useState(bet.date), [statement, setStatement] = useState(bet.statement), value = typed(amount);
  const m = useMutation({ mutationFn: () => act({ path: `/bets/${bet.id}`, method: "PATCH", body: { amount: amount.trim() ? value : null, ...(date !== bet.date ? { date: date || null } : {}), ...(statement.trim() && statement !== bet.statement ? { statement: statement.trim() } : {}) } }), onSuccess: close });
  return (
    <form className="amap-edit" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <label className="field">How much a year<input autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="$120K" /></label>
      <label className="field">When it should land<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <label className="field wide">What you think is going on<textarea rows={2} maxLength={600} value={statement} onChange={(e) => setStatement(e.target.value)} /></label>
      {m.error && <div className="error" role="alert">{(m.error as Error).message}</div>}
      <div className="g-btns"><button className="btn primary" disabled={(!!amount.trim() && value === null) || m.isPending}>Save</button><button type="button" className="btn" onClick={close}>Cancel</button></div>
    </form>
  );
}

/** Only a deal can hold what a buyer confirmed, so a play has to be tied to one before the buyer is asked. */
function LinkDeal({ g, bet, act, close }: { g: Guide; bet: GuideBet; act: Act; close: () => void }) {
  return (
    <section className="g-card">
      <div><h2>{g.openDeals.length ? "Is it one of these deals?" : "Which deal is this?"}</h2>
        <p>{g.openDeals.length ? "Tie the play to its deal, and what you heard goes there to be confirmed." : "The buyer confirms things on a deal, and there isn\u2019t an open one here yet. Create it in your CRM, and it shows up here after the next sync. Your notes are safe until then."}</p></div>
      <div className="g-btns">{g.openDeals.map((d) => <button key={d.id} className="btn" onClick={() => void act({ path: `/bets/${bet.id}`, method: "PATCH", body: { dealId: d.id } }).then(close)}>{d.name}</button>)}<button className="btn" onClick={close}>Close</button></div>
    </section>
  );
}

/** Every fact the plan rests on, and what nobody knows yet. */
function BuiltOn({ g, plays, refresh, fill, reading }: { g: Guide; plays: GuideBet[]; refresh: () => Promise<unknown>; fill: (p: Phase[]) => Promise<void>; reading: boolean }) {
  const [adding, setAdding] = useState(false), [notes, setNotes] = useState(g.pasted), [all, setAll] = useState(false);
  useEffect(() => setNotes(g.pasted), [g.pasted]);
  const found = g.learned?.found ?? [], read = [g.research.company, g.research.signals, g.research.people].filter((r) => !!r), pages = read.reduce((a, r) => a + r.sources, 0);
  const gaps = [...(g.learned?.missing ?? []), ...plays.filter((p) => !p.deal && !p.approach.people.length && !p.person).map((p) => `Who runs ${p.unit}`), ...plays.filter((p) => !p.amount).map((p) => `What ${p.title} is worth`)];
  const save = useMutation({ mutationFn: async () => { await api(`/accounts/${g.account.id}/build/notes`, { method: "PUT", body: JSON.stringify({ notes }) }); await refresh(); }, onSuccess: () => { setAdding(false); if (g.claude) void fill(["learn", "fit", "bets"]); } });
  return (
    <section className="card abuilt" aria-label="What the plan is built on">
      <div className="card-head"><h2>What the plan is built on</h2><span className="note">{read[0] ? `Read ${shortDate(read[0].at)}${pages ? `, ${pages} page${pages === 1 ? "" : "s"}` : ""}` : found.length ? "From what Selverity already had" : "No research yet"}</span></div>
      {found.length ? <><ul className="facts">{(all ? found : found.slice(0, 8)).map((f) => { const m = !f.quote && /^([^:]{2,30}): (.+)$/.exec(f.text); return <li key={f.text}>{m ? <><b>{m[2]}</b><span className="src">{m[1]}</span></> : <b>{f.text}</b>} <Source b={f} /></li>; })}</ul>{found.length > 8 && <button className="btn link no-print" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${found.length - 8} more`}</button>}</> : <p className="note">{reading ? "Facts show up here with their sources as they\u2019re found." : "Nothing yet. Research them, or add what you know."}</p>}
      {gaps.length > 0 && <div className="gaps"><b>Still to find out</b>{gaps.slice(0, 8).map((x) => <span key={x}>{x}</span>)}</div>}
      {g.canEdit && (adding ? <form className="know no-print" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <label htmlFor="know">What do you know that we don&rsquo;t?</label>
        <textarea id="know" autoFocus rows={4} maxLength={30000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Someone you know there, a past deal, something you saw on LinkedIn" />
        <p className="note">Selverity can&rsquo;t open LinkedIn, so paste what matters from <a href={linkedIn(g.account.name)} target="_blank" rel="noreferrer">their people</a> or your Sales Navigator list.</p>
        {save.error && <div className="error" role="alert">{(save.error as Error).message}</div>}
        <div className="g-btns"><button className="btn primary" disabled={save.isPending || reading || notes.trim() === g.pasted}>{save.isPending ? "Saving\u2026" : "Add it to the plan"}</button><button type="button" className="btn" onClick={() => { setNotes(g.pasted); setAdding(false); }}>Cancel</button></div>
      </form> : <button className="btn no-print" onClick={() => setAdding(true)}>{g.pasted ? "Change what I know" : "Add what I know"}</button>)}
    </section>
  );
}
