import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api, ApiError, money, ROLE_LABELS, SOURCE_LABELS, type AccountPlan, type Capability, type PlanRole, type PlanSource,
  type MovesData, type PlanStep, type Stakeholder, type ValueItem, type ProposalContent, type SectionStatus, PROPOSAL_SECTIONS,
} from "../api";
import { AccountMoves, PersonalityBar } from "../components/AccountMoves";
import { CustomFields } from "../components/CustomFields";
import { MotionBar, WhiteSpaceTab, type Build } from "../components/PlanBuilder";
import { Icon, Pill, ScoreRing, Skeleton, shortDate } from "../components/ui";

/** Each part of the record, by the name in its address. The last five have a checklist of what good looks like. */
const SECTIONS = [["white-space", "White space"], ["answers", "Questions and answers"], ["company", "Company"], ["people", "People"], ["vision", "Vision"], ["value", "Value"], ["steps", "Steps and dates"]] as const;
const ROLES = Object.keys(ROLE_LABELS) as PlanRole[];
const SOURCES = Object.keys(SOURCE_LABELS) as PlanSource[];

/** Everything behind the guided plan: the full record, for when someone wants to check or change a part of it. */
export function AccountDetails() {
  const { id } = useParams();
  const qc = useQueryClient();
  const key = ["plan", id];
  const q = useQuery({ queryKey: key, queryFn: () => api<AccountPlan>(`/accounts/${id}/plan`) });
  const build = useQuery({ queryKey: ["build", id], queryFn: () => api<Build>(`/accounts/${id}/build`) });
  const guide = useQuery({ queryKey: ["guide", id], queryFn: () => api<{ canSetWebsite: boolean }>(`/accounts/${id}/guide`) });
  const [params, setParams] = useSearchParams();
  const step = Math.max(0, SECTIONS.findIndex(([k]) => k === (params.get("section") ?? (params.get("move") ? "answers" : ""))));
  const refresh = () => { for (const k of [key, ["build", id], ["guide", id], ["cockpit", id], ["moves", id], ["proposal-content", id], ["accounts"], ["accounts-home"]]) void qc.invalidateQueries({ queryKey: k }); };
  const saveBuild = (path: string, method: string, body?: unknown) => api(`/accounts/${id}/build${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => { refresh(); return r; });
  const save = (path: string, method: string, body?: unknown) =>
    api<AccountPlan>(`/accounts/${id}/plan${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) })
      .then((p) => { qc.setQueryData(key, p); for (const k of [["accounts"], ["accounts-home"], ["guide", id], ["cockpit", id], ["build", id]]) void qc.invalidateQueries({ queryKey: k }); return p; });
  const create = useMutation({ mutationFn: () => save("", "POST") });
  const ready = useMutation({ mutationFn: () => save("/ready", "POST") });

  if (q.isLoading || build.isLoading) return <><Skeleton height={80} /><Skeleton height={400} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Account not found"}</div>;
  if (!build.data) return <div className="error">{(build.error as Error)?.message}</div>;
  const p = q.data, b = build.data, needsPlan = step > 1 && !p.plan;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb"><Link to="/accounts">Accounts</Link> / <Link to={`/accounts/${id}`}>{p.account.name}</Link> / Everything behind the plan</div>
          <h1>{p.account.name}: everything behind the plan</h1>
          <div className="meta">
            {p.plan && <span className="chip">{p.plan.status === "ready" ? <><Icon name="check" size={14} />Ready</> : "Draft"} · updated {shortDate(p.plan.updated_at)}</span>}
            {p.deals.filter((d) => !d.is_closed).map((d) => <Link key={d.id} to={`/deals/${d.id}`} className="chip">{d.name} · {money(d.amount)}</Link>)}
            <Link to={`/accounts/${id}/mutual-plan`} className="chip">Mutual plan</Link>
          </div>
        </div>
        <Link to={`/accounts/${id}/plan`} className="btn primary">Back to the plan</Link>
      </div>
      <div className="seg" role="tablist" aria-label="Parts of the plan" style={{ alignSelf: "flex-start", flexWrap: "wrap" }}>
        {SECTIONS.map(([k, label], i) => <button key={k} role="tab" aria-selected={step === i} onClick={() => setParams({ section: k }, { replace: true })}>{label}</button>)}
      </div>
      {step === 0 && <><MotionBar b={b} save={saveBuild} /><WhiteSpaceTab b={b} save={saveBuild} refresh={refresh} /></>}
      {step === 1 && <AccountMoves accountId={id!} />}
      {needsPlan && (
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" }}>
          <h2>Nothing here yet</h2><div className="note">Research on the plan fills this in. You can also start it empty and write it yourself.</div>
          <div className="evbtns"><button className="btn" onClick={() => create.mutate()} disabled={create.isPending || !b.canEdit}>Start it empty</button><Link className="btn" to={`/accounts/${id}`}>Go to the plan</Link></div>
          {create.error && <div className="error">{(create.error as Error).message}</div>}
        </section>
      )}
      {step === 2 && <Company id={id!} website={p.account.website ?? null} canSet={!!guide.data?.canSetWebsite} />}
      {step > 1 && p.plan && (
        <div className="row">
          <div className="col" style={{ flex: "999 1 600px", minWidth: 0 }}>
            <Guide step={step - 2} p={p} />
            {step === 2 && <SnapshotStep p={p} save={save} />}
            {step === 3 && <TeamStep p={p} save={save} />}
            {step === 4 && <VisionStep p={p} save={save} />}
            {step === 5 && <ValueStep p={p} save={save} />}
            {step === 6 && <StepsStep p={p} save={save} />}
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
          </aside>
        </div>
      )}
    </>
  );
}

/** The company's industry and website, and the fields this customer added. */
function Company({ id, website, canSet }: { id: string; website: string | null; canSet: boolean }) {
  const mv = useQuery({ queryKey: ["moves", id], queryFn: () => api<MovesData>(`/accounts/${id}/moves`) });
  return (
    <>
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <Website key={website} id={id} website={website} canSet={canSet} />
        {mv.data && <PersonalityBar data={mv.data} accountId={id} isLeader={mv.data.canSeeEngine} />}
      </section>
      <CustomFields concept="account" id={id} />
    </>
  );
}

/** The account's website. It decides whose email counts as the buyer's, so only a leader who isn't on the deal changes it. */
function Website({ id, website, canSet }: { id: string; website: string | null; canSet: boolean }) {
  const qc = useQueryClient();
  const [value, setValue] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api(`/accounts/${id}/website`, { method: "PUT", body: JSON.stringify({ website: value }) }),
    onSuccess: () => { setValue(null); void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "ask" && q.queryKey[0] !== "me" }); },
  });
  if (value === null) return <div className="note">{website ?? "No website yet"}{canSet && <> <button className="linkbtn" onClick={() => { save.reset(); setValue(website ?? ""); }}>{website ? "Change website" : "Add website"}</button></>}</div>;
  return (
    <form className="evact" style={{ maxWidth: 460 }} onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className="field">Website<input autoFocus maxLength={300} value={value} placeholder="ridgeline.com" onChange={(e) => setValue(e.target.value)} /></label>
      <p className="note">Only people with an email address at this website can confirm evidence for the buyer from now on. Open Buyer Confirm links sent to any other address are withdrawn. What's already confirmed stays.</p>
      {save.error && <div className="error" role="alert">{(save.error as Error).message}</div>}
      <div className="evbtns"><button className="btn primary" disabled={!value.trim() || value.trim() === website || save.isPending}>{save.isPending ? "Saving…" : "Save the website"}</button><button type="button" className="btn" onClick={() => setValue(null)}>Cancel</button></div>
    </form>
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
      <div style={{ flex: "1 1 260px", fontSize: 14, lineHeight: 1.55, color: "var(--accent-ink)", borderLeft: "3px solid var(--teal)", paddingLeft: 14, alignSelf: "center" }}>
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
      ) : <div className="note">No facts yet. Research on the plan fills this in.</div>}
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
              {s.source_url && <a className="note" style={{ textDecoration: "underline" }} href={s.source_url} target="_blank" rel="noreferrer">Where we found them</a>}
              {s.name && <a className="note" style={{ textDecoration: "underline" }} href={`https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${s.name} ${p.account.name}`)}`} target="_blank" rel="noreferrer">Find on LinkedIn</a>}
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
