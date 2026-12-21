import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api, ApiError, money, ROLE_LABELS, SOURCE_LABELS, type AccountPlan, type Capability, type PlanRole, type PlanSource,
  type PlanStep, type Stakeholder, type ValueItem, type ProposalContent, type SectionStatus, PROPOSAL_SECTIONS,
} from "../api";
import { Icon, Pill, ScoreRing, Skeleton, shortDate } from "../components/ui";

const STEPS = ["Snapshot", "Buying team", "Vision", "Value", "Plan of attack"] as const;
const ROLES = Object.keys(ROLE_LABELS) as PlanRole[];
const SOURCES = Object.keys(SOURCE_LABELS) as PlanSource[];

export function AccountPlanPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const key = ["plan", id];
  const q = useQuery({ queryKey: key, queryFn: () => api<AccountPlan>(`/accounts/${id}/plan`) });
  const [step, setStep] = useState(0);
  const [params, setParams] = useSearchParams();
  const research = useMutation({
    mutationFn: () => save("/research", "POST"),
    onSettled: () => { qc.invalidateQueries({ queryKey: ["proposal-content", id] }); if (params.get("research")) setParams({}, { replace: true }); },
  });
  useEffect(() => { if (params.get("research") && !research.isPending && !research.isSuccess && !research.isError) research.mutate(); }, [params]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (path: string, method: string, body?: unknown) =>
    api<AccountPlan>(`/accounts/${id}/plan${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) })
      .then((p) => { qc.setQueryData(key, p); for (const k of [["accounts"], ["accounts-overview"], ["cockpit", id]]) qc.invalidateQueries({ queryKey: k }); return p; });
  const create = useMutation({ mutationFn: () => save("", "POST") });
  const ready = useMutation({ mutationFn: () => save("/ready", "POST") });

  if (q.isLoading) return <><Skeleton height={80} /><Skeleton height={400} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Account not found"}</div>;
  const p = q.data;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb"><Link to="/accounts">Accounts</Link> / <Link to={`/accounts/${id}`}>{p.account.name}</Link> / Plan details</div>
          <h1>Account plan: {p.account.name}</h1>
          <div className="meta">
            {p.plan && <span className="chip">{p.plan.status === "ready" ? <><Icon name="check" size={14} />Ready</> : "Draft"} · updated {shortDate(p.plan.updated_at)}</span>}
            {p.deals.filter((d) => !d.is_closed).map((d) => <Link key={d.id} to={`/deals/${d.id}`} className="chip">{d.name} · {money(d.amount)}</Link>)}
          </div>
        </div>
      </div>

      {!p.plan ? (
        <div className="row">
          <section className="card" style={{ flex: "1 1 400px", display: "flex", flexDirection: "column", gap: 12 }}>
            <h2>No plan yet</h2>
            <div className="note">Start empty, or let Selverity draft it from this account's deal evidence and your research notes.</div>
            <button className="btn" onClick={() => create.mutate()} disabled={create.isPending}>Start an empty plan</button>
          </section>
          <ResearchCard name={p.account.name} website={p.account.website} research={research} accountId={id!} onDone={(d) => qc.setQueryData(key, d)} />
        </div>
      ) : (
        <div className="row">
          <div className="col" style={{ flex: "999 1 600px", minWidth: 0 }}>
            <div className="seg" role="tablist" aria-label="Plan steps" style={{ alignSelf: "flex-start", flexWrap: "wrap" }}>
              {STEPS.map((s, i) => <button key={s} role="tab" aria-selected={step === i} onClick={() => setStep(i)}>{i + 1} · {s}</button>)}
            </div>
            {research.isPending && <div className="card dark" style={{ display: "flex", gap: 12, alignItems: "center" }}><Icon name="spark" /><span>Researching {p.account.name} on the web and drafting the plan. This takes about a minute…</span></div>}
            {research.error && <div className="error">{(research.error as Error).message}</div>}
            <Guide step={step} p={p} />
            {step === 0 && <SnapshotStep p={p} save={save} />}
            {step === 1 && <TeamStep p={p} save={save} />}
            {step === 2 && <VisionStep p={p} save={save} />}
            {step === 3 && <ValueStep p={p} save={save} />}
            {step === 4 && <StepsStep p={p} save={save} />}
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <button className="btn" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</button>
              <button className="btn primary" disabled={step === STEPS.length - 1} onClick={() => setStep(step + 1)}>Next step</button>
            </div>
          </div>
          <aside className="col" style={{ flex: "1 1 320px", minWidth: 0 }}>
            <section className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="lbl">Plan readiness</div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}><span className="big">{p.readiness!.pct}%</span><span className="note">complete and sourced</span></div>
              <div className="bar"><div style={{ width: `${p.readiness!.pct}%`, background: "var(--accent)" }} /></div>
              {p.readiness!.gaps.length > 0
                ? <><b style={{ fontSize: 14 }}>{p.readiness!.gaps.length} gap{p.readiness!.gaps.length === 1 ? "" : "s"} before this plan can be marked ready</b>
                    {p.readiness!.gaps.map((g) => <div key={g} className="note" style={{ borderLeft: "3px solid var(--orange)", paddingLeft: 10, color: "var(--ink-2)" }}>{g}</div>)}</>
                : <div className="success">Every check passes.</div>}
              {p.plan.status === "ready" ? <div className="success">Marked ready. Any edit sends it back to draft.</div> : (
                <button className="btn primary" disabled={p.readiness!.gaps.length > 0 || ready.isPending} onClick={() => ready.mutate()}>Mark plan ready</button>
              )}
              {ready.error && <div className="error">{(ready.error as ApiError).message}</div>}
            </section>
            <div className="grid3" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <ScoreCard title="Value" score={p.value!.score} reasons={p.value!.reasons} />
              <ScoreCard title="Vision" score={p.vision!.score} reasons={p.vision!.reasons} />
            </div>
            <ProposalFeed accountId={id!} version={p.plan.updated_at} />
            <ResearchCard name={p.account.name} website={p.account.website} research={research} accountId={id!} onDone={(d) => qc.setQueryData(key, d)} compact researchedAt={p.plan.researched_at} />
          </aside>
        </div>
      )}
    </>
  );
}

function ScoreCard({ title, score, reasons }: { title: string; score: number; reasons: string[] }) {
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: 16 }}>
      <div className="lbl">{title}</div>
      <ScoreRing score={score} size={84} stroke={8} label={title} />
      <div className="note" style={{ textAlign: "center" }}>{reasons[0]}</div>
    </section>
  );
}

function ResearchCard({ name, website, research, accountId, onDone, compact, researchedAt }: {
  name: string; website: string | null; research: { mutate: () => void; isPending: boolean }; accountId: string;
  onDone: (p: AccountPlan) => void; compact?: boolean; researchedAt?: string | null;
}) {
  const [notes, setNotes] = useState("");
  const [showPaste, setShowPaste] = useState(false);
  const draft = useMutation({
    mutationFn: () => api<AccountPlan>(`/accounts/${accountId}/plan/draft`, { method: "POST", body: JSON.stringify({ researchNotes: notes }) }),
    onSuccess: (p) => { setNotes(""); onDone(p); },
  });
  return (
    <section className="card dark" style={{ flex: compact ? "0 0 auto" : "1 1 400px", display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="lbl" style={{ color: "#7fa1c9" }}>Research and draft</div>
      <div style={{ fontSize: 14, lineHeight: 1.5, color: "#cbd5e1" }}>
        Selverity researches {name}{website ? ` (${website})` : ""} on the web: annual reports, earnings calls, news, leadership and job posts. It combines that with your calls and emails and fills the empty sections, with a source link for every fact. Nothing you entered is overwritten.
      </div>
      {researchedAt && <div style={{ fontSize: 12, color: "#7fa1c9" }}>Last researched {shortDate(researchedAt)}</div>}
      <button className="btn light" onClick={() => research.mutate()} disabled={research.isPending}><Icon name="spark" />{research.isPending ? "Researching…" : researchedAt ? "Research again" : `Research ${name}`}</button>
      <button type="button" onClick={() => setShowPaste(!showPaste)} style={{ background: "none", border: 0, color: "#7fa1c9", fontSize: 13, textAlign: "left", padding: 0 }}>
        {showPaste ? "Hide" : "Or paste your own research (Sales Navigator, notes)"}
      </button>
      {showPaste && <>
        <textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Research notes"
          placeholder="Paste LinkedIn profiles, notes from a call, anything public…" style={{ background: "#163a60", color: "#fff", borderColor: "#2e5a8e" }} />
        <button className="btn" onClick={() => draft.mutate()} disabled={draft.isPending || !notes.trim()}>{draft.isPending ? "Drafting…" : "Draft from these notes"}</button>
      </>}
      {draft.error && <div className="error">{(draft.error as Error).message}</div>}
    </section>
  );
}

const STATUS_PILL: Record<SectionStatus, [string, string]> = { sourced: ["verified", "Sourced"], needs_buyer: ["claimed", "Needs buyer"], missing: ["missing", "Missing"] };

/** Shows the rep how this plan will feed the proposal, section by section. */
function ProposalFeed({ accountId, version }: { accountId: string; version: string }) {
  const q = useQuery({ queryKey: ["proposal-content", accountId, version], queryFn: () => api<ProposalContent>(`/accounts/${accountId}/proposal-content`) });
  if (!q.data) return null;
  const statuses = PROPOSAL_SECTIONS.map(([k, label]) => [label, (q.data[k] as { status: SectionStatus }).status] as const);
  const ready = statuses.filter(([, s]) => s === "sourced").length;
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="card-head" style={{ marginBottom: 0 }}><div className="lbl">Feeds your proposal</div><b style={{ fontSize: 14 }}>{ready} of {statuses.length} sourced</b></div>
      <div className="note">The proposal builder fills these sections from this plan.</div>
      {statuses.map(([label, st]) => (
        <div key={label} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13 }}>
          <span>{label}</span><Pill kind={STATUS_PILL[st][0]}>{STATUS_PILL[st][1]}</Pill>
        </div>
      ))}
    </section>
  );
}

/** What a strong version of each step includes, checked live against the plan. */
function Guide({ step, p }: { step: number; p: AccountPlan }) {
  const pl = p.plan!;
  const roles = (r: string) => p.stakeholders.some((s) => s.confirmed_role === r);
  const annual = p.valueItems.filter((v) => v.kind === "annual");
  const G: [string, [string, boolean][], string][] = [
    ["A strong snapshot includes", [
      ["Size and revenue", !!pl.annual_revenue], ["At least three sourced facts (strategy, changes, tools)", pl.snapshot.length >= 3], ["Your relationship history", !!pl.relationship_history?.trim()],
    ], "If you can't say what changed at this company in the last six months, you don't yet know why they would buy now."],
    ["A strong buying team includes", [
      ["An economic buyer", roles("economic_buyer")], ["A champion you've actually spoken with", p.stakeholders.some((s) => s.confirmed_role === "champion" && s.contacted)],
      ["Three or more people engaged", p.stakeholders.filter((s) => s.contacted).length >= 3], ["Every role confirmed", p.stakeholders.length > 0 && p.stakeholders.every((s) => s.confirmed_role)],
    ], "Single-threaded deals die. Aim for three people who would each say yes on their own."],
    ["A strong vision includes", [
      ["Their #1 priority, in their words, with a source", !!pl.priority_text && !!pl.priority_source && pl.priority_source !== "guess"],
      ["The current state, from discovery", !!pl.current_state?.trim()], ["The future state, in their words", !!pl.future_state?.trim() && !!pl.future_state_source && pl.future_state_source !== "guess"],
      ["Their required capabilities, and how we meet each", p.capabilities.length > 0 && p.capabilities.every((c) => c.coverage !== "unknown")],
    ], "Write the future state the way the buyer would explain it to their boss, not the way we'd pitch it."],
    ["A strong value case includes", [
      ["A value model with the math shown", annual.length > 0 && annual.every((v) => !!v.calculation)], ["Numbers the buyer has confirmed", annual.some((v) => v.buyer_confirmed)],
      ["Time to first value, confirmed", !!pl.ttv_days && pl.ttv_buyer_confirmed], ["Ongoing value after go-live", p.valueItems.some((v) => v.kind === "ongoing")],
    ], "A number the buyer hasn't said out loud is a guess. Get the economic buyer to repeat it."],
    ["A strong plan of attack includes", [
      ["Three or more committed steps", p.steps.filter((s) => s.committed).length >= 3], ["An owner on every step", p.steps.length > 0 && p.steps.every((s) => !!s.owner_name)],
      ["A date on every step", p.steps.length > 0 && p.steps.every((s) => !!s.due_date)],
    ], "Every step should have a buyer's name on it, not only yours. If they won't commit to a step, that tells you something."],
  ];
  const [title, checks, tip] = G[step]!;
  return (
    <section className="card" style={{ display: "flex", flexWrap: "wrap", gap: 20, background: "var(--accent-soft)", borderColor: "#d6e2f0" }}>
      <div style={{ flex: "1 1 280px", display: "flex", flexDirection: "column", gap: 8 }}>
        <div className="lbl" style={{ color: "var(--accent)" }}>{title}</div>
        {checks.map(([label, ok]) => (
          <div key={label} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14, color: ok ? "var(--green)" : "var(--ink-2)" }}>
            <Icon name={ok ? "check" : "dot"} size={16} />{label}
          </div>
        ))}
      </div>
      <div style={{ flex: "1 1 260px", fontSize: 14, lineHeight: 1.55, color: "var(--accent-ink)", borderLeft: "3px solid var(--accent-2)", paddingLeft: 14, alignSelf: "center" }}>
        <b>Leader tip.</b> {tip}
      </div>
    </section>
  );
}

type Save = (path: string, method: string, body?: unknown) => Promise<AccountPlan>;

/** Local copy of a section, reset whenever the saved plan changes. */
function useDraft<T>(value: T): [T, (v: T) => void, boolean] {
  const [state, setState] = useState(value);
  const json = JSON.stringify(value);
  useEffect(() => setState(value), [json]); // eslint-disable-line react-hooks/exhaustive-deps
  return [state, setState, JSON.stringify(state) !== json];
}

function Section({ title, hint, children, onSave, dirty, saving, error }: { title: string; hint: string; children: ReactNode; onSave: () => void; dirty: boolean; saving: boolean; error: unknown }) {
  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div><h2>{title}</h2><div className="note" style={{ marginTop: 4 }}>{hint}</div></div>
      {children}
      {error ? <div className="error">{(error as Error).message}</div> : null}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, alignItems: "center" }}>
        {dirty && <span className="note">Unsaved changes</span>}
        <button className="btn primary" disabled={!dirty || saving} onClick={onSave}>{saving ? "Saving…" : "Save"}</button>
      </div>
    </section>
  );
}

const field = { display: "flex", flexDirection: "column" as const, gap: 6, fontSize: 14, fontWeight: 600 };
const sourceNote = (ref: string | null) => ref ? <span className="note">Source: {ref.startsWith("evidence:") ? "linked buyer evidence" : ref}</span> : null;

function SnapshotStep({ p, save }: { p: AccountPlan; save: Save }) {
  const [d, set, dirty] = useDraft({ relationshipHistory: p.plan!.relationship_history ?? "", annualRevenue: p.plan!.annual_revenue ? String(Number(p.plan!.annual_revenue)) : "" });
  const m = useMutation({ mutationFn: () => save("", "PATCH", { relationshipHistory: d.relationshipHistory || null, annualRevenue: d.annualRevenue ? Number(d.annualRevenue.replace(/[^0-9.]/g, "")) : null }) });
  return (
    <Section title="Snapshot" hint="Facts about the company, each with its source." onSave={() => m.mutate()} dirty={dirty} saving={m.isPending} error={m.error}>
      {p.plan!.snapshot.length ? (
        <div style={{ display: "grid", gridTemplateColumns: "180px minmax(0,1fr) auto", gap: "10px 16px", fontSize: 14 }}>
          {p.plan!.snapshot.map((f, i) => <Fragment key={i}><span className="note">{f.label}</span><span>{f.value}</span>{f.url ? <a className="chip" style={{ fontSize: 11, padding: "2px 8px" }} href={f.url} target="_blank" rel="noreferrer">Source</a> : <span className="chip" style={{ fontSize: 11, padding: "2px 8px" }}>{f.source === "crm" ? "CRM" : "Research"}</span>}</Fragment>)}
        </div>
      ) : <div className="note">No facts yet. Use "Draft the plan" with research notes to fill this in.</div>}
      {p.plan!.research_sources.length > 0 && <details><summary className="note" style={{ cursor: "pointer" }}>{p.plan!.research_sources.length} web sources used</summary>
        <ol style={{ margin: "8px 0 0", paddingLeft: 20, fontSize: 13, lineHeight: 1.7 }}>{p.plan!.research_sources.map((src) => <li key={src.n}><a href={src.url} target="_blank" rel="noreferrer">{src.title}</a></li>)}</ol></details>}
      <label style={field}>Annual revenue ($)<input value={d.annualRevenue} onChange={(e) => set({ ...d, annualRevenue: e.target.value })} inputMode="numeric" placeholder="Used to sanity-check value claims" /></label>
      <label style={field}>Your relationship history (required)<textarea rows={3} value={d.relationshipHistory} onChange={(e) => set({ ...d, relationshipHistory: e.target.value })} placeholder="e.g. Pilot ran Jan–Feb with the Ops team" /></label>
    </Section>
  );
}

function TeamStep({ p, save }: { p: AccountPlan; save: Save }) {
  const [rows, set, dirty] = useDraft<Stakeholder[]>(p.stakeholders.map(({ id: _id, ...s }) => s));
  const m = useMutation({ mutationFn: () => save("/stakeholders", "PUT", rows.map((s) => ({ name: s.name, title: s.title, source: s.source, suggestedRole: s.suggested_role, confirmedRole: s.confirmed_role, visionConfirmed: s.vision_confirmed }))) });
  const upd = (i: number, patch: Partial<Stakeholder>) => set(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Section title="Buying team" hint="Selverity suggests a role from the evidence. You confirm it, or mark it Unknown. A champion or economic buyer nobody has spoken to is flagged." onSave={() => m.mutate()} dirty={dirty} saving={m.isPending} error={m.error}>
      {rows.map((s, i) => {
        const conflict = (s.confirmed_role === "champion" || s.confirmed_role === "economic_buyer") && !s.contacted;
        return (
          <div key={i} style={{ display: "grid", gridTemplateColumns: "minmax(0,1.2fr) minmax(0,1fr) 170px 150px 32px", gap: 10, alignItems: "center", paddingTop: 12, borderTop: "1px solid var(--line-soft)" }}>
            <input aria-label="Name" value={s.name} onChange={(e) => upd(i, { name: e.target.value })} placeholder="Name" />
            <input aria-label="Title" value={s.title ?? ""} onChange={(e) => upd(i, { title: e.target.value })} placeholder="Title" />
            <select aria-label="Confirmed role" value={s.confirmed_role ?? ""} onChange={(e) => upd(i, { confirmed_role: (e.target.value || null) as PlanRole | null })}>
              <option value="">{s.suggested_role ? `Suggested: ${ROLE_LABELS[s.suggested_role]}` : "Confirm a role…"}</option>
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </select>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}><input type="checkbox" checked={s.vision_confirmed} onChange={(e) => upd(i, { vision_confirmed: e.target.checked })} />Shares the vision</label>
            <button className="btn" style={{ padding: 6 }} aria-label={`Remove ${s.name}`} onClick={() => set(rows.filter((_, j) => j !== i))}>×</button>
            <div style={{ gridColumn: "1 / -1", display: "flex", gap: 8 }}>
              {s.contacted ? <Pill kind="verified">Spoken with</Pill> : <Pill kind="missing">No contact recorded</Pill>}
              {conflict && <span className="note" style={{ color: "var(--red)" }}>No calls or emails with {s.name || "this person"}. Mark Unknown until you've made contact.</span>}
            </div>
          </div>
        );
      })}
      <button className="btn" style={{ alignSelf: "flex-start" }} onClick={() => set([...rows, { name: "", title: null, source: "rep", suggested_role: null, confirmed_role: null, vision_confirmed: false }])}>+ Add person</button>
    </Section>
  );
}

function VisionStep({ p, save }: { p: AccountPlan; save: Save }) {
  const pl = p.plan!;
  const [d, set, dirty1] = useDraft({ priorityText: pl.priority_text ?? "", prioritySource: pl.priority_source ?? "", currentState: pl.current_state ?? "", currentStateSource: pl.current_state_source ?? "", futureState: pl.future_state ?? "", futureStateSource: pl.future_state_source ?? "" });
  const [caps, setCaps, dirty2] = useDraft<Capability[]>(p.capabilities.map(({ id: _id, ...c }) => c));
  const m = useMutation({
    mutationFn: async () => {
      await save("", "PATCH", { priorityText: d.priorityText || null, prioritySource: d.prioritySource || null, currentState: d.currentState || null, currentStateSource: d.currentStateSource || null, futureState: d.futureState || null, futureStateSource: d.futureStateSource || null });
      return save("/capabilities", "PUT", caps.map((c) => ({ capability: c.capability, coverage: c.coverage, sourceRef: c.source_ref })));
    },
  });
  const sourceSelect = (value: string, onChange: (v: string) => void, label: string) => (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Where did they say it?</option>{SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABELS[s]}</option>)}
    </select>
  );
  return (
    <Section title="Vision" hint="Does what we offer fully meet their future-state objective? Capture the gap in their words, and how much of what they need we actually deliver." onSave={() => m.mutate()} dirty={dirty1 || dirty2} saving={m.isPending} error={m.error}>
      <label style={field}>Their #1 priority, in their words<input value={d.priorityText} onChange={(e) => set({ ...d, priorityText: e.target.value })} /></label>
      {sourceSelect(d.prioritySource, (v) => set({ ...d, prioritySource: v }), "Priority source")}{sourceNote(pl.priority_source_ref)}
      {d.prioritySource === "guess" && <div className="note" style={{ background: "var(--amber-bg)", color: "var(--amber)", padding: "8px 10px", borderRadius: 8 }}>Saved as a guess. It counts for little until a buyer says it.</div>}
      <div className="grid3" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <label style={field}>Current state (today)<textarea rows={4} value={d.currentState} onChange={(e) => set({ ...d, currentState: e.target.value })} /></label>
        <label style={field}>Future state (their objective)<textarea rows={4} value={d.futureState} onChange={(e) => set({ ...d, futureState: e.target.value })} /></label>
      </div>
      <div className="grid3" style={{ gridTemplateColumns: "1fr 1fr" }}>
        {sourceSelect(d.currentStateSource, (v) => set({ ...d, currentStateSource: v }), "Current state source")}
        {sourceSelect(d.futureStateSource, (v) => set({ ...d, futureStateSource: v }), "Future state source")}
      </div>{sourceNote(pl.future_state_source_ref)}
      <div><b style={{ fontSize: 14 }}>Required capabilities</b><div className="note">What they need to reach the future state, and how fully we deliver each.</div></div>
      {caps.map((c, i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 170px 32px", gap: 10 }}>
          <input aria-label="Capability" value={c.capability} onChange={(e) => setCaps(caps.map((x, j) => (j === i ? { ...x, capability: e.target.value } : x)))} />
          <select aria-label="Coverage" value={c.coverage} onChange={(e) => setCaps(caps.map((x, j) => (j === i ? { ...x, coverage: e.target.value as Capability["coverage"] } : x)))}>
            <option value="full">We fully meet it</option><option value="partial">Partly</option><option value="none">We don't</option><option value="unknown">Not sure yet</option>
          </select>
          <button className="btn" style={{ padding: 6 }} aria-label="Remove capability" onClick={() => setCaps(caps.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <button className="btn" style={{ alignSelf: "flex-start" }} onClick={() => setCaps([...caps, { capability: "", coverage: "unknown", source_ref: null }])}>+ Add capability</button>
    </Section>
  );
}

function ValueStep({ p, save }: { p: AccountPlan; save: Save }) {
  const pl = p.plan!;
  const [items, setItems, dirty1] = useDraft<ValueItem[]>(p.valueItems.map(({ id: _id, ...v }) => v));
  const [ttv, setTtv, dirty2] = useDraft({ days: pl.ttv_days ? String(pl.ttv_days) : "", milestone: pl.ttv_milestone ?? "", confirmed: pl.ttv_buyer_confirmed });
  const m = useMutation({
    mutationFn: async () => {
      await save("", "PATCH", { ttvDays: ttv.days ? Number(ttv.days) : null, ttvMilestone: ttv.milestone || null, ttvBuyerConfirmed: ttv.confirmed });
      return save("/value-items", "PUT", items.map((v) => ({ kind: v.kind, label: v.label, amount: v.amount, calculation: v.calculation, sourceRef: v.source_ref, buyerConfirmed: v.buyer_confirmed })));
    },
  });
  const revenue = pl.annual_revenue ? Number(pl.annual_revenue) : null;
  const annual = items.filter((i) => i.kind === "annual").reduce((s, i) => s + i.amount, 0);
  const list = (kind: ValueItem["kind"]) => items.map((v, i) => ({ v, i })).filter(({ v }) => v.kind === kind).map(({ v, i }) => (
    <div key={i} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 130px minmax(0,1fr) 150px 32px", gap: 10, alignItems: "center" }}>
      <input aria-label="Value line" value={v.label} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} placeholder="e.g. Dispatcher time saved" />
      <input aria-label="Amount per year" inputMode="numeric" value={v.amount ? v.amount.toLocaleString("en-US") : ""} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value.replace(/[^0-9.]/g, "")) || 0 } : x)))} placeholder="$ / year" />
      <input aria-label="How it's calculated" value={v.calculation ?? ""} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, calculation: e.target.value } : x)))} placeholder="e.g. 40 hrs × 52 wks × $55" />
      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}><input type="checkbox" checked={v.buyer_confirmed} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, buyer_confirmed: e.target.checked } : x)))} />Buyer confirmed</label>
      <button className="btn" style={{ padding: 6 }} aria-label="Remove line" onClick={() => setItems(items.filter((_, j) => j !== i))}>×</button>
    </div>
  ));
  const add = (kind: ValueItem["kind"]) => setItems([...items, { kind, label: "", amount: 0, calculation: null, source_ref: null, buyer_confirmed: false }]);
  return (
    <Section title="Value" hint="Value to the client, built with value engineering; time to value; and ongoing value. Unconfirmed lines count at a quarter weight." onSave={() => m.mutate()} dirty={dirty1 || dirty2} saving={m.isPending} error={m.error}>
      <div><b style={{ fontSize: 14 }}>Value model (per year)</b><div className="note">Show the arithmetic. Total: <b>{money(annual)}</b>{revenue ? ` · ${((annual / revenue) * 100).toFixed(2)}% of their revenue` : ""}</div></div>
      {list("annual")}
      <button className="btn" style={{ alignSelf: "flex-start" }} onClick={() => add("annual")}>+ Add value line</button>
      {revenue && annual > revenue * 0.02 && <div className="error">{money(annual)} a year is over 2% of their revenue. Check it, or attach the buyer's source.</div>}
      <div><b style={{ fontSize: 14 }}>Time to value</b><div className="note">When do they see the first measurable result?</div></div>
      <div style={{ display: "grid", gridTemplateColumns: "130px minmax(0,1fr) 150px", gap: 10, alignItems: "center" }}>
        <input aria-label="Days to first value" inputMode="numeric" value={ttv.days} onChange={(e) => setTtv({ ...ttv, days: e.target.value.replace(/[^0-9]/g, "") })} placeholder="Days" />
        <input aria-label="First value milestone" value={ttv.milestone} onChange={(e) => setTtv({ ...ttv, milestone: e.target.value })} placeholder="e.g. 2 depots live and routing automatically" />
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}><input type="checkbox" checked={ttv.confirmed} onChange={(e) => setTtv({ ...ttv, confirmed: e.target.checked })} />Buyer confirmed</label>
      </div>
      <div><b style={{ fontSize: 14 }}>Ongoing value</b><div className="note">Benefits that keep coming after go-live, and where they could expand.</div></div>
      {list("ongoing")}
      <button className="btn" style={{ alignSelf: "flex-start" }} onClick={() => add("ongoing")}>+ Add ongoing value</button>
    </Section>
  );
}

function StepsStep({ p, save }: { p: AccountPlan; save: Save }) {
  const [rows, set, dirty] = useDraft<PlanStep[]>(p.steps.map(({ id: _id, ...s }) => ({ ...s, due_date: s.due_date?.slice(0, 10) ?? null })));
  const m = useMutation({ mutationFn: () => save("/steps", "PUT", rows.map((s) => ({ text: s.text, ownerName: s.owner_name, dueDate: s.due_date || null, committed: s.committed }))) });
  const upd = (i: number, patch: Partial<PlanStep>) => set(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Section title="Plan of attack" hint="Concrete steps with owners and dates. Commit to at least three." onSave={() => m.mutate()} dirty={dirty} saving={m.isPending} error={m.error}>
      {rows.map((s, i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: "24px minmax(0,1fr) 160px 150px 32px", gap: 10, alignItems: "center" }}>
          <input type="checkbox" aria-label="Committed" checked={s.committed} onChange={(e) => upd(i, { committed: e.target.checked })} style={{ width: 18, height: 18 }} />
          <input aria-label="Step" value={s.text} onChange={(e) => upd(i, { text: e.target.value })} />
          <input aria-label="Owner" value={s.owner_name ?? ""} onChange={(e) => upd(i, { owner_name: e.target.value })} placeholder="Owner" />
          <input aria-label="Due date" type="date" value={s.due_date ?? ""} onChange={(e) => upd(i, { due_date: e.target.value })} />
          <button className="btn" style={{ padding: 6 }} aria-label="Remove step" onClick={() => set(rows.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <button className="btn" style={{ alignSelf: "flex-start" }} onClick={() => set([...rows, { text: "", owner_name: null, due_date: null, committed: false }])}>+ Add step</button>
    </Section>
  );
}
