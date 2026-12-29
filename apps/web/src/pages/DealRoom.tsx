import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_ASKS, INTENT_LABELS, openGaps, QUESTIONS, agreedPoint, type Intent, type QuestionKey } from "@verity/core";
import { api, CATEGORY_LABELS, money, QUESTION_LABELS, STATUS_LABELS, type DealRoom as Room, type Evidence, type Me, type MethodologyScore } from "../api";
import { Avatar, Bar, Icon, Pill, ScoreRing, Skeleton, scoreColor, shortDate } from "../components/ui";
import { TechnicalWin } from "../components/TechnicalWin";
import { EvidenceActions, EvidenceMenu, StatusLabel } from "../components/EvidenceActions";
import { aboutQuestion, EvidenceItems } from "../components/EvidenceItems";
import { BuyerJourney } from "../components/BuyerJourney";
import { CustomFields } from "../components/CustomFields";
import { StopCard } from "../components/Stops";
import { BuyerPath } from "../components/BuyerPath";
import { ApartLine, useSide } from "../components/Side";
import { DealPromises } from "../components/Promises";
import { BuyerConfirmCard } from "../components/BuyerConfirm";



/** Methodology element names that map onto each Deal Proof question, for the lens switch. */
function lensLabels(m: MethodologyScore | undefined): Record<string, string> {
  if (!m) return {};
  const out: Record<string, string[]> = {};
  for (const e of m.elements) for (const sig of e.signals) if (!sig.startsWith("plan.")) (out[sig] ??= []).push(e.element);
  return Object.fromEntries(QUESTIONS.map((q) => [q.key, out[q.key]?.join(" · ") ?? `Not in ${m.name}`]));
}

export function DealRoom({ me }: { me: Me }) {
  const { id } = useParams();
  const qc = useQueryClient(), theirs = useSide() === "buyer";
  const [lens, setLens] = useState<string>("Deal Proof");
  const room = useQuery({ queryKey: ["deal", id], queryFn: () => api<Room>(`/deals/${id}`) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["deal", id] }); qc.invalidateQueries({ queryKey: ["deals"] }); qc.invalidateQueries({ queryKey: ["forecast"] }); };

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
  const isOwner = deal.owner_id === me.id;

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
      <div className="page-head">
        <div>
          <div className="crumb"><Link to="/deals">Deals</Link> / {deal.name}</div>
          <h1>{deal.name}</h1>
          <div className="meta">
            <span className="chip"><b>{money(deal.amount)}</b></span>
            <span className="chip" style={{ textTransform: "capitalize" }}>{deal.stage.replace("_", " ")}</span>
            <span className="chip">Closes {shortDate(deal.close_date)}</span>
            <span className="chip"><Avatar name={deal.owner_name} size={20} />{deal.owner_name}</span>
            {deal.account_id && <Link to={`/accounts/${deal.account_id}`} className="chip"><Icon name="accounts" size={14} />Account plan{connected.accountName ? `: ${connected.accountName}` : ""}</Link>}
            {me.id === deal.owner_id && !deal.is_closed && <ProposalChip dealId={deal.id} />}
          </div>
        </div>
      </div>

      {!deal.is_closed && <StopCard dealId={deal.id} stop={room.data.stop} letGoAt={deal.let_go_at} canAct={room.data.canAct} />}
      <ApartLine apart={room.data.apart} />
      {theirs ? <BuyerPath room={room.data} onSaved={refresh} /> : <><StageBar room={room.data} />
      <section className="card" style={{ padding: "14px 20px", display: "flex", flexWrap: "wrap", gap: "14px 28px", alignItems: "flex-start" }}>
        <div>
          <div className="lbl">Forecast call</div>
          <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap", alignItems: "center", fontSize: 13 }}>
            <span className="note">Rep</span>{connected.forecast.rep ? <Pill kind={connected.forecast.rep}>{CATEGORY_LABELS[connected.forecast.rep]}</Pill> : <Pill kind="missing">Not set</Pill>}
            <span className="note">CRM</span><Pill kind={connected.forecast.crm}>{CATEGORY_LABELS[connected.forecast.crm]}</Pill>
            <span className="note">Evidence</span><Pill kind={connected.forecast.evidence === "commit" ? "commit-ev" : connected.forecast.evidence}>{CATEGORY_LABELS[connected.forecast.evidence]}</Pill>
          </div>
        </div>
        <div style={{ minWidth: 180 }}>
          <div className="lbl">Next step</div>
          <div style={{ fontSize: 14, marginTop: 6 }}>{deal.next_step ?? <span className="note">None on record</span>}</div>
        </div>
        <div>
          <div className="lbl">Activity, 14 days</div>
          <div style={{ fontSize: 14, marginTop: 6, fontWeight: 600, color: connected.recentActivities < 2 ? "var(--red)" : undefined }}>{connected.recentActivities}</div>
        </div>
        {connected.meetings.length > 0 && (
          <div>
            <div className="lbl">Meetings</div>
            {connected.meetings.map((m) => (
              <Link key={m.id} to={`/meetings/${m.id}`} style={{ display: "block", fontSize: 14, marginTop: 6 }}>
                {new Date(m.occurred_at).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })} · {m.subject ?? "Meeting"} · brief →
              </Link>
            ))}
          </div>
        )}
        {(connected.crmUpdates.length > 0 || connected.followUps.length > 0) && (
          <div>
            <div className="lbl">Waiting on {isOwner ? "you" : deal.owner_name.split(" ")[0]}</div>
            {connected.crmUpdates.length > 0 && <Link to="/today#crm-updates" style={{ display: "block", fontSize: 14, marginTop: 6 }}>{connected.crmUpdates.length} CRM update{connected.crmUpdates.length === 1 ? "" : "s"} to approve →</Link>}
            {connected.followUps.map((f) => <Link key={f.id} to={`/follow-ups/${f.id}`} style={{ display: "block", fontSize: 14, marginTop: 6 }}>Recap draft: {f.subject} →</Link>)}
          </div>
        )}
      </section>
      </>}
      <DealNow room={room.data} theirs={theirs} />

      <div className="dealcards">
          <div className="col">
            {theirs && !deal.is_closed && <IntentCard intent={room.data.intent} />}
            <DealPromises
              dealId={deal.id} isOwner={isOwner && !deal.is_closed}
              people={[...new Set(evidence.map((e) => e.speaker?.replace(/\s*\([^)]*\)$/, "")).filter((x): x is string => !!x && !/\bbuyer\b/i.test(x)))]}
            />
          </div>
          <div className="col">
          {!deal.is_closed && <BuyerConfirmCard dealId={deal.id} onAnswered={refresh} />}
          {!theirs && isOwner && <RepEntry dealId={deal.id} onSaved={refresh} />}
          {!theirs && <details className="card" style={{ padding: "12px 16px" }}>
            <summary className="note" style={{ cursor: "pointer" }}>Upload a transcript by hand</summary>
            <div style={{ marginTop: 10 }}><TranscriptUpload dealId={deal.id} onDone={refresh} calls={calls} /></div>
          </details>}</div>
      </div>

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
                  ? (room.data.fourVs.accountId ? <Link to={`/accounts/${room.data.fourVs.accountId}`}>Build the account plan to measure {name}</Link> : "Measured once this deal has an account in your CRM")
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

/** Our side of the deal: the sales stages, and how long it's been in this one. */
function StageBar({ room }: { room: Room }) {
  const { deal, ours } = room, at = ours.stages.findIndex((s) => s.key === deal.stage);
  return (
    <section className="card" aria-label="Our sales stages">
      <div className="card-head"><h2>{deal.is_closed ? (deal.is_won ? "Closed won" : "Closed lost") : ours.stages[at]?.label ?? deal.stage.replace("_", " ")}</h2>{ours.daysInStage !== null && <span className="note">{ours.daysInStage} day{ours.daysInStage === 1 ? "" : "s"} in this stage</span>}</div>
      <ol className="stagebar">{ours.stages.map((s, i) => <li key={s.key} className={deal.is_won || i < at ? "past" : i === at ? "now" : undefined} aria-current={i === at ? "step" : undefined}>{s.label}</li>)}</ol>
    </section>
  );
}

/** The deal in one look: what the buyer agreed to, what's still open, and the one thing to do next. */
function DealNow({ room, theirs }: { room: Room; theirs: boolean }) {
  const { truth, evidence, deal } = room;
  const agreed = truth.questions.filter((q) => q.status === "verified");
  const open = openGaps(truth.questions.map((q) => ({ key: q.key as QuestionKey, status: q.status })));
  const next = open[0];
  const said = (key: string) => evidence.find((e) => e.question_key === key && e.status === "verified");
  const heard = next?.status === "claimed" ? evidence.find((e) => e.question_key === next.key && e.status === "claimed") : undefined;
  return (
    <section className="dealnow" aria-label="Where this deal is">
      <div className="card">
        <h2>What&rsquo;s agreed</h2>
        {agreed.length ? agreed.map((q) => { const e = said(q.key); return <div key={q.key} className="line"><b>{QUESTION_LABELS[q.key]}</b>{e && <span>&ldquo;{agreedPoint(e)}&rdquo;{e.speaker && <span className="note"> {e.speaker.replace(/\s*\([^)]*\)$/, "")}</span>}</span>}</div>; })
          : <div className="note">The buyer hasn&rsquo;t confirmed anything yet.</div>}
      </div>
      <div className="col">
      {!deal.is_closed && (
        <div className="card dark">
          <div className="lbl" style={{ color: "#7fa1c9" }}>Next step</div>
          {!next ? <div className="do">Every question is confirmed. Agree the signing date.</div> : heard ? (
            <><div className="do">Get the buyer to confirm: &ldquo;{heard.summary}&rdquo;</div><div className="why">You heard it, and only their word makes it count. Send it to them below.</div></>
          ) : (
            <><div className="do">Ask: &ldquo;{DEFAULT_ASKS[next.key]}&rdquo;</div><div className="why">{next.status === "at_risk" ? "What the buyer said goes against what we have on this." : `Nobody has told you the answer to "${QUESTION_LABELS[next.key]}" yet.`}</div></>
          )}
        </div>
      )}
      {!theirs && <div className="card">
        <h2>What&rsquo;s open</h2>
        {open.length ? <EvidenceActions deal={room.canAct ? { id: deal.id, name: deal.name } : null}>{open.map((q) => <div key={q.key}><div className="line flat"><span>{QUESTION_LABELS[q.key]}</span><StatusLabel id={`now:${q.key}`} status={q.status} /></div><EvidenceMenu id={`now:${q.key}`} about={aboutQuestion(room, q)} /></div>)}</EvidenceActions> : <div className="note">Nothing. The buyer has confirmed all eight.</div>}
      </div>}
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

const REVIEW: Record<string, string> = { holds: "Evidence holds", coach: "Let's talk about this one", move_call: "The call should move" };

/** The latest note from the weekly evidence review, so the rep sees what their manager decided. */
function LatestReview({ dealId }: { dealId: string }) {
  const q = useQuery({ queryKey: ["deal-reviews", dealId], queryFn: () => api<{ outcome: string; note: string | null; reviewer: string; week: string }[]>(`/deals/${dealId}/reviews`) });
  const r = q.data?.[0];
  if (!r) return null;
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div className="lbl">Weekly review · {r.reviewer} · week of {shortDate(r.week)}</div>
      <div style={{ fontWeight: 600 }}>{REVIEW[r.outcome] ?? r.outcome}</div>
      {r.note && <div style={{ fontSize: 14, lineHeight: 1.5 }}>&ldquo;{r.note}&rdquo;</div>}
    </section>
  );
}

function RepEntry({ dealId, onSaved }: { dealId: string; onSaved: () => void }) {
  const [questionKey, setQ] = useState("why_now");
  const [summary, setSummary] = useState("");
  const m = useMutation({
    mutationFn: () => api(`/deals/${dealId}/entries`, { method: "POST", body: JSON.stringify({ questionKey, summary }) }),
    onSuccess: () => { setSummary(""); onSaved(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(); };
  return (
    <form onSubmit={submit} className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <h2>Add what you know</h2>
      <div className="note">Saved as "To confirm" and counted at a quarter weight until a buyer confirms it.</div>
      <select value={questionKey} onChange={(e) => setQ(e.target.value)} aria-label="Question">
        {QUESTIONS.map((q) => <option key={q.key} value={q.key}>{q.label}</option>)}
      </select>
      <textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={3} aria-label="What you know" placeholder="e.g. They need to be live before the April peak season" />
      {m.error && <div className="error">{(m.error as Error).message}</div>}
      <button className="btn primary" disabled={summary.trim().length < 3 || m.isPending}>{m.isPending ? "Saving…" : "Save entry"}</button>
    </form>
  );
}

function TranscriptUpload({ dealId, onDone, calls }: { dealId: string; onDone: () => void; calls: Room["calls"] }) {
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState("zoom");
  const m = useMutation({
    mutationFn: async () => api<{ lines: number; buyerSpeakers: string[]; evidenceStored: number | null; readBack: string[] }>(`/deals/${dealId}/calls`, {
      method: "POST",
      body: JSON.stringify({ source, title: file!.name.replace(/\.vtt$/i, ""), occurredAt: new Date(file!.lastModified).toISOString(), vtt: await file!.text() }),
    }),
    onSuccess: () => { setFile(null); onDone(); },
  });
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <h2>Call transcripts</h2>
      <div className="note">Upload a transcript file (.vtt) from Zoom, Teams or Meet. Selverity adds the buyer's words as evidence.</div>
      <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source"><option value="zoom">Zoom</option><option value="teams">Teams</option><option value="meet">Google Meet</option></select>
      <label className="btn" style={{ justifyContent: "center", borderStyle: "dashed", padding: 16 }}>
        <Icon name="upload" />{file ? file.name : "Choose a .vtt file"}
        <input type="file" accept=".vtt,text/vtt" onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={{ position: "absolute", opacity: 0, width: 1, height: 1 }} />
      </label>
      {m.data && <div className="success">Read {m.data.lines} lines. {m.data.evidenceStored === null ? "AI extraction is off on this server." : `${m.data.evidenceStored} pieces of evidence added.`}{m.data.readBack.length > 0 && ` The buyer agreed to ${m.data.readBack.length} thing${m.data.readBack.length === 1 ? "" : "s"} you read back.`}</div>}
      {m.error && <div className="error">{(m.error as Error).message}</div>}
      <button className="btn primary" disabled={!file || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Reading…" : "Upload transcript"}</button>
      {calls.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
          {calls.map((c) => <div key={c.id} className="note" style={{ display: "flex", justifyContent: "space-between" }}><span>{c.title}</span><span>{shortDate(c.occurred_at)}</span></div>)}
        </div>
      )}
    </section>
  );
}

/** Opens the deal's proposal, drafting it the first time. */
function ProposalChip({ dealId }: { dealId: string }) {
  const nav = useNavigate();
  const m = useMutation({ mutationFn: () => api<{ id: string }>(`/deals/${dealId}/proposal`, { method: "POST" }), onSuccess: (r) => nav(`/proposals/${r.id}`) });
  return <button className="chip" style={{ cursor: "pointer", fontFamily: "inherit" }} disabled={m.isPending} onClick={() => m.mutate()}><Icon name="proposals" size={14} />Proposal</button>;
}
