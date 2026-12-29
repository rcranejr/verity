import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Backed, BetLabel, BetStage, GuideStep } from "@verity/core";
import { api, type Guide, type GuideBet } from "../api";
import { BuyerConfirmCard } from "../components/BuyerConfirm";
import { busy, RunList, runBuild, useRun, type Phase, type Run } from "../components/PlanBuilder";
import { EmailDraft, KnowSomeone, SomeoneReplied, type Act } from "../components/GuideForms";
import { Icon, shortDate, Skeleton } from "../components/ui";

const STEPS: [GuideStep, string][] = [["learn", "Learn"], ["choose", "Choose"], ["get_in", "Get in"], ["prove", "Prove it"]];
const LABEL: Record<BetLabel, string> = { go: "Go now", careful: "Go carefully", explore: "Explore first" };
const STAGE: Record<BetStage, string> = { hunch: "Hunch", heard: "Heard", confirmed: "Confirmed" };
const RESEARCH: Phase[] = ["company", "people", "signals"];
const FIRST: Phase[] = [...RESEARCH, "draft", "learn"];
const name1 = (s: string) => s.split(" ")[0]!;
export const linkedIn = (words: string) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(words)}`;

function Source({ b }: { b: Backed }) {
  return b.url ? <a className="g-src" href={b.url} target="_blank" rel="noreferrer" title={b.quote ? `"${b.quote}"` : undefined}>{b.title ?? new URL(b.url).hostname}</a> : b.title ? <span className="g-src" title={b.quote ? `"${b.quote}"` : undefined}>{b.title}</span> : null;
}

/** Where a bet stands: a hunch, something a buyer talked about, or confirmed in their words. */
function StageMark({ stage }: { stage: BetStage }) {
  const at = ["hunch", "heard", "confirmed"].indexOf(stage);
  return <ol className={`g-stage ${stage}`} aria-label={`This bet is at: ${STAGE[stage]}`}>{(Object.keys(STAGE) as BetStage[]).map((s, i) => <li key={s} className={i < at ? "past" : i === at ? "now" : undefined} aria-current={i === at ? "step" : undefined}>{STAGE[s]}</li>)}</ol>;
}

/** One account, one screen at a time: learn, choose, get in, prove it. Opens on the step that needs the rep. */
export function AccountGuide() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const run = useRun(id);
  const q = useQuery({ queryKey: ["guide", id], queryFn: () => api<Guide>(`/accounts/${id}/guide`) });
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["guide", id] }), ...["build", "plan", "cockpit", "moves", "proposal-content", "confirm", "deal"].map((k) => qc.invalidateQueries({ queryKey: k === "confirm" || k === "deal" ? [k] : [k, id] })), qc.invalidateQueries({ queryKey: ["accounts-home"] })]);
  const act = useMutation({
    mutationFn: ({ path, method, body }: Parameters<Act>[0]) => api<Guide>(`/accounts/${id}/guide${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
    onSuccess: (g) => { qc.setQueryData(["guide", id], g); void refresh(); },
  });
  const go = (step: GuideStep) => { setParams({ step }); window.scrollTo({ top: 0 }); };
  // A new account starts its research by itself, once.
  const start = !!params.get("start") && !!q.data;
  useEffect(() => {
    if (!start) return;
    setParams({}, { replace: true });
    if (q.data!.claude && q.data!.canEdit) void runBuild(id, FIRST, refresh);
  }, [start]); // eslint-disable-line react-hooks/exhaustive-deps

  if (params.get("move")) return <Navigate to={`/accounts/${id}/details?section=answers&move=${encodeURIComponent(params.get("move")!)}`} replace />;
  if (q.isLoading) return <><Skeleton height={60} /><Skeleton height={420} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Account not found"}</div>;
  const g = q.data, bet = g.bets.find((b) => b.id === g.currentId) ?? null;
  const open: Record<GuideStep, boolean> = { learn: true, choose: true, get_in: !!bet, prove: !!bet && bet.stage !== "hunch" };
  const asked = params.get("step") as GuideStep | null;
  const step = asked && open[asked] ? asked : open[g.move.step] ? g.move.step : "learn";
  const doAct: Act = (a) => act.mutateAsync(a);
  const shared = { g, run, act: doAct, refresh, go };

  return (
    <div className="guide">
      <nav className="g-bar" aria-label="Steps">
        <Link to="/accounts">Accounts</Link><b><Link to={`/accounts/${id}`}>{g.account.name}</Link></b>
        <ol>{STEPS.map(([k, label], i) => <li key={k}><button aria-current={k === step ? "step" : undefined} disabled={!open[k]} onClick={() => go(k)}>{i + 1}. {label}</button></li>)}</ol>
      </nav>
      {g.parkedAt && (
        <section className="g-card g-row"><p>You parked this one on {shortDate(g.parkedAt)}. I'll bring it back if something changes there.</p>
          {g.canEdit && <button className="btn" onClick={() => void doAct({ path: "", method: "PATCH", body: { parked: false } })}>Bring it back now</button>}</section>
      )}
      {act.error && <div className="error" role="alert">{(act.error as Error).message}</div>}
      {step === "learn" && <Learn {...shared} />}
      {step === "choose" && <Choose {...shared} />}
      {step === "get_in" && bet && <GetIn key={bet.id} {...shared} bet={bet} />}
      {step === "prove" && bet && <Prove key={bet.id} {...shared} bet={bet} />}
      <footer className="g-foot">
        <Link to={`/accounts/${id}/details`}>Everything behind this plan</Link>
        <Link to={`/accounts/${id}/mutual-plan`}>Mutual plan</Link>
        {bet?.deal && <Link to={`/deals/${bet.deal.id}`}>The deal</Link>}
        {g.canEdit && !g.parkedAt && <button className="linkbtn" onClick={() => void doAct({ path: "", method: "PATCH", body: { parked: true } })}>Park this account</button>}
      </footer>
    </div>
  );
}

interface Shared { g: Guide; run: Run; act: Act; refresh: () => Promise<unknown>; go: (s: GuideStep) => void }
const Head = ({ title, children }: { title: string; children?: ReactNode }) => <header className="g-head"><h1>{title}</h1>{children && <p>{children}</p>}</header>;

// ---------- 1. Learn ----------

function Learn({ g, run, refresh, go }: Shared) {
  const [notes, setNotes] = useState(g.pasted);
  useEffect(() => setNotes(g.pasted), [g.pasted]);
  const name = g.account.name;
  const reading = busy(run, ...FIRST), failed = FIRST.filter((p) => run.phases[p]?.state === "failed");
  const settings = useMutation({ mutationFn: (body: unknown) => api(`/accounts/${g.account.id}/build`, { method: "PATCH", body: JSON.stringify(body) }), onSuccess: refresh });
  const next = useMutation({
    mutationFn: async () => { if (notes.trim() !== g.pasted) await api(`/accounts/${g.account.id}/build/notes`, { method: "PUT", body: JSON.stringify({ notes }) }); await refresh(); },
    onSuccess: () => { if (!g.bets.length || notes.trim() !== g.pasted || g.fitStale) void runBuild(g.account.id, g.claude ? ["fit", "bets"] : ["bets"], refresh); go("choose"); },
  });
  const researched = g.research.company ?? g.research.signals ?? g.research.people;
  const found = g.learned?.found ?? [];
  const title = reading ? `I'm reading up on ${name}` : found.length ? `Here's what I found on ${name}, and what I couldn't` : researched || g.pasted ? `Here's where we are with ${name}` : `Let's start with what's known about ${name}`;
  return <>
    <Head title={title}>
      {reading ? "This takes a few minutes. You can use other screens, but keep this tab open. Meanwhile, tell me what you know." : found.length ? (g.motion === "expand" ? "They already buy from you, so I looked for the next team that could use your help." : "This is all public research. Nobody there has told us any of it, so treat it as a hunch.")
        : g.claude ? "I can read their website, news, job posts and filings, and look for signs they need what you sell." : "Claude is turned off on this server, so I can't research them. Tell me what you know, and choose where to start yourself."}
    </Head>
    <div className="g-settings">
      <label>They are <select value={g.motion} disabled={!g.canEdit || settings.isPending} onChange={(e) => settings.mutate({ motion: e.target.value })}><option value="win">not a client yet</option><option value="expand">already a client</option></select></label>
      {g.profile ? <label>I'm selling {g.profiles.length > 1 ? <select value={g.profile.id} disabled={!g.canEdit || settings.isPending || run.active} onChange={(e) => settings.mutate({ profileId: e.target.value })}>{g.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select> : <Link to="/what-we-sell">{g.profile.name}</Link>}</label>
        : <Link to="/what-we-sell">Tell me what you sell first</Link>}
      {settings.error && <span className="error">{(settings.error as Error).message}</span>}
    </div>
    {(reading || failed.length > 0) && (
      <section className="g-card"><RunList run={run} only={FIRST} />
        {!reading && failed.length > 0 && g.canEdit && <button className="btn" onClick={() => void runBuild(g.account.id, failed.some((p) => RESEARCH.includes(p)) ? [...failed.filter((p) => RESEARCH.includes(p)), "draft", "learn"] : failed, refresh)}>Try those parts again</button>}</section>
    )}
    {found.length > 0 && (
      <div className="g-two">
        <section className="g-card wide"><h2>What I found</h2><ul className="g-list">{found.map((f) => <li key={f.text}><span>{f.text}</span><Source b={f} /></li>)}</ul></section>
        {!!g.learned?.missing.length && <section className="g-side"><h2>What I couldn't find</h2><ul className="g-list">{g.learned.missing.map((m) => <li key={m}>{m}</li>)}</ul></section>}
      </div>
    )}
    {!researched && !reading && g.claude && g.canEdit && <div className="g-btns"><button className="btn primary" onClick={() => void runBuild(g.account.id, FIRST, refresh)}>Read up on them</button></div>}
    {g.canEdit && (
      <section className="g-card">
        <label htmlFor="know" className="g-ask">What do you know that I don't?</label>
        <textarea id="know" rows={4} maxLength={30000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Someone you know there, a past deal, something you saw on LinkedIn" />
        <p className="g-small">I can't open LinkedIn, so paste what matters from <a href={linkedIn(name)} target="_blank" rel="noreferrer">their people</a> or your Sales Navigator list.</p>
        {next.error && <div className="error" role="alert">{(next.error as Error).message}</div>}
        <div className="g-btns">
          <button className={researched || notes.trim() || !g.claude ? "btn primary" : "btn"} disabled={reading || next.isPending} onClick={() => next.mutate()}>{reading ? "Still reading" : notes.trim() && notes.trim() !== g.pasted ? "Add this and show me where to start" : "Show me where to start"}</button>
          {researched && !reading && g.claude && <button className="btn" onClick={() => void runBuild(g.account.id, FIRST, refresh)}>Read up on them again</button>}
        </div>
        {researched && !reading && <p className="g-small">Last read {shortDate(researched.at)}.</p>}
      </section>
    )}
  </>;
}

// ---------- 2. Choose ----------

function Choose({ g, run, act, refresh, go }: Shared) {
  const [adding, setAdding] = useState(false);
  const weighing = busy(run, "fit", "bets"), failed = run.phases.bets?.state === "failed";
  const top = g.bets.find((b) => b.id === g.currentId) ?? g.bets[0];
  const pick = useMutation({ mutationFn: async (b: GuideBet) => { const n = await act({ path: "", method: "PATCH", body: { chosen: b.id } }); return n.bets.find((x) => x.id === n.chosenId)!; } });
  const choose = (b: GuideBet) => pick.mutate(b, { onSuccess: (n) => { if (g.claude && !n.approach.tailored && n.stage === "hunch") void runBuild(g.account.id, ["approach"], refresh, n.id); go(n.stage === "hunch" ? "get_in" : "prove"); } });
  const count = g.bets.length;
  return <>
    <Head title={weighing ? "I'm weighing where to start" : !top ? "I need more to go on" : g.chosenId ? `You're starting with ${top.unit}` : top.deal && count === 1 ? `Your way in is ${top.unit}` : `I'd open with ${top.unit}`}>
      {weighing ? "I'm matching what you sell to what I found, and looking for what could go wrong." : !top ? g.claude ? (Object.keys(g.research).length || g.pasted ? "I couldn't find a bet I can back with a source. Add what you know, or write your own." : "I haven't read up on them yet. Go back to Learn for that, or write your own bet.") : "Claude is turned off on this server, so I can't suggest bets. Write your own, and I'll keep track of it." : count > 1 ? `There are ${["", "", "two", "three", "four", "five"][count] ?? count} ways into this company. Pick one to start. The others stay here for later.` : "This is the one way in I can see so far."}
    </Head>
    {(weighing || (failed && g.claude)) && <section className="g-card"><RunList run={run} only={["fit", "bets"]} />{failed && !weighing && g.canEdit && <button className="btn" onClick={() => void runBuild(g.account.id, ["fit", "bets"], refresh)}>Try again</button>}</section>}
    {!weighing && g.bets.map((b) => {
      const on = b.id === g.chosenId, best = b.id === top?.id;
      return (
        <article key={b.id} className={`g-card g-bet${best ? " on" : ""}`}>
          <div className="g-bethead"><h2>{b.unit}</h2><span>{b.stage !== "hunch" ? STAGE[b.stage] : b.byHand ? "Your bet" : LABEL[b.label]}</span></div>
          <p className="g-lead">{b.statement}</p>
          {b.whyNow && <p className="g-why"><b>Why now:</b> {b.whyNow.text} <Source b={b.whyNow} /></p>}
          {(b.reasons.length > 0 || b.against.length > 0) && <div className="g-two">
            <div><h3 className="yes">Why it could work</h3>{b.reasons.length ? <ul className="g-list tight">{b.reasons.map((r) => <li key={r.text}>{r.text} <Source b={r} /></li>)}</ul> : <p className="g-small">Nothing found yet.</p>}</div>
            <div><h3 className="no">Why it might not</h3>{b.against.length ? <ul className="g-list tight">{b.against.map((r) => <li key={r.text}>{r.text} <Source b={r} /></li>)}</ul> : <p className="g-small">Nothing found against it. That may only mean it isn't public.</p>}</div>
          </div>}
          {g.canEdit && <div className="g-btns">
            <button className={`btn ${on || (best && !g.chosenId) ? "primary" : ""}`} disabled={pick.isPending} onClick={() => choose(b)}>{on ? "Go on with this one" : best ? "Start here" : "Start here instead"}</button>
            {b.saved && !b.deal && <button className="linkbtn" onClick={() => void act({ path: `/bets/${b.id}`, method: "PATCH", body: { dropped: true } })}>Drop it</button>}
          </div>}
        </article>
      );
    })}
    {!weighing && g.canEdit && (adding ? <NewBet g={g} act={act} close={() => setAdding(false)} /> : <div className="g-btns">
      <button className="btn" onClick={() => setAdding(true)}>Write my own bet</button>
      {g.bets.length > 0 && (Object.keys(g.research).length > 0) && <button className="btn" onClick={() => void runBuild(g.account.id, g.claude ? ["fit", "bets"] : ["bets"], refresh)}>Look for others</button>}
      <Link className="btn" to={`/accounts/${g.account.id}/details?section=white-space`}>See every team and product</Link>
    </div>)}
  </>;
}

function NewBet({ g, act, close }: { g: Guide; act: Act; close: () => void }) {
  const [unit, setUnit] = useState(""), [statement, setStatement] = useState(""), [productId, setProduct] = useState("");
  const m = useMutation({ mutationFn: () => act({ path: "/bets", method: "POST", body: { unit, statement, productId: productId || null } }), onSuccess: close });
  return (
    <form className="g-card" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <h2>Your own bet</h2>
      <label className="field">Which team<input autoFocus value={unit} maxLength={80} onChange={(e) => setUnit(e.target.value)} placeholder="Data governance" /></label>
      <label className="field">What do you think is going on there?<textarea rows={3} value={statement} maxLength={600} onChange={(e) => setStatement(e.target.value)} /></label>
      {g.profile && <label className="field">What you'd sell them<select value={productId} onChange={(e) => setProduct(e.target.value)}><option value="">Not sure yet</option>{g.profile.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
      {m.error && <div className="error" role="alert">{(m.error as Error).message}</div>}
      <div className="g-btns"><button className="btn primary" disabled={!unit.trim() || !statement.trim() || m.isPending}>Save this bet</button><button type="button" className="btn" onClick={close}>Cancel</button></div>
    </form>
  );
}

// ---------- 3. Get in ----------

type Panel = { email: "first" | "share" | "second" | "intro"; to: string | null } | "know" | "replied" | null;

function GetIn({ g, run, act, refresh, go, bet }: Shared & { bet: GuideBet }) {
  const [panel, setPanel] = useState<Panel>(null);
  const a = bet.approach, o = bet.outreach, planning = busy(run, "approach");
  const warm = bet.touches.filter((t) => t.kind === "warm");
  const sent = bet.touches.filter((t) => t.kind === "sent"), last = bet.touches[bet.touches.length - 1];
  const target = a.people.find((p) => p.name === bet.person) ?? (bet.person ? { name: bet.person, title: g.people.find((p) => p.name === bet.person)?.title ?? null, why: "", contacted: false, email: null, url: null } : a.people[0]) ?? null;
  const others = a.people.filter((p) => p.name !== target?.name);
  const kind = o.step === "share" ? "share" as const : o.step === "second" ? "second" as const : "first" as const;
  const due = o.dueAt && shortDate(o.dueAt);
  const waiting = o.step !== "first" && !o.due;
  const title = waiting ? `Now give ${sent[sent.length - 1]?.person ? name1(sent[sent.length - 1]!.person!) : "them"} time to answer` : o.step === "share" ? "No reply yet. Send them something useful" : o.step === "second" ? "Try a second person" : o.step === "change" || o.step === "stop" ? "It's time to change something" : `Your only job now: one conversation with ${bet.unit}`;
  const sub = waiting ? `You wrote ${shortDate(sent[sent.length - 1]!.at)}. The next try is due ${due}.` : o.step === "share" ? "Don't ask for anything this time." : o.step === "second" ? "The first person may not own this. Say it's fine to point you to someone else." : o.step === "change" || o.step === "stop" ? `${o.sent} messages about ${bet.unit} and nothing back. That tells us something too.` : "Don't sell yet. You want to hear how they work today.";
  const days = Object.fromEntries(o.days.map((d) => [d.step, d.day]));
  const NEXT = [["share", days.share, a.followUps.share], ["second", days.second, a.followUps.second], ["change", days.change, a.followUps.change]] as const;
  const at = ["first", "share", "second", "change", "stop"].indexOf(o.step);
  const changing = o.step === "change" || o.step === "stop";
  return <>
    <StageMark stage={bet.stage} />
    <Head title={title}>{sub}</Head>
    {last?.kind === "replied" && last.outcome === "no" && <section className="g-card g-row"><p>{last.person} said no. Try someone else here, or start with a different bet.</p><button className="btn" onClick={() => go("choose")}>See the other bets</button></section>}
    {planning && <section className="g-card"><RunList run={run} only={["approach"]} /></section>}
    {run.phases.approach?.state === "failed" && !planning && <section className="g-card"><RunList run={run} only={["approach"]} /><button className="btn" onClick={() => void runBuild(g.account.id, ["approach"], refresh, bet.id)}>Try again</button></section>}

    {changing ? (
      <section className="g-card"><p className="g-lead">{a.followUps.change ?? "Try a different part of the company, or let this account rest."}</p>
        <div className="g-btns"><button className="btn primary" onClick={() => go("choose")}>Choose a different bet</button><button className="btn" onClick={() => void act({ path: "", method: "PATCH", body: { parked: true } })}>Park this account</button><button className="btn" onClick={() => setPanel("replied")}>Someone replied</button></div></section>
    ) : (
      <section className="g-card">
        {target ? <div>
          <h2>{waiting ? "Next: " : ""}{target.name}{target.title ? `, ${target.title}` : ""}</h2>
          {target.why && <p>{target.why}</p>}
          <p className="g-small">{target.url && <><a href={target.url} target="_blank" rel="noreferrer">Where I found them</a> · </>}{target.contacted ? "You've spoken with them before." : <><a href={linkedIn(`${target.name} ${g.account.name}`)} target="_blank" rel="noreferrer">Check LinkedIn first</a>, people move.</>}</p>
        </div> : <div>
          <h2>Find the right person first</h2>
          <p>{bet.titles.length ? <>I don't have a name yet. Look for {bet.titles.slice(0, 3).map((t, i) => <span key={t}>{i > 0 && (i === Math.min(2, bet.titles.length - 1) ? " or " : ", ")}<a href={linkedIn(`${t} ${g.account.name}`)} target="_blank" rel="noreferrer">{t}</a></span>)}.</> : <>I don't have a name yet. <a href={linkedIn(`${bet.unit} ${g.account.name}`)} target="_blank" rel="noreferrer">Look for who runs {bet.unit}</a>.</>}</p>
        </div>}
        {kind !== "share" && <><blockquote className="g-quote">{a.opener}</blockquote>
          <div className="g-two"><div><h3 className="yes">Why this opener</h3><p>{a.whyOpener}</p></div>{a.avoid.length > 0 && <div><h3 className="no">What to avoid</h3>{a.avoid.map((x) => <p key={x}>{x}</p>)}</div>}</div></>}
        {kind === "share" && a.followUps.share && <p className="g-lead">{a.followUps.share}</p>}
        {g.canEdit && panel === null && <div className="g-btns">
          {!waiting && <button className="btn primary" onClick={() => setPanel({ email: kind, to: target?.name ?? null })}>Write the email</button>}
          <button className={waiting ? "btn primary" : "btn"} onClick={() => setPanel("replied")}>Someone replied</button>
          <button className="btn" onClick={() => setPanel("know")}>I know someone there</button>
          {waiting && <button className="btn" onClick={() => setPanel({ email: kind, to: target?.name ?? null })}>Write the next one early</button>}
        </div>}
      </section>
    )}
    {panel === "know" && <KnowSomeone bet={bet} act={act} close={(who) => setPanel(who ? { email: "intro", to: who } : null)} />}
    {panel === "replied" && <SomeoneReplied g={g} bet={bet} act={act} close={(stage) => { setPanel(null); if (stage && stage !== "hunch") go("prove"); }} />}
    {panel && typeof panel === "object" && <EmailDraft key={panel.email + panel.to} g={g} bet={bet} kind={panel.email} to={panel.to} act={act} close={() => setPanel(null)} />}

    {warm.length > 0 && panel === null && <section className="g-side"><h2>People who can open the door</h2><ul className="g-list">{warm.map((t) => <li key={t.id}><span>{t.person}{t.note ? `: ${t.note}` : ""}</span><button className="linkbtn" onClick={() => setPanel({ email: "intro", to: t.person })}>Ask for the introduction</button></li>)}</ul></section>}
    {others.length > 0 && !changing && <section className="g-side"><h2>If not {target ? name1(target.name) : "them"}</h2><ul className="g-list">{others.map((p) => <li key={p.name}><span><b>{p.name}</b>{p.title ? `, ${p.title}` : ""}. {p.why}</span></li>)}</ul></section>}
    {!changing && <section className="g-side"><h2>If there's no reply</h2>
      <ol className="g-days">{NEXT.map(([k, day, text], i) => <li key={k} className={at > i + 1 ? "past" : at === i + 1 ? "now" : undefined}><b>Day {day}</b><span>{text ?? { share: "Send them something useful, with no ask.", second: "Try a second person.", change: "Change the bet." }[k]}{at > i + 1 && " Done."}</span></li>)}</ol></section>}
    <History bet={bet} act={act} canEdit={g.canEdit} />
    <p className="g-small">What it's worth, who signs and the close plan appear once a buyer has talked.</p>
  </>;
}

function History({ bet, act, canEdit }: { bet: GuideBet; act: Act; canEdit: boolean }) {
  if (!bet.touches.length) return null;
  const say = (t: GuideBet["touches"][number]) => t.kind === "sent" ? `You wrote to ${t.person ?? "them"}` : t.kind === "warm" ? `${t.person} can introduce you` : t.outcome === "referred" ? `${t.person} pointed you to ${t.referredTo}` : t.outcome === "no" ? `${t.person} said no` : `${t.person} talked with you`;
  return <details className="g-history"><summary>What's happened so far</summary><ul className="g-list">{[...bet.touches].reverse().map((t) => <li key={t.id}><span>{shortDate(t.at)}. {say(t)}{t.kind !== "warm" && t.note ? `: ${t.note}` : ""}</span>{canEdit && t.canUndo && <button className="linkbtn" onClick={() => void act({ path: `/touches/${t.id}`, method: "DELETE" })}>Undo</button>}</li>)}</ul></details>;
}

// ---------- 4. Prove it ----------

const BEHIND: Record<string, [string, string]> = { worth: ["details?section=value", "Open the value case"], decider: ["details?section=people", "Open the people"], criteria: ["details?section=vision", "Open what they need"], process: ["mutual-plan", "Open the close plan"] };

function Prove({ g, act, refresh, go, bet }: Shared & { bet: GuideBet }) {
  const [panel, setPanel] = useState<"email" | "replied" | "confirm" | null>(null);
  const next = bet.next, who = bet.person;
  const title = bet.contradicted ? "They took something back" : bet.changed?.headline ?? (!next ? "They've confirmed every part of this" : bet.stage === "confirmed" ? "They agree it's worth fixing" : "They've talked. Now get it confirmed");
  return <>
    <StageMark stage={bet.stage} />
    <Head title={title}>{bet.contradicted ? "A buyer changed their mind about something they'd confirmed. Ask what changed before anything else." : bet.stage === "confirmed" ? (next ? `${bet.unit} said so in their own words. Here's what's left.` : `Keep ${bet.unit} to the dates you agreed.`) : `Someone at ${bet.unit} has talked, but the problem isn't confirmed in their words yet.`}</Head>
    {bet.said.length > 0 && (
      <div className="g-two">
        <section className="g-card wide"><h2>What they said</h2><ul className="g-list">{bet.said.map((s, i) => <li key={i}><span>{s.confirmed ? `"${s.text}"` : s.text}</span><span className="g-src">{s.who ?? "The buyer"}, {shortDate(s.at)}. {s.confirmed ? <b className="yes">Confirmed</b> : <b className="no">From your note, to confirm</b>}</span></li>)}</ul></section>
        {!!bet.changed?.changes.length && <section className="g-side"><h2>What this changes</h2><ul className="g-list">{bet.changed.changes.map((c) => <li key={c}>{c}</li>)}</ul></section>}
      </div>
    )}
    {next && (
      <section className="g-card">
        <h2>Do this next{who ? `: ask ${name1(who)}` : ""}</h2>
        <blockquote className="g-quote">{next.ask}</blockquote>
        <p><b>Why now:</b> {next.why}</p>
        {g.canEdit && panel === null && <div className="g-btns">
          <button className="btn primary" onClick={() => setPanel("email")}>Write the follow-up</button>
          <button className="btn" onClick={() => setPanel("confirm")}>Ask them to confirm what I heard</button>
          <button className="btn" onClick={() => setPanel("replied")}>They told me something new</button>
        </div>}
      </section>
    )}
    {panel === "email" && <EmailDraft g={g} bet={bet} kind="after_reply" to={who} act={act} close={() => setPanel(null)} />}
    {panel === "replied" && <SomeoneReplied g={g} bet={bet} act={act} close={() => setPanel(null)} />}
    {panel === "confirm" && (bet.deal ? bet.deal.mine ? <BuyerConfirmCard dealId={bet.deal.id} only startWith={{ name: who ?? "" }} onAnswered={() => void refresh()} onCancel={() => setPanel(null)} />
      : <section className="g-card g-row"><p>Only the owner of {bet.deal.name} can send this to the buyer.</p><button className="btn" onClick={() => setPanel(null)}>Close</button></section>
      : <LinkDeal g={g} bet={bet} act={act} close={() => setPanel(null)} />)}
    <section className="g-side"><h2>{bet.ahead.some((s) => s.state === "done") ? "What they've agreed, and what's left" : "What's still ahead"}</h2>
      <ol className="g-ahead">{bet.ahead.map((s) => <li key={s.key} className={s.state}>
        {s.state === "later" ? <span className="g-dot" aria-hidden="true" /> : <Icon name={s.state === "done" ? "check" : "spark"} size={18} />}
        <div><b>{s.title}</b><span>{s.state === "done" ? "Confirmed by the buyer." : s.state === "now" ? "This is the one to work on now." : `${s.unlocks}.`}</span></div>
        {s.state !== "later" && BEHIND[s.key] && <Link to={`/accounts/${g.account.id}/${BEHIND[s.key]![0]}`}>{BEHIND[s.key]![1]}</Link>}
      </li>)}</ol></section>
    {!bet.deal && panel !== "confirm" && g.openDeals.length > 0 && g.canEdit && <LinkDeal g={g} bet={bet} act={act} />}
    <History bet={bet} act={act} canEdit={g.canEdit} />
    <div className="g-btns"><button className="btn" onClick={() => go("choose")}>{g.bets.length > 1 ? "See the other bets" : "Look for another way in"}</button></div>
  </>;
}

/** Only a deal can hold what a buyer confirmed, so a bet has to be tied to one before the buyer is asked. */
function LinkDeal({ g, bet, act, close }: { g: Guide; bet: GuideBet; act: Act; close?: () => void }) {
  return (
    <section className="g-card">
      <div><h2>Which deal is this?</h2>
        <p>{g.openDeals.length ? "Tie this bet to its deal, and what you heard goes there to be confirmed." : "The buyer confirms things on a deal, and there isn't an open one here yet. Create it in your CRM, and it shows up here after the next sync. Your notes are safe until then."}</p></div>
      <div className="g-btns">{g.openDeals.map((d) => <button key={d.id} className="btn" onClick={() => void act({ path: `/bets/${bet.id}`, method: "PATCH", body: { dealId: d.id } })}>{d.name}</button>)}
        {close && <button className="btn" onClick={close}>Close</button>}</div>
    </section>
  );
}
