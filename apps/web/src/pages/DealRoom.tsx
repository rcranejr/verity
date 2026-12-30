import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_ASKS, mustBeTrue, INTENT_LABELS, openGaps, QUESTIONS, agreedPoint, type Intent, type QuestionKey } from "@verity/core";
import { api, CATEGORY_LABELS, money, QUESTION_LABELS, STATUS_LABELS, type DealRoom as Room, type CompanyHome, type Evidence, type Guide, type Me, type MethodologyScore } from "../api";
import { Bar, Icon, Pill, ScoreRing, Skeleton, scoreColor, shortDate } from "../components/ui";
import { TechnicalWin } from "../components/TechnicalWin";
import { EvidenceActions, EvidenceMenu, StatusLabel } from "../components/EvidenceActions";
import { aboutQuestion, EvidenceItems } from "../components/EvidenceItems";
import { BuyerJourney } from "../components/BuyerJourney";
import { CustomFields } from "../components/CustomFields";
import { StopCard } from "../components/Stops";
import { DealPeople } from "../components/BuyerPath";
import { EmailDraft, type Act } from "../components/GuideForms";
import { Road } from "../components/Road";
import { CloseDeal } from "../components/DealStart";
import { useSide } from "../components/Side";
import { Docs } from "./Company";
import { DealPromises } from "../components/Promises";
import { BuyerConfirmCard } from "../components/BuyerConfirm";



/** Methodology element names that map onto each Deal Proof question, for the lens switch. */
function lensLabels(m: MethodologyScore | undefined): Record<string, string> {
  if (!m) return {};
  const out: Record<string, string[]> = {};
  for (const e of m.elements) for (const sig of e.signals) if (!sig.startsWith("plan.")) (out[sig] ??= []).push(e.element);
  return Object.fromEntries(QUESTIONS.map((q) => [q.key, out[q.key]?.join(" · ") ?? `Not in ${m.name}`]));
}

/** One deal on its company's page: where it is, what to do next, who's asking what, and the story so far. */
export function DealView({ id, me, home }: { id: string; me: Me; home: CompanyHome }) {
  const qc = useQueryClient(), theirs = useSide() === "buyer";
  const [lens, setLens] = useState<string>("Deal Proof");
  const room = useQuery({ queryKey: ["deal", id], queryFn: () => api<Room>(`/deals/${id}`) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["company"] }); qc.invalidateQueries({ queryKey: ["deal", id] }); qc.invalidateQueries({ queryKey: ["deals"] }); qc.invalidateQueries({ queryKey: ["forecast"] }); };

  if (room.isLoading) return <><Skeleton height={80} /><Skeleton height={160} /><Skeleton height={400} /></>;
  if (room.error || !room.data) return <div className="error">{(room.error as Error)?.message ?? "Deal not found"}</div>;
  const { deal, truth, evidence, calls, connected } = room.data;
  const { methodologies } = room.data;
  const lensMethods = methodologies.filter((m) => m.elements.some((e) => e.signals.some((sig) => !sig.startsWith("plan."))));
  const lensModule = methodologies.find((m) => m.name === lens);
  const labels = lensLabels(lensModule);
  const planOnly = lensModule?.elements.filter((e) => e.signals.every((sig) => sig.startsWith("plan."))) ?? [];
  const techEmpty = !connected.technical.items.length && !connected.technical.team.length && !connected.technical.requests.length;
  const count = (s: string) => truth.questions.filter((q) => q.status === s).length;
  const isOwner = deal.owner_id === me.id, play = home.plays.find((p) => p.dealId === deal.id)?.id;

  // Reality check: rep entries compared with what buyers said on the same question.
  const checks = evidence.filter((e) => e.source_type === "rep_entry").map((rep) => {
    const buyer = evidence.filter((e) => e.question_key === rep.question_key && e.source_type !== "rep_entry");
    const contra = buyer.find((e) => e.status === "contradicted");
    const support = buyer.find((e) => e.status === "verified");
    // A correction on Buyer Confirm is the buyer's own version: it verifies the question but doesn't match the entry.
    const fixed = support?.source_ref.endsWith(":corrected");
    return { rep, result: contra ? "contradicted" : fixed ? "at_risk" : support ? "verified" : "claimed",
      label: contra ? "Contradicted" : fixed ? "Buyer corrected" : support ? "Matches" : "Not found", record: contra ?? support };
  });

  return (
    <>
      {!deal.is_closed && <StopCard dealId={deal.id} stop={room.data.stop} letGoAt={deal.let_go_at} canAct={room.data.canAct} />}
      <DealTop room={room.data} home={home} theirs={theirs} isOwner={isOwner} />
      <Road room={room.data} home={home} />
      <NextStep room={room.data} isOwner={isOwner} />
      <div className="dtwo">
        <TrueBefore room={room.data} />
        <div className="col">
          <DealPeople room={room.data} onSaved={refresh} />
          {!theirs && <ForecastCard room={room.data} isOwner={isOwner} />}
        </div>
      </div>
      <Docs>
        {isOwner && !deal.is_closed ? <ProposalButton dealId={deal.id} have={home.proposals.some((p) => p.dealId === deal.id)} /> : home.proposals.filter((p) => p.dealId === deal.id).map((p) => <Link key={p.id} to={`/proposals/${p.id}`}>Proposal</Link>)}
        {deal.account_id && <><Link to={`/accounts/${deal.account_id}/mutual-plan`}>Shared dates{home.dates ? `, ${home.dates.done} of ${home.dates.total} done` : ""}</Link>
          <Link to={`/accounts/${deal.account_id}/plan${play ? `?play=${play}` : ""}`}>Account plan</Link></>}
      </Docs>
      <div className="dealcards">
          <div className="col">
            {theirs && !deal.is_closed && <IntentCard intent={room.data.intent} />}
            <DealPromises
              dealId={deal.id} isOwner={isOwner && !deal.is_closed}
              people={[...new Set(evidence.map((e) => e.speaker?.replace(/\s*\([^)]*\)$/, "")).filter((x): x is string => !!x && !/\bbuyer\b/i.test(x)))]}
            />
          </div>
          <div className="col">
          {!deal.is_closed && <div id="confirm"><BuyerConfirmCard dealId={deal.id} onAnswered={refresh} /></div>}
          {!deal.is_closed && <Talked dealId={deal.id} calls={calls} />}</div>
      </div>

      <details className="card fold">
        <summary><h2>What&rsquo;s agreed, and what&rsquo;s open</h2> <span className="note">{count("verified")} of {truth.questions.length} confirmed by the buyer</span></summary>
        <div style={{ marginTop: 14 }}><DealNow room={room.data} /></div>
      </details>

      <details className="card fold">
        <summary><h2>All the evidence</h2> <span className="note">Every question, with the words behind it</span></summary>
        <section style={{ marginTop: 14 }}>
            <div className="card-head">
              <h2>What we know, and how we know it</h2>
              <label className="note" style={{ display: "flex", gap: 8, alignItems: "center" }}>Shown as
                <select value={lens} onChange={(e) => setLens(e.target.value)} aria-label="Methodology lens">{["Deal Proof", ...lensMethods.map((m) => m.name)].map((l) => <option key={l}>{l}</option>)}</select>
              </label>
            </div>
            {planOnly.length > 0 && (
              <div className="note" style={{ padding: "10px 12px", background: "var(--accent-soft)", borderRadius: 9, marginBottom: 4 }}>
                From the account plan: {planOnly.map((e) => `${e.element} ${e.score}`).join(" · ")}
              </div>
            )}
            <EvidenceActions deal={room.data.canAct ? { id: deal.id, name: deal.name } : null}>{truth.questions.map((q) => {
              const items = evidence.filter((e) => e.question_key === q.key);
              // Evidence is newest first. A rep's update never outranks the buyer, so show that it's in and what it waits for.
              const waiting = q.status === "at_risk" && items[0]?.source_type === "rep_entry";
              return (
                <div key={q.key} className="knowrow" style={{ padding: "16px 0", borderTop: "1px solid var(--line-soft)" }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{lens === "Deal Proof" ? QUESTION_LABELS[q.key] : labels[q.key]}</div>
                    {lens !== "Deal Proof" && <div className="note">{QUESTION_LABELS[q.key]}</div>}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <EvidenceItems items={items} />
                    <EvidenceMenu id={`q:${q.key}`} about={aboutQuestion(room.data, q)} />
                  </div>
                  <div><StatusLabel id={`q:${q.key}`} status={q.status} />{waiting && <div className="note" style={{ marginTop: 6 }}>Newer note saved. Waiting for the buyer to confirm it.</div>}</div>
                </div>
              );
            })}</EvidenceActions>
          </section>
      </details>


      <details className="card fold">
        <summary><h2>The rest of this deal</h2> <span className="note">Buyer journey, your notes against the buyer&rsquo;s words, custom fields and scores</span></summary>
        <div className="col" style={{ marginTop: 14 }}>

      <div className="row">
        <section className="card" style={{ flex: "1 1 340px", display: "flex", gap: 20, alignItems: "center" }}>
          <ScoreRing score={truth.score} />
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="lbl" style={{ color: "var(--accent)" }}>Proof score</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              <Pill kind="verified">{count("verified")} confirmed</Pill>
              {count("claimed") > 0 && <Pill kind="claimed">{count("claimed")} to confirm</Pill>}
              {count("at_risk") > 0 && <Pill kind="at_risk">{count("at_risk")} at risk</Pill>}
              {count("missing") > 0 && <Pill kind="missing">{count("missing")} missing</Pill>}
            </div>
            <div className="note">What the buyer confirmed counts fully, what is still to confirm counts 25%, and contradictions subtract.</div>
          </div>
        </section>
      </div>

      <BuyerJourney dealId={deal.id} />
          {checks.length > 0 && (
            <section className="card warm">
              <div className="card-head"><h2>Reality check: what the rep entered vs. what the buyer said</h2></div>
              {checks.map((c) => (
                <div key={c.rep.id} style={{ display: "grid", gridTemplateColumns: "150px minmax(0,1fr) minmax(0,1fr)", gap: 16, padding: "12px 0", borderTop: "1px solid #fde68a" }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}><b style={{ fontSize: 14 }}>{QUESTION_LABELS[c.rep.question_key]}</b><span><Pill kind={c.result}>{c.label}</Pill></span></div>
                  <div><div className="lbl">Rep entered</div><div style={{ fontSize: 14, marginTop: 4 }}>&ldquo;{c.rep.summary}&rdquo;</div></div>
                  <div><div className="lbl">The record shows</div><div style={{ fontSize: 14, marginTop: 4 }}>{c.record ? <>{c.record.quote ? <>&ldquo;{c.record.quote}&rdquo;</> : c.record.summary} <span className="note">({c.record.speaker ?? c.record.source_type})</span></> : "No buyer has said anything about this yet."}</div></div>
                </div>
              ))}
              <div className="note" style={{ marginTop: 8 }}>Selverity doesn't judge intent. It flags entries it can't trace to the buyer, so the rep can confirm them or use the buyer's own words.</div>
            </section>
          )}
      <CustomFields concept="deal" id={deal.id} />
      {!techEmpty && <TechnicalWin dealId={deal.id} t={connected.technical} isOwner={isOwner} />}
      <details className="card more-scores">
        <summary><h2 style={{ display: "inline" }}>More scores</h2> <span className="note">Value, Vision, Velocity and how each methodology your company uses reads this deal</span></summary>
        <div style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 14 }}>
        <div className="grid3" >
          {([
            ["Value", room.data.fourVs.value?.score ?? null, room.data.fourVs.value?.reasons[0]],
            ["Vision", room.data.fourVs.vision?.score ?? null, room.data.fourVs.vision?.reasons.find((r) => r.startsWith("Vision confirmed")) ?? room.data.fourVs.vision?.reasons[0]],
            ["Velocity", room.data.fourVs.velocity?.score ?? null, room.data.fourVs.velocity?.reason],
          ] as const).map(([name, score, reason]) => (
            <div key={name} className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="lbl">{name}</div>
              {score === null ? <div className="big" style={{ color: "var(--muted)" }}>—</div> : <div className="big" style={{ color: scoreColor(score) }}>{score}</div>}
              {score !== null && <Bar value={score} />}
              <div className="note">
                {name !== "Velocity" && room.data.fourVs.planStatus === "none"
                  ? (room.data.fourVs.accountId ? <Link to={`/accounts/${room.data.fourVs.accountId}/plan`}>Build the account plan to measure {name}</Link> : "Measured once this deal is on a company")
                  : reason ?? "—"}
              </div>
            </div>
          ))}
        </div>

      <section>
        <div className="card-head"><h2>Scored against your methodologies</h2><span className="note">Same evidence and account plan, scored by each methodology your company uses</span></div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "16px 24px" }}>
          {methodologies.map((m) => (
            <div key={m.key} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}><b>{m.name}{m.tier === "licensed" && <span className="note" style={{ fontWeight: 500 }}> · licensed</span>}</b><b style={{ color: scoreColor(m.score) }}>{m.score}</b></div>
              <Bar value={m.score} />
              <div className="note">{m.gap ? `Biggest gap: ${m.gap}` : "No gaps"}</div>
            </div>
          ))}
        </div>
      </section>

          {techEmpty && <TechnicalWin dealId={deal.id} t={connected.technical} isOwner={isOwner} />}
        </div>
      </details>
        </div>
      </details>
    </>
  );
}

const daysTo = (d: string) => Math.floor((Date.parse(`${d.slice(0, 10)}T23:59:59`) - Date.now()) / 86_400_000);

/** The money, how far off signing is, and where the deal stands on our stages or the buyer's questions. */
function DealTop({ room, home, theirs, isOwner }: { room: Room; home: CompanyHome; theirs: boolean; isOwner: boolean }) {
  const { deal, ours, path, apart } = room, left = deal.close_date ? daysTo(deal.close_date) : null;
  const stageAt = ours.stages.findIndex((s) => s.key === deal.stage), q = path.steps.find((s) => s.key === path.current), play = home.plays.find((p) => p.dealId === deal.id)?.id;
  const stage = deal.is_closed ? (deal.is_won ? "Closed won" : "Closed lost") : ours.stages[stageAt]?.label ?? deal.stage.replace("_", " ");
  const when = deal.is_closed ? (deal.is_won ? "won" : "lost") : left === null ? "no signing date yet" : left < 0 ? `the signing date passed ${-left} day${left === -1 ? "" : "s"} ago` : left === 0 ? "due to sign today" : `${left} day${left === 1 ? "" : "s"} from signing`;
  const steps = theirs ? path.steps.filter((s) => s.key !== "paid_off" || deal.is_won).map((s) => ({ key: s.key as string, label: s.question, state: s.key === path.current ? (s.status === "at_risk" ? "warn" : "now") : s.status === "verified" ? "past" : s.status === "at_risk" ? "warn" : "next" }))
    : ours.stages.map((s, i) => ({ key: s.key, label: s.label, state: deal.is_won || i < stageAt ? "past" : i === stageAt ? "now" : "next" }));
  const dates = home.dates?.dealId === deal.id && !deal.is_closed ? home.dates.apart?.replace(apart ? /^We say [^.]+\. / : "", "") : null;
  return (
    <header className="dtop">
      <div className="row1">
        <div>
          <div className="note">{deal.name}. {theirs && q ? `${q.status === "at_risk" ? "They may be back to asking" : "They may be asking"} \u201c${q.question}\u201d` : `${stage}${!deal.is_closed ? " stage" : ""}${!deal.is_closed && ours.daysInStage ? `, ${ours.daysInStage} day${ours.daysInStage === 1 ? "" : "s"}` : ""}`}{!isOwner ? `. ${deal.owner_name}` : ""}{play && deal.account_id && <>. Started from a play in the <Link to={`/accounts/${deal.account_id}/plan?play=${play}`}>account plan</Link></>}</div>
          <h1>{money(deal.amount)}, {when}</h1>
        </div>
        {isOwner && !deal.is_closed && !(home.crm && home.deals.find((d) => d.id === deal.id)?.inCrm) && <CloseDeal id={deal.id} crm={home.crm} />}
      </div>
      <ol className="dline" aria-label={theirs ? "The question the buyer is on" : "Our sales stages"}>{steps.map((s) => <li key={s.key} className={s.state} aria-current={s.state === "now" ? "step" : undefined}><i aria-hidden="true" /><span>{s.label}</span></li>)}</ol>
      {(apart || dates) && <div className="dapart" role="note"><b>The two sides disagree.</b> {apart && <span>{theirs ? `${apart.ours}.` : apart.line}</span>} {dates && <span>{dates}</span>}</div>}
    </header>
  );
}

const MARK: Record<string, [string, string]> = { verified: ["check", "Confirmed"], claimed: ["dash", "To confirm"], at_risk: ["alert", "They took it back, or it doesn\u2019t match"], missing: ["alert", "Open"] };
/** What has to be true before they sign, in their words. A gap is shown as a gap, with the question that fills it. */
function TrueBefore({ room }: { room: Room }) {
  const statuses = Object.fromEntries(room.truth.questions.map((q) => [q.key, q.status])), all = mustBeTrue(room.path.steps, room.evidence, statuses), yes = all.filter((x) => x.status === "verified").length;
  return (
    <section className="card dtrue">
      <div className="card-head"><h2>{room.deal.is_closed ? "What was true when it closed" : "What has to be true before they sign"}</h2><span className="note">{yes} of {all.length} in their own words</span></div>
      <ul>{all.map((x) => { const [icon, label] = MARK[x.status]!; return (
        <li key={x.key} className={x.status}><Icon name={icon} size={20} /><div><span className="note">{x.title}</span>
          <p className={x.text ? undefined : "gap"}>{x.text ? (x.quoted ? <>&ldquo;{x.text}&rdquo;</> : x.text) : x.key === "works_here" ? "The technical list settles this." : "We don\u2019t know yet."}</p>
          <span className="by">{x.text ? `${[x.who, x.at && shortDate(x.at)].filter(Boolean).join(", ")}. ${label}` : ""}{!x.text && !room.deal.is_closed && x.question ? <>Ask: &ldquo;{DEFAULT_ASKS[x.question]}&rdquo;</> : ""}</span></div></li>); })}</ul>
    </section>
  );
}

/** Our call against what the buyer's words support, and what's waiting on the rep. */
function ForecastCard({ room, isOwner }: { room: Room; isOwner: boolean }) {
  const { deal, connected } = room, f = connected.forecast, owner = deal.owner_name.split(" ")[0];
  return (
    <section className="card dcall">
      <h2>Forecast</h2>
      <dl><dt>{isOwner ? "Your call" : `${owner}\u2019s call`}</dt><dd>{f.rep ? CATEGORY_LABELS[f.rep] : "Not set"}</dd><dt>What the CRM says</dt><dd>{CATEGORY_LABELS[f.crm]}</dd><dt>What the buyer&rsquo;s words support</dt><dd>{CATEGORY_LABELS[f.evidence]}</dd>
        <dt>Activity, last 14 days</dt><dd className={connected.recentActivities < 2 ? "low" : undefined}>{connected.recentActivities}</dd></dl>
      {deal.next_step && <div><div className="note">Next step on record</div>{deal.next_step}</div>}
      {connected.meetings.map((m) => <Link key={m.id} to={`/meetings/${m.id}`}>{new Date(m.occurred_at).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}, {m.subject ?? "Meeting"}</Link>)}
      {(connected.crmUpdates.length > 0 || connected.followUps.length > 0) && <div><div className="note">Waiting on {isOwner ? "you" : owner}</div>
        {connected.crmUpdates.length > 0 && <Link to="/today#crm-updates">{connected.crmUpdates.length} CRM update{connected.crmUpdates.length === 1 ? "" : "s"} to approve</Link>}
        {connected.followUps.map((u) => <Link key={u.id} to={`/follow-ups/${u.id}`}>Recap draft: {u.subject}</Link>)}</div>}
    </section>
  );
}

/** The one thing to do next on this deal, and the email that does it. */
function NextStep({ room, isOwner }: { room: Room; isOwner: boolean }) {
  const { truth, evidence, deal, connected, people } = room, [params] = useSearchParams(), late = !deal.is_closed && !!deal.close_date && daysTo(deal.close_date) < 0;
  const [writing, setWriting] = useState(isOwner && !!deal.account_id && params.get("write") === "date");
  const next = openGaps(truth.questions.map((q) => ({ key: q.key as QuestionKey, status: q.status })))[0];
  const heard = next?.status === "claimed" ? evidence.find((e) => e.question_key === next.key && e.status === "claimed") : undefined;
  const call = connected.meetings.find((m) => Date.parse(m.occurred_at) > Date.now() - 3_600_000), mine = isOwner && !deal.is_closed, who = people.find((p) => p.heard)?.name ?? null;
  if (deal.is_closed) return <section className="dnext"><div><div className="sub">This deal is closed</div><h2>{deal.is_won ? "They bought. Find out if it paid off." : "Keep what you learned for next time."}</h2></div>{deal.account_id && <div className="g-btns"><Link className="btn light" to={`/accounts/${deal.account_id}${deal.is_won ? "?view=customer" : ""}`}>{deal.is_won ? "Open the customer" : "See what else is open there"}</Link></div>}</section>;
  const ask = late || !next ? "What has to happen before you can sign?" : DEFAULT_ASKS[next.key];
  return (
    <>
      <section className="dnext" aria-label="Next step">
        <div>
          <div className="sub">Do this next{call ? `: ${call.subject ?? "call"}, ${new Date(call.occurred_at).toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit" })}` : ""}</div>
          {late ? <><h2>Ask{who ? ` ${who.split(" ")[0]}` : ""}: &ldquo;{ask}&rdquo;</h2><p>The signing date has passed, so the forecast needs a new one from them.</p></>
            : !next ? <h2>Every question is confirmed. Agree the signing date.</h2> : heard ? <><h2>Get them to confirm: &ldquo;{heard.summary}&rdquo;</h2><p>You heard it. Only their word makes it count.</p></>
            : <><h2>Ask{who ? ` ${who.split(" ")[0]}` : ""}: &ldquo;{ask}&rdquo;</h2><p>{next.status === "at_risk" ? "What the buyer said goes against what we have on this." : `Nobody has told you the answer to \u201c${QUESTION_LABELS[next.key]}\u201d yet.`}</p></>}
        </div>
        <div className="g-btns">
          {mine && heard && !late ? <button className="btn light" onClick={() => document.getElementById("confirm")?.scrollIntoView({ behavior: "smooth", block: "center" })}>Send it to them</button>
            : mine && deal.account_id && !writing && <button className="btn light" onClick={() => setWriting(true)}>Write it for me</button>}
          <Link className="btn dark" to={call ? `/meetings/${call.id}?view=before` : `/deals/${deal.id}/call?view=before`}>Get ready for {call ? "the" : "a"} call</Link>
          <Link className="btn dark" to={`/deals/${deal.id}/call?view=after`}>Say what happened</Link>
        </div>
      </section>
      {writing && deal.account_id && <DealEmail accountId={deal.account_id} dealId={deal.id} ask={ask} to={who} close={() => setWriting(false)} />}
    </>
  );
}

/** The question above as a short email, from the rep's own mailbox. */
function DealEmail({ accountId, dealId, ask, to, close }: { accountId: string; dealId: string; ask: string; to: string | null; close: () => void }) {
  const qc = useQueryClient(), q = useQuery({ queryKey: ["guide", accountId], queryFn: () => api<Guide>(`/accounts/${accountId}/guide`) });
  const act: Act = async ({ path, method, body }) => { const g = await api<Guide>(`/accounts/${accountId}/guide${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }); for (const k of ["guide", "deal", "company"]) void qc.invalidateQueries({ queryKey: [k] }); return g; };
  const bet = q.data?.bets.find((b) => b.deal?.id === dealId);
  if (q.isLoading) return <Skeleton height={200} />;
  if (!q.data || !bet || !q.data.canEdit) return <div className="error">{(q.error as Error)?.message ?? "Only the account\u2019s owner can write from here."}</div>;
  return <div className="guide"><EmailDraft g={q.data} bet={bet} kind={bet.stage === "hunch" ? "first" : "after_reply"} to={to ?? bet.person} about={ask} act={act} close={close} /></div>;
}

/** Everything the buyer agreed to, and everything still open. */
function DealNow({ room }: { room: Room }) {
  const { truth, evidence, deal } = room;
  const agreed = truth.questions.filter((q) => q.status === "verified");
  const open = openGaps(truth.questions.map((q) => ({ key: q.key as QuestionKey, status: q.status })));
  const said = (key: string) => evidence.find((e) => e.question_key === key && e.status === "verified");
  return (
    <section className="dealnow" aria-label="What's agreed and what's open">
      <div className="card">
        <h2>What&rsquo;s agreed</h2>
        {agreed.length ? agreed.map((q) => { const e = said(q.key); return <div key={q.key} className="line"><b>{QUESTION_LABELS[q.key]}</b>{e && <span>&ldquo;{agreedPoint(e)}&rdquo;{e.speaker && <span className="note"> {e.speaker.replace(/\s*\([^)]*\)$/, "")}</span>}</span>}</div>; })
          : <div className="note">The buyer hasn&rsquo;t confirmed anything yet.</div>}
      </div>
      <div className="card">
        <h2>What&rsquo;s open</h2>
        {open.length ? <EvidenceActions deal={room.canAct ? { id: deal.id, name: deal.name } : null}>{open.map((q) => <div key={q.key}><div className="line flat"><span>{QUESTION_LABELS[q.key]}</span><StatusLabel id={`now:${q.key}`} status={q.status} /></div><EvidenceMenu id={`now:${q.key}`} about={aboutQuestion(room, q)} /></div>)}</EvidenceActions> : <div className="note">Nothing. The buyer has confirmed all eight.</div>}
      </div>
    </section>
  );
}

/** What the buyer has done lately. Actions show they're working on it; only their words confirm anything. */
function IntentCard({ intent }: { intent: Intent }) {
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }} aria-label="Buyer activity">
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
        <h2>What the buyer is doing</h2>
        <Pill kind={intent.state === "working" ? "verified" : intent.state === "looking" ? "claimed" : "missing"}>{INTENT_LABELS[intent.state]}</Pill>
      </div>
      <div className="note">{intent.line}</div>
      {intent.actions.map((a, i) => <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 14 }}><span>{a.text}</span><span className="note" style={{ whiteSpace: "nowrap" }}>{shortDate(a.at)}</span></div>)}
    </section>
  );
}

/** One place to say what happened, for a call, a chat or a recording. */
function Talked({ dealId, calls }: { dealId: string; calls: Room["calls"] }) {
  return (
    <section className="card talked">
      <h2>Talked to them?</h2>
      <div className="note">Say what happened once. We sort it into what they said, dates, next steps and new people. Add a transcript there too.</div>
      <div><Link className="btn primary" to={`/deals/${dealId}/call?view=after`}>Say what happened</Link></div>
      {calls.length > 0 && <div className="recs"><div className="note">Recordings we have</div>{calls.map((c) => <div key={c.id}><span>{c.title}</span><span className="note">{shortDate(c.occurred_at)}</span></div>)}</div>}
    </section>
  );
}

/** Opens the deal's proposal, drafting it the first time. */
function ProposalButton({ dealId, have }: { dealId: string; have: boolean }) {
  const nav = useNavigate();
  const m = useMutation({ mutationFn: () => api<{ id: string }>(`/deals/${dealId}/proposal`, { method: "POST" }), onSuccess: (r) => nav(`/proposals/${r.id}`) });
  return <button disabled={m.isPending} onClick={() => m.mutate()}>{have ? "Proposal" : "Write the proposal"}</button>;
}
