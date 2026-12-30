import { ASK_ACTIONS, askAction, checkActionValue, chooseTargets, fillAction, LEADER_ROLES, MODULES, isEnabled,
  type ActionField, type ActionTarget, type ActionValue, type AskActionDef, type AskActionKey } from "@verity/core";
import type { Db } from "@verity/db";
import { weekStart } from "./momentum.js";
import { loadOntologyWithJourney } from "./ontology.js";
import { canStartDeal } from "./routes/crmChoices.js";
import { loadModuleSettings } from "./routes/modules.js";
import { movesFor, personalityFor } from "./routes/personality.js";
import { todayFor } from "./routes/today.js";

/** What a prompt is about: only records the person can see ever get in here. */
export interface Scope { dealId: string | null; accountId: string | null; /** The prompt named it, rather than carrying on from the last answer. */ named: boolean; name: string | null }
export interface Env { db: Db; userId: string; role: string; at: Date; tz: string; scope: Scope }
type Values = Record<string, ActionValue>;
interface Save { env: Env; targets: ActionTarget[]; t: ActionTarget; /** Only what the person changed or filled in. */ v: Values; /** The same, over what's saved now. */ all: Record<string, ActionValue | null | undefined> }
interface Req { method: "POST" | "PUT" | "PATCH"; url: string; body?: unknown }
interface Handler {
  targets?: (e: Env) => Promise<ActionTarget[]>;
  fields?: (e: Env) => Promise<ActionField[]>;
  request: (s: Save) => Req | Promise<Req>;
  /** What to say once it's saved, given the route's reply. */
  saved: (s: Save, body?: any) => string;
  /** Links to show after saving, from the route's reply. */
  link?: (body: any, s: Save) => { label: string; url: string; copy?: boolean } | null;
}

const post = (url: string, body: unknown = {}): Req => ({ method: "POST", url, body });
const put = (url: string, body: unknown): Req => ({ method: "PUT", url, body });
const patch = (url: string, body: unknown): Req => ({ method: "PATCH", url, body });
const money = (n: number | string) => "$" + Math.round(Number(n)).toLocaleString("en-US");
const nice = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const yes = (v: unknown) => v === "yes";
const yn = (b: boolean) => (b ? "yes" : "no");
const list = (xs: string[]) => (xs.length < 3 ? xs.join(" and ") : `${xs.length} items`);
/** The person's own choice for a field, as the card reads it. */
const label = (key: AskActionKey, field: string, v: unknown) => (ASK_ACTIONS[key] as AskActionDef).fields.find((f) => f.key === field)?.options?.find(([k]) => k === v)?.[1] ?? String(v ?? "");

// One row per record: id, label and detail are shown; "was" holds what's saved now.
const rows = async (e: Env, sql: string, args: unknown[] = []) =>
  (await e.db.query<ActionTarget & { deal_id: string | null; account_id: string | null }>(sql, args)).rows.map(({ deal_id, account_id, ...r }) => ({ ...r, dealId: deal_id ?? null, accountId: account_id ?? null }) as ActionTarget);

/** The same test the account routes use: the owner, the account's team, or a leader. */
const CAN_EDIT = `(a.owner_id = app_user_id() OR EXISTS (SELECT 1 FROM account_team t WHERE t.account_id = a.id AND t.user_id = app_user_id()) OR app_user_role() IN ('manager','vp','cro','cco','revops','admin'))`;
const ON_DEAL = `(d.owner_id = app_user_id() OR EXISTS (SELECT 1 FROM deal_team m WHERE m.deal_id = d.id AND m.user_id = app_user_id()))`;
const accounts = (where: string) => (e: Env) => rows(e, `SELECT a.id, a.name AS label, NULL AS detail, NULL::uuid AS deal_id, a.id AS account_id FROM accounts a WHERE ${where} ORDER BY a.name LIMIT 500`);
const editable = accounts(CAN_EDIT);
const mine = accounts("a.owner_id = app_user_id()");
const planned = accounts("EXISTS (SELECT 1 FROM account_plans p WHERE p.account_id = a.id)");
const myDeals = (where = "true") => (e: Env) => rows(e, `SELECT d.id, d.name AS label, NULL AS detail, d.id AS deal_id, d.account_id FROM deals d WHERE d.owner_id = app_user_id() AND NOT d.is_closed AND ${where} ORDER BY d.amount DESC LIMIT 300`);
const crmWaiting = async (e: Env) => (await e.db.query<{ id: string; field: string; current_value: string | null; proposed_value: string; quote: string; speaker: string | null; name: string; deal_id: string; account_id: string | null }>(
  `SELECT p.id, p.field, p.current_value, p.proposed_value, p.quote, p.speaker, d.name, d.id AS deal_id, d.account_id FROM crm_update_proposals p JOIN deals d ON d.id = p.deal_id
   WHERE p.status = 'pending' AND d.owner_id = app_user_id() ORDER BY d.amount DESC, p.created_at LIMIT 100`)).rows.map((r): ActionTarget => {
  const show = (v: string | null) => (v === null || v === "" ? "not set" : r.field === "amount" ? money(v) : r.field === "stage" ? nice(v) : v);
  return { id: r.id, label: `${r.name}: ${nice(r.field).toLowerCase()} from ${show(r.current_value)} to ${show(r.proposed_value)}`, detail: r.quote ? `${r.speaker ?? "Buyer"}: "${r.quote}"` : null, dealId: r.deal_id, accountId: r.account_id };
});
const plays = (e: Env) => rows(e, `SELECT p.id, a.name || ': ' || p.play_label AS label, concat_ws(', ', nullif(p.contact_name, ''), p.status) AS detail, NULL::uuid AS deal_id, p.account_id,
    jsonb_build_object('subject', p.subject, 'body', p.body, 'contactName', p.contact_name, 'contactEmail', p.contact_email) AS was
  FROM signal_plays p JOIN accounts a ON a.id = p.account_id WHERE p.user_id = app_user_id() AND p.status NOT IN ('booked', 'skipped') ORDER BY p.created_at DESC LIMIT 100`);
const asks = (statuses: string[]) => (e: Env) => rows(e, `SELECT k.id, CASE WHEN k.answer_text IS NULL THEN a.name || ': ' || k.ask_text ELSE coalesce(k.answer_from, 'Buyer') || ' at ' || a.name || ': "' || k.answer_text || '"' END AS label,
    CASE WHEN k.answer_text IS NULL THEN 'Asked ' || coalesce(k.person_name, 'them') ELSE 'You asked: ' || k.ask_text END AS detail, k.deal_id, k.account_id
  FROM account_asks k JOIN accounts a ON a.id = k.account_id WHERE k.status = ANY($1) AND ${CAN_EDIT} ORDER BY k.asked_at DESC LIMIT 100`, [statuses]);
const proposals = (where: string) => (e: Env) => rows(e, `SELECT p.id, d.name AS label, u.name AS detail, d.id AS deal_id, d.account_id,
    jsonb_build_object('title', p.title, 'initialAmount', p.initial_amount, 'phased', CASE WHEN p.phased THEN 'yes' ELSE 'no' END, 'povPrice', p.pov_price, 'povDays', p.pov_days, 'povScope', p.pov_scope, 'basis', p.forecast_basis) AS was
  FROM proposals p JOIN deals d ON d.id = p.deal_id JOIN users u ON u.id = d.owner_id WHERE ${where} ORDER BY d.amount DESC LIMIT 200`);
const myProposals = proposals("d.owner_id = app_user_id()");
const quoteLines = (e: Env) => rows(e, `SELECT l.id, d.name || ': ' || l.product AS label, NULL AS detail, d.id AS deal_id, d.account_id, jsonb_build_object('qty', l.qty, 'listPrice', l.list_price, 'discountPct', l.discount_pct) AS was
  FROM proposal_lines l JOIN proposals p ON p.id = l.proposal_id JOIN deals d ON d.id = p.deal_id WHERE d.owner_id = app_user_id() ORDER BY d.amount DESC, l.position LIMIT 300`);
const customers = (e: Env) => rows(e, `SELECT c.account_id AS id, a.name AS label, NULL AS detail, NULL::uuid AS deal_id, c.account_id, jsonb_build_object('stage', c.renewal_stage, 'owner', c.expansion_owner) AS was
  FROM customer_profiles c JOIN accounts a ON a.id = c.account_id ORDER BY a.name LIMIT 500`);

/** A plan's lists are saved whole, so each change starts from the list as it is at the moment of saving. */
const PLAN_LISTS = {
  stakeholders: { table: "plan_stakeholders", order: "name", body: (r: any) => ({ name: r.name, title: r.title, source: r.source, suggestedRole: r.suggested_role, confirmedRole: r.confirmed_role, visionConfirmed: r.vision_confirmed }) },
  "value-items": { table: "plan_value_items", order: "kind, amount DESC", body: (r: any) => ({ kind: r.kind, label: r.label, amount: Number(r.amount), calculation: r.calculation, sourceRef: r.source_ref, buyerConfirmed: r.buyer_confirmed }) },
  capabilities: { table: "plan_capabilities", order: "capability", body: (r: any) => ({ capability: r.capability, coverage: r.coverage, sourceRef: r.source_ref }) },
  steps: { table: "plan_steps", order: "position", body: (r: any) => ({ text: r.text, ownerName: r.owner_name, dueDate: r.due, committed: r.committed }) },
} as const;
type PlanList = keyof typeof PLAN_LISTS;
async function planList(db: Db, accountId: string, which: PlanList, change: (rows: { id: string; body: any }[]) => unknown[]): Promise<Req> {
  const l = PLAN_LISTS[which];
  const now = (await db.query(`SELECT x.*${which === "steps" ? ", x.due_date::text AS due" : ""} FROM ${l.table} x JOIN account_plans p ON p.id = x.plan_id WHERE p.account_id = $1 ORDER BY x.${l.order}`, [accountId])).rows;
  return put(`/accounts/${accountId}/plan/${which}`, change(now.map((r) => ({ id: r.id, body: l.body(r) }))));
}
const planAdd = (which: PlanList, row: (v: Values) => object) => (s: Save) => planList(s.env.db, s.t.accountId!, which, (r) => [...r.map((x) => x.body), row(s.v)]);
const planChange = (which: PlanList, change: (v: Values) => object) => (s: Save) => planList(s.env.db, s.t.accountId!, which, (r) => r.map((x) => (x.id === s.t.id ? { ...x.body, ...change(s.v) } : x.body)));
const planItems = (table: string, labelSql: string, was = "'{}'::jsonb") => (e: Env) => rows(e, `SELECT x.id, a.name || ': ' || ${labelSql} AS label, NULL AS detail, NULL::uuid AS deal_id, a.id AS account_id, ${was} AS was
  FROM ${table} x JOIN account_plans p ON p.id = x.plan_id JOIN accounts a ON a.id = p.account_id ORDER BY a.name LIMIT 1000`);

/** A quote is saved whole too. */
async function quote(db: Db, lineOrProposal: { line: string } | { proposal: string }, change: (rows: { id: string; body: any }[]) => unknown[]): Promise<Req> {
  const pid = "proposal" in lineOrProposal ? lineOrProposal.proposal : (await db.query<{ proposal_id: string }>("SELECT proposal_id FROM proposal_lines WHERE id = $1", [lineOrProposal.line])).rows[0]!.proposal_id;
  const now = (await db.query("SELECT id, product, unit, qty, list_price, discount_pct, recurring FROM proposal_lines WHERE proposal_id = $1 ORDER BY position", [pid])).rows;
  return put(`/proposals/${pid}/lines`, change(now.map((r) => ({ id: r.id, body: { product: r.product, unit: r.unit, qty: Number(r.qty), listPrice: Number(r.list_price), discountPct: Number(r.discount_pct), recurring: r.recurring } }))));
}

const people = async (e: Env) => (await e.db.query<{ id: string; name: string; role: string; manager_id: string | null; active: boolean; vibe_access: boolean }>(
  "SELECT id, name, role, manager_id, active, vibe_access FROM users WHERE NOT is_system ORDER BY name")).rows;
async function withManagers(e: Env, key: "user_edit" | "user_add"): Promise<ActionField[]> {
  const bosses = (await people(e)).filter((p) => p.active && (LEADER_ROLES as string[]).includes(p.role));
  return ASK_ACTIONS[key].fields.map((f) => (f.key === "managerId" ? { ...f, options: bosses.map((b) => [b.id, b.name, new RegExp(`\\b(?:manager|reports? to|under)\\b.*\\b${b.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")]) } : f));
}

const HANDLERS: Record<AskActionKey, Handler> = {
  approve_crm: { targets: crmWaiting, request: ({ targets }) => post("/crm-updates/approve", { ids: targets.map((t) => t.id) }), saved: ({ targets }) => `Approved ${list(targets.map((t) => t.label))}. Your CRM is updated next.` },
  reject_crm: { targets: crmWaiting, request: ({ targets }) => post("/crm-updates/reject", { ids: targets.map((t) => t.id) }), saved: ({ targets }) => `Rejected ${list(targets.map((t) => t.label))}. Nothing changed on the deal.` },
  move_outcome: {
    targets: async (e) => { const t = await todayFor(e.db, e.userId, e.at, e.tz); return [...t.actions, ...t.alsoToday].filter((a) => !a.done).map((a) => ({ id: `${a.kind}|${a.dealId ?? ""}|${a.questionKey ?? ""}|${a.worth ?? 0}`, label: a.title, detail: a.context, dealId: a.dealId })); },
    request: ({ t, v }) => { const [actionKind, dealId, questionKey, worth] = t.id.split("|"); return post("/moves/outcome", { actionKind, dealId: dealId || null, questionKey: questionKey || null, worth: Number(worth), outcome: v.outcome, note: v.note }); },
    saved: ({ t, v }) => `Saved: ${t.label} (${label("move_outcome", "outcome", v.outcome).toLowerCase()})`,
  },
  debrief: {
    targets: (e) => rows(e, `SELECT a.id, coalesce(a.subject, 'Meeting') AS label, to_char(a.occurred_at, 'Mon FMDD') AS detail, a.deal_id, d.account_id FROM activities a LEFT JOIN deals d ON d.id = a.deal_id
      WHERE a.kind = 'meeting' AND a.owner_id = app_user_id() AND a.occurred_at <= $1 AND a.occurred_at > $1::timestamptz - interval '14 days' AND NOT EXISTS (SELECT 1 FROM meeting_debriefs m WHERE m.activity_id = a.id) ORDER BY a.occurred_at DESC`, [e.at]),
    request: ({ t, v }) => post(`/meetings/${t.id}/debrief`, { outcome: v.outcome, note: v.note }), saved: ({ t }) => `Saved the debrief for ${t.label}`,
  },
  recap: {
    targets: (e) => rows(e, `SELECT f.id, d.name || ': ' || f.subject AS label, f.meeting_title AS detail, f.deal_id, d.account_id, jsonb_build_object('status', f.status, 'subject', f.subject, 'body', f.body) AS was
      FROM follow_ups f JOIN deals d ON d.id = f.deal_id WHERE d.owner_id = app_user_id() AND f.status = 'draft' ORDER BY f.created_at DESC LIMIT 50`),
    request: ({ t, v }) => patch(`/follow-ups/${t.id}`, v), saved: ({ t, v }) => (v.status === "sent" ? `Marked as sent: ${t.label}` : v.status === "dismissed" ? `Dismissed: ${t.label}` : `Saved the draft for ${t.label}`),
  },
  alerts_read: { request: () => post("/moments/read"), saved: () => "All alerts are marked read" },
  alerts: {
    targets: async (e) => { const p = (await e.db.query("SELECT * FROM notification_prefs WHERE user_id = app_user_id()")).rows[0];
      return [{ id: "me", label: "Your notifications", was: { live: yn(p?.live ?? true), digest: yn(p?.digest ?? true), digestHour: p?.digest_hour ?? 7, email: yn(p?.email ?? false) } }]; },
    request: async ({ env, all }) => { const p = (await env.db.query("SELECT time_zone FROM notification_prefs WHERE user_id = app_user_id()")).rows[0];
      return put("/me/notifications", { live: yes(all.live), digest: yes(all.digest), digestHour: all.digestHour, email: yes(all.email), timeZone: p?.time_zone ?? env.tz }); },
    saved: ({ v }) => `Saved: ${Object.keys(v).map((k) => `${ASK_ACTIONS.alerts.fields.find((f) => f.key === k)!.label.toLowerCase()} ${label("alerts", k, v[k]).toLowerCase()}`).join(", ")}`,
  },

  count_answer: { targets: asks(["answered"]), request: ({ t }) => post(`/asks/${t.id}/verify`), saved: ({ t }, body) => body?.toConfirm ? `Saved as "To confirm": ${t.label}. Selverity has no email or call with these words, so ask ${body.toConfirm.from} to confirm them.` : `Confirmed, in the buyer's own words. ${t.label}`,
    link: (body) => body?.toConfirm?.dealId ? { label: "Ask them to confirm it", url: `/deals/${body.toConfirm.dealId}` } : null },
  ask_answer: { targets: asks(["asked", "reopened"]), request: ({ t, v }) => post(`/asks/${t.id}/answer`, v), saved: ({ v }) => `Saved ${v.from}'s reply. Type "confirm the answer" to check it against their emails and calls.` },
  ask_reopen: { targets: asks(["answered", "verified"]), request: ({ t }) => post(`/asks/${t.id}/reopen`), saved: ({ t }) => `Reopened: ${t.label}` },
  ask_send: {
    targets: async (e) => ((await movesFor(e.db, e.scope.accountId!, e.at))?.moves ?? []).filter((m: any) => m.state === "not").map((m: any): ActionTarget => ({ id: m.key, label: m.title, detail: m.ask, accountId: e.scope.accountId, was: { channel: m.channel, personName: m.person, askText: m.ask } })),
    request: ({ t, all }) => post(`/accounts/${t.accountId}/asks`, { moveKey: t.id, personName: all.personName ?? null, channel: all.channel, askText: all.askText }),
    saved: ({ all }) => `Recorded what you're asking ${all.personName ?? "them"}. Tell me their reply when it comes.`,
  },
  confirm_withdraw: {
    targets: (e) => rows(e, `SELECT r.id, d.name || ': link for ' || r.buyer_name AS label, to_char(r.created_at, 'Mon FMDD') AS detail, d.id AS deal_id, d.account_id FROM confirm_requests r JOIN deals d ON d.id = r.deal_id
      WHERE r.created_by = app_user_id() AND r.completed_at IS NULL AND r.expires_at > now() ORDER BY r.created_at DESC`),
    request: ({ t }) => post(`/confirm/${t.id}/withdraw`), saved: ({ t }) => `Withdrawn. ${t.label} no longer opens.`,
  },

  play_start: {
    targets: async (e) => [
      ...(await rows(e, `SELECT 's:' || a.id || ':' || s.id AS id, a.name || ': ' || s.headline AS label, 'Signal' AS detail, NULL::uuid AS deal_id, a.id AS account_id FROM account_signals s JOIN accounts a ON a.id = s.account_id
        WHERE a.owner_id = app_user_id() AND NOT EXISTS (SELECT 1 FROM signal_plays p WHERE p.signal_id = s.id AND p.user_id = app_user_id()) ORDER BY s.occurred_at DESC LIMIT 60`)),
      ...(await mine(e)).map((a) => ({ ...a, id: `a:${a.id}`, detail: "No signal" }))],
    request: ({ t }) => { const [, accountId, signalId] = t.id.split(":"); return post("/plays", { accountId, signalId: signalId ?? null }); },
    saved: ({ t }) => `Started the play for ${t.label}. Type "edit the play" to change its message.`,
  },
  play_status: { targets: plays, request: ({ t, v }) => post(`/plays/${t.id}/status`, { status: v.status }), saved: ({ t, v }) => `Saved: ${t.label}, ${label("play_status", "status", v.status).toLowerCase()}` },
  play_edit: { targets: plays, request: ({ t, v, all }) => patch(`/plays/${t.id}`, "contactName" in v ? { ...v, contactTitle: null, contactEmail: "contactEmail" in v ? v.contactEmail : null } : "contactEmail" in v ? { ...v, contactEmail: all.contactEmail } : v), saved: ({ t }) => `Saved the play for ${t.label}` },
  play_rewrite: { targets: plays, request: ({ t, v }) => post(`/plays/${t.id}/rewrite`, { instruction: v.instruction ?? null }), saved: ({ t }) => `Claude rewrote the message for ${t.label}. Type "edit the play" to read or change it.` },
  outreach: { targets: mine, request: ({ t, v }) => post("/build-block/outcome", { accountId: t.id, outcome: v.outcome }), saved: ({ t, v }) => `Logged on ${t.label}: ${label("outreach", "outcome", v.outcome).toLowerCase()}` },

  account_add: { request: ({ v }) => post("/accounts", v), saved: ({ v }) => `Added ${v.name}`, link: (b) => ({ label: "Open the account", url: `/accounts/${b.id}` }) },
  account_website: { targets: (e) => rows(e, "SELECT a.id, a.name AS label, NULL AS detail, NULL::uuid AS deal_id, a.id AS account_id, jsonb_build_object('website', a.website) AS was FROM accounts a ORDER BY a.name LIMIT 500"),
    request: ({ t, all }) => put(`/accounts/${t.id}/website`, { website: all.website }), saved: ({ t }, b) => `The website for ${t.label} is now ${b?.website}${b?.withdrawn ? `. Open Buyer Confirm links withdrawn, because they went to another address: ${b.withdrawn}` : ""}` },
  plan_start: { targets: accounts(`${CAN_EDIT} AND NOT EXISTS (SELECT 1 FROM account_plans p WHERE p.account_id = a.id)`), request: ({ t }) => post(`/accounts/${t.id}/plan`), saved: ({ t }) => `Started the plan for ${t.label}` },
  person_role: { targets: planItems("plan_stakeholders", "x.name || coalesce(', ' || x.title, '')", "jsonb_build_object('confirmedRole', x.confirmed_role)"), request: planChange("stakeholders", (v) => ({ confirmedRole: v.confirmedRole })), saved: ({ t, v }) => `Saved ${t.label} as ${label("person_role", "confirmedRole", v.confirmedRole).toLowerCase()}` },
  person_add: { targets: planned, request: planAdd("stakeholders", (v) => ({ name: v.name, title: v.title ?? null, source: "rep", confirmedRole: v.confirmedRole ?? null })), saved: ({ t, v }) => `Added ${v.name} to ${t.label}` },
  value_edit: { targets: planItems("plan_value_items", "x.label", "jsonb_build_object('amount', x.amount, 'buyerConfirmed', CASE WHEN x.buyer_confirmed THEN 'yes' ELSE 'no' END)"),
    // A new number isn't the one the buyer agreed, unless the person says so again.
    request: planChange("value-items", (v) => ({ ...("amount" in v ? { amount: v.amount, buyerConfirmed: false } : {}), ...("buyerConfirmed" in v ? { buyerConfirmed: yes(v.buyerConfirmed) } : {}) })), saved: ({ t, v }) => `Saved ${t.label}${"amount" in v ? ` at ${money(v.amount!)}` : ""}` },
  value_add: { targets: planned, request: planAdd("value-items", (v) => ({ label: v.label, amount: v.amount, kind: v.kind, calculation: v.calculation ?? null })), saved: ({ t, v }) => `Added "${v.label}" at ${money(v.amount!)} to ${t.label}, still to be agreed by the buyer` },
  capability_edit: { targets: planItems("plan_capabilities", "x.capability", "jsonb_build_object('coverage', x.coverage)"), request: planChange("capabilities", (v) => ({ coverage: v.coverage })), saved: ({ t, v }) => `Saved ${t.label}: ${label("capability_edit", "coverage", v.coverage).toLowerCase()}` },
  capability_add: { targets: planned, request: planAdd("capabilities", (v) => ({ capability: v.capability, coverage: v.coverage ?? "unknown" })), saved: ({ t, v }) => `Added "${v.capability}" to ${t.label}` },
  step_add: { targets: planned, request: planAdd("steps", (v) => ({ text: v.text, ownerName: v.ownerName ?? null, dueDate: v.dueDate ?? null })), saved: ({ t, v }) => `Added "${v.text}" to the ${t.label} plan` },
  plan_remove: {
    targets: async (e) => (await Promise.all(([["stakeholders", "x.name", "Person"], ["value-items", "x.label", "Value item"], ["capabilities", "x.capability", "Need"], ["steps", "x.text", "Step"]] as const).map(async ([k, l, d]) =>
      (await planItems(PLAN_LISTS[k].table, l)(e)).map((t) => ({ ...t, id: `${k}|${t.id}`, detail: d, was: undefined }))))).flat(),
    request: ({ env, t }) => { const [k, id] = t.id.split("|"); return planList(env.db, t.accountId!, k as PlanList, (r) => r.filter((x) => x.id !== id).map((x) => x.body)); }, saved: ({ t }) => `Removed ${t.label}`,
  },
  plan_ready: { targets: accounts("EXISTS (SELECT 1 FROM account_plans p WHERE p.account_id = a.id AND p.status = 'draft')"), request: ({ t }) => post(`/accounts/${t.id}/plan/ready`), saved: ({ t }) => `The ${t.label} plan is marked ready` },
  plan_draft: { targets: planned, request: ({ t }) => post(`/accounts/${t.id}/plan/draft`), saved: ({ t }) => `Claude filled in the empty parts of the ${t.label} plan. Check them before you rely on them.`, link: (_b, { t }) => ({ label: "Open the plan", url: `/accounts/${t.id}/edit` }) },
  plan_edit: {
    targets: (e) => rows(e, `SELECT a.id, a.name AS label, NULL AS detail, NULL::uuid AS deal_id, a.id AS account_id, jsonb_build_object('priorityText', p.priority_text, 'prioritySource', p.priority_source, 'currentState', p.current_state, 'futureState', p.future_state,
        'futureStateSource', p.future_state_source, 'ttvDays', p.ttv_days, 'ttvMilestone', p.ttv_milestone, 'annualRevenue', p.annual_revenue, 'relationshipHistory', p.relationship_history) AS was FROM account_plans p JOIN accounts a ON a.id = p.account_id ORDER BY a.name LIMIT 500`),
    // New words don't keep the old words' source, and a new time to value isn't the one the buyer agreed.
    request: ({ t, v }) => patch(`/accounts/${t.id}/plan`, { ...v, ...("priorityText" in v ? { prioritySource: v.prioritySource ?? null, prioritySourceRef: null } : {}), ...("futureState" in v ? { futureStateSource: v.futureStateSource ?? null, futureStateSourceRef: null } : {}),
      ...("currentState" in v ? { currentStateSource: null } : {}), ...("ttvDays" in v || "ttvMilestone" in v ? { ttvBuyerConfirmed: false } : {}) }),
    saved: ({ t, v }) => `Saved on the ${t.label} plan: ${Object.keys(v).map((k) => ASK_ACTIONS.plan_edit.fields.find((f) => f.key === k)!.label.toLowerCase()).join(", ")}`,
  },
  mutual_add: { targets: editable, request: ({ t, v }) => post(`/accounts/${t.id}/mutual-plan/steps`, v), saved: ({ t, v }) => `Added "${v.text}" to the mutual plan with ${t.label}` },
  mutual_edit: {
    targets: (e) => rows(e, `SELECT s.id, a.name || ': ' || s.text AS label, s.owners AS detail, NULL::uuid AS deal_id, a.id AS account_id, jsonb_build_object('status', s.status, 'dueDate', s.due_date, 'buyerAgreed', CASE WHEN s.buyer_agreed THEN 'yes' ELSE 'no' END) AS was
      FROM mutual_plan_steps s JOIN accounts a ON a.id = s.account_id WHERE ${CAN_EDIT} ORDER BY a.name, s.position LIMIT 1000`),
    // The buyer agreed the old date. A new one needs their yes again.
    request: ({ t, v }) => patch(`/accounts/${t.accountId}/mutual-plan/steps/${t.id}`, { ...("status" in v ? { status: v.status } : {}), ...("dueDate" in v ? { dueDate: v.dueDate, buyerAgreed: false } : {}), ...("buyerAgreed" in v ? { buyerAgreed: yes(v.buyerAgreed) } : {}) }),
    saved: ({ t }) => `Saved the step ${t.label}`,
  },
  initiative_ask: { targets: (e) => rows(e, `SELECT i.id, a.name || ': ' || i.title AS label, i.outside_source AS detail, NULL::uuid AS deal_id, a.id AS account_id FROM account_initiatives i JOIN accounts a ON a.id = i.account_id WHERE i.status IN ('ask', 'risk') AND i.asked_at IS NULL AND ${CAN_EDIT} ORDER BY a.name LIMIT 300`),
    request: ({ t }) => post(`/accounts/${t.accountId}/initiatives/${t.id}/ask`), saved: ({ t }) => `On the next meeting brief: ${t.label}` },
  vertical: {
    targets: editable,
    fields: async (e) => [{ ...ASK_ACTIONS.vertical.fields[0]!, options: (await e.db.query<{ id: string; name: string }>("SELECT id, name FROM vertical_nodes WHERE status = 'published' ORDER BY name")).rows.map((n) => [n.id, n.name, new RegExp(`\\b(?:to|in|as|is)\\b.*\\b${n.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")]) }],
    request: ({ t, v }) => post(`/accounts/${t.id}/classification`, v), saved: ({ t }) => `Saved the vertical for ${t.label}`,
  },
  trait: {
    targets: async (e) => ((await personalityFor(e.db, e.scope.accountId!, e.at))?.traits ?? []).map((t): ActionTarget => ({ id: t.id, label: t.text, detail: t.state === "different" ? "Marked not true here" : null, accountId: e.scope.accountId })),
    request: ({ t, v }) => post(`/accounts/${t.accountId}/traits/${t.id}`, v), saved: ({ t, v }) => `${v.state === "different" ? "Marked not true here" : "Back to usual"}: ${t.label}`,
  },
  set_field: {
    targets: async (e) => {
      const { fields } = await loadOntologyWithJourney(e.db);
      if (!fields.length) return [];
      const records = [...(await rows(e, "SELECT id, name AS label, NULL AS detail, id AS deal_id, account_id FROM deals WHERE NOT is_closed ORDER BY amount DESC LIMIT 200")).map((r) => ({ ...r, concept: "deal" })),
        ...(await rows(e, "SELECT id, name AS label, NULL AS detail, NULL::uuid AS deal_id, id AS account_id FROM accounts ORDER BY name LIMIT 300")).map((r) => ({ ...r, concept: "account" }))]
        .filter((r) => !e.scope.name || r.dealId === e.scope.dealId && !!r.dealId || r.accountId === e.scope.accountId && !!r.accountId);
      const have = new Map((await e.db.query<{ k: string; value: unknown; evidence_id: string | null }>("SELECT concept || '|' || record_id || '|' || field_key AS k, value, evidence_id FROM custom_field_values")).rows.map((r) => [r.k, r]));
      const proof = e.scope.dealId ? (await e.db.query<{ id: string; text: string }>("SELECT id, left(coalesce(speaker || ': ', '') || coalesce(quote, summary), 120) AS text FROM evidence WHERE deal_id = $1 AND status = 'verified' AND source_type <> 'rep_entry' ORDER BY occurred_at DESC LIMIT 50", [e.scope.dealId])).rows : [];
      return records.flatMap((r) => fields.filter((f) => f.concept === r.concept).map((f): ActionTarget => {
        const id = `${r.concept}|${r.id}|${f.key}`, now = have.get(id);
        const value: ActionField = f.type === "choice" ? { key: "value", label: f.label, type: "choice", options: (f.options ?? []).map((o) => [o, o, new RegExp(`\\b${o.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")]), optional: true }
          : f.type === "boolean" ? { key: "value", label: f.label, type: "choice", options: [["no", "No", /\bto no\b/i], ["yes", "Yes", /\bto yes\b/i]], optional: true }
          : { key: "value", label: f.label, type: f.type, optional: true, max: f.type === "text" ? 500 : undefined, min: f.type === "number" ? -1e12 : undefined, hint: /\b(?:to|is|:)\s+([^:]+)$/i };
        return { id, label: `${r.label}: ${f.label}`, dealId: r.dealId, accountId: r.accountId, was: { value: now ? (typeof now.value === "boolean" ? yn(now.value) : (now.value as ActionValue)) : null, evidenceId: now?.evidence_id ?? null },
          fields: [value, ...(proof.length && r.id === e.scope.dealId ? [{ key: "evidenceId", label: "The buyer's words behind it", type: "choice" as const, options: proof.map((p): [string, string] => [p.id, p.text]), optional: true }] : [])] };
      }));
    },
    request: ({ t, v, all }) => { const [concept, id, key] = t.id.split("|"); const bool = t.fields![0]!.options?.[0]?.[0] === "no" && t.fields![0]!.options.length === 2;
      const value = all.value ?? null;
      // The buyer's words backed the old value, so a new one starts over unless they're chosen again.
      return put(`/records/${concept}/${id}/fields/${key}`, { value: bool && value !== null ? yes(value) : value, evidenceId: v.evidenceId ?? ("value" in v ? null : all.evidenceId ?? null) }); },
    saved: ({ t, v }) => `Saved ${t.label}${v.evidenceId ? ", confirmed in the buyer's words" : ""}`,
  },

  team_call: { request: ({ v }) => post("/forecast/team-submissions", v), saved: ({ v }) => `The team call is in and locked, with commit at ${money(v.commit!)}` },
  review_deal: { targets: (e) => rows(e, "SELECT d.id, d.name AS label, u.name AS detail, d.id AS deal_id, d.account_id FROM deals d JOIN users u ON u.id = d.owner_id WHERE NOT d.is_closed AND d.owner_id <> app_user_id() ORDER BY d.amount DESC LIMIT 500"),
    request: ({ env, t, v }) => post(`/review/deals/${t.id}`, { ...v, week: weekStart(env.at).toISOString().slice(0, 10) }), saved: ({ t, v }) => `Reviewed ${t.label}: ${label("review_deal", "outcome", v.outcome).toLowerCase()}` },
  discount_ok: {
    targets: (e) => rows(e, `SELECT p.id, d.name || ': ' || max(l.discount_pct)::float || '% discount' AS label, u.name AS detail, d.id AS deal_id, d.account_id FROM proposals p JOIN deals d ON d.id = p.deal_id JOIN users u ON u.id = d.owner_id JOIN proposal_lines l ON l.proposal_id = p.id
      WHERE d.owner_id <> app_user_id() GROUP BY p.id, d.id, u.name HAVING max(l.discount_pct) > coalesce(p.discount_approved_pct, (SELECT discount_limit FROM tenant_branding WHERE tenant_id = app_tenant_id()), 15) ORDER BY d.amount DESC`),
    request: ({ t, v }) => post(`/proposals/${t.id}/discount-approval`, v), saved: ({ t }) => `Approved ${t.label}`,
  },
  send_ok: { targets: proposals("d.owner_id <> app_user_id() AND NOT d.is_closed AND p.send_approved_by IS NULL"), request: ({ t }) => post(`/proposals/${t.id}/send-approval`), saved: ({ t }) => `${t.detail} can send the ${t.label} proposal` },

  proposal_start: { targets: myDeals("NOT EXISTS (SELECT 1 FROM proposals p WHERE p.deal_id = d.id)"), request: ({ t }) => post(`/deals/${t.id}/proposal`), saved: ({ t }) => `Started the proposal for ${t.label}`, link: (b) => ({ label: "Open the proposal", url: `/proposals/${b.id}` }) },
  proposal_send: { targets: myProposals, request: ({ t, v }) => post(`/proposals/${t.id}/send`, { format: v.format, recipients: [{ name: v.name, email: v.email ?? null }] }), saved: ({ t, v }) => `The ${t.label} link for ${v.name} is ready. Send it from your own email.`,
    link: (b) => ({ label: "Proposal link", url: `/p/${b.links[0].token}`, copy: true }) },
  quote_line: { targets: quoteLines, request: ({ env, t, v }) => quote(env.db, { line: t.id }, (r) => r.map((x) => (x.id === t.id ? { ...x.body, ...v } : x.body))), saved: ({ t }) => `Saved the quote line ${t.label}` },
  quote_add: { targets: myProposals, request: ({ env, t, v }) => quote(env.db, { proposal: t.id }, (r) => [...r.map((x) => x.body), { product: v.product, unit: null, qty: v.qty, listPrice: v.listPrice, discountPct: 0, recurring: yes(v.recurring) }]), saved: ({ t, v }) => `Added ${v.product} to the ${t.label} quote` },
  quote_remove: { targets: quoteLines, request: ({ env, t }) => quote(env.db, { line: t.id }, (r) => r.filter((x) => x.id !== t.id).map((x) => x.body)), saved: ({ t }) => `Removed ${t.label}` },
  proposal_basis: { targets: myProposals, request: ({ t, v }) => post(`/proposals/${t.id}/forecast`, { basis: v.basis }), saved: ({ t, v }) => `${t.label} now uses ${label("proposal_basis", "basis", v.basis).toLowerCase()} in your forecast` },
  proposal_edit: { targets: myProposals, request: ({ t, v }) => patch(`/proposals/${t.id}`, { ...v, ...("phased" in v ? { phased: yes(v.phased) } : {}) }), saved: ({ t }) => `Saved the ${t.label} proposal` },

  se_request: { targets: myDeals(), request: ({ t, v }) => post("/se/requests", { dealId: t.id, ...v }), saved: ({ t }) => `Asked for SE help on ${t.label}` },
  se_take: { targets: (e) => rows(e, "SELECT q.id, d.name || ': ' || q.ask AS label, q.kind AS detail, d.id AS deal_id, d.account_id FROM se_requests q JOIN deals d ON d.id = q.deal_id WHERE q.status = 'open' ORDER BY d.amount DESC"), request: ({ t }) => post(`/se/requests/${t.id}/take`), saved: ({ t }) => `You've taken ${t.label}` },
  se_done: { targets: (e) => rows(e, "SELECT q.id, d.name || ': ' || q.ask AS label, q.kind AS detail, d.id AS deal_id, d.account_id FROM se_requests q JOIN deals d ON d.id = q.deal_id WHERE q.status = 'taken' AND q.assigned_to = app_user_id() ORDER BY d.amount DESC"), request: ({ t, v }) => post(`/se/requests/${t.id}/done`, v), saved: ({ t }) => `Done: ${t.label}` },
  tech_start: { targets: (e) => rows(e, `SELECT d.id, d.name AS label, NULL AS detail, d.id AS deal_id, d.account_id FROM deals d WHERE NOT d.is_closed AND ${ON_DEAL} AND NOT EXISTS (SELECT 1 FROM tech_win_items t WHERE t.deal_id = d.id) ORDER BY d.amount DESC LIMIT 300`), request: ({ t }) => post(`/deals/${t.id}/tech-win`), saved: ({ t }) => `Started the technical win on ${t.label}` },
  tech_item: { targets: (e) => rows(e, `SELECT i.id, d.name || ': ' || i.label AS label, i.detail, d.id AS deal_id, d.account_id, jsonb_build_object('status', i.status, 'detail', i.detail) AS was FROM tech_win_items i JOIN deals d ON d.id = i.deal_id WHERE NOT d.is_closed AND ${ON_DEAL} ORDER BY d.amount DESC, i.position LIMIT 500`),
    request: ({ t, v, all }) => patch(`/se/tech-win/${t.id}`, { status: all.status, ...("detail" in v ? { detail: v.detail } : all.status === "verified" ? { detail: all.detail } : {}) }), saved: ({ t, all }) => `Saved ${t.label}: ${label("tech_item", "status", all.status).toLowerCase()}` },
  demo_debrief: { targets: (e) => rows(e, `SELECT p.id, d.name || ': ' || p.title AS label, NULL AS detail, d.id AS deal_id, d.account_id FROM demo_preps p JOIN deals d ON d.id = p.deal_id WHERE p.debrief_outcome IS NULL AND ${ON_DEAL} ORDER BY p.created_at DESC LIMIT 100`), request: ({ t, v }) => post(`/se/demo-preps/${t.id}/debrief`, v), saved: ({ t }) => `Saved the demo debrief for ${t.label}` },

  deal_start: { targets: async (e) => ((await canStartDeal(e.db)) ? accounts("true")(e) : []), request: ({ t, v }) => post(`/accounts/${t.id}/deals`, { name: v.name, amount: v.amount, closeDate: v.closeDate }),
    saved: ({ t, v }) => `Started ${v.name} at ${t.label}`, link: (b) => ({ label: "Open the deal", url: `/deals/${b.id}` }) },
  deal_close: { targets: (e) => myDeals("(d.crm_id IS NULL OR NOT EXISTS (SELECT 1 FROM crm_connections WHERE status <> 'disconnected'))")(e), request: ({ t, v }) => post(`/deals/${t.id}/close`, { won: v.result === "won" }),
    saved: ({ t, v }) => (v.result === "won" ? `${t.label} is won` : `${t.label} is closed as lost`), link: (b) => (b.accountId ? { label: "Open the customer", url: `/accounts/${b.accountId}?view=customer` } : null) },
  renewal_stage: { targets: customers, request: ({ t, v }) => post(`/customers/${t.id}/renewal-stage`, { stage: v.stage }), saved: ({ t, v }) => `${t.label}'s renewal is now "${label("renewal_stage", "stage", v.stage)}"` },
  expansion_owner: { targets: customers, request: ({ t, v }) => put(`/customers/${t.id}/expansion-owner`, { owner: v.owner }), saved: ({ t, v }) => `${label("expansion_owner", "owner", v.owner)} now owns expansion at ${t.label}` },
  expansion_act: { targets: (e) => rows(e, "SELECT s.id, a.name || ': ' || s.title AS label, s.quote AS detail, NULL::uuid AS deal_id, a.id AS account_id FROM expansion_signals s JOIN accounts a ON a.id = s.account_id WHERE s.status = 'open' ORDER BY s.value DESC LIMIT 200"),
    request: ({ t, v }) => post(`/customers/${t.accountId}/expansion/${t.id}`, v), saved: ({ t, v }) => `${{ hand: "Handed to the AE", draft: "Saved as a draft deal", dismiss: "Dismissed" }[v.action as string]}: ${t.label}` },

  user_edit: {
    targets: async (e) => (await people(e)).map((p) => ({ id: p.id, label: p.name, detail: null, was: { role: p.role, managerId: p.manager_id, active: yn(p.active), vibeAccess: yn(p.vibe_access) } })), fields: (e) => withManagers(e, "user_edit"),
    request: ({ t, v }) => patch(`/admin/users/${t.id}`, { ...v, ...("active" in v ? { active: yes(v.active) } : {}), ...("vibeAccess" in v ? { vibeAccess: yes(v.vibeAccess) } : {}) }),
    saved: ({ t, v }) => `Saved ${t.label}: ${Object.keys(v).map((k) => (k === "managerId" ? "manager" : `${ASK_ACTIONS.user_edit.fields.find((f) => f.key === k)!.label.toLowerCase()} ${label("user_edit", k, v[k]).toLowerCase()}`)).join(", ")}`,
  },
  user_add: { fields: (e) => withManagers(e, "user_add"), request: ({ v }) => post("/admin/users", v), saved: ({ v }) => `Added ${v.name}` },
  module: {
    targets: async (e) => { const s = await loadModuleSettings(e.db); return MODULES.filter((m) => !m.core).map((m) => ({ id: m.key, label: m.name, detail: m.rightsHolder ? `Licensed by ${m.rightsHolder}` : null, was: { enabled: yn(isEnabled(m, s.get(m.key))), licenseRef: s.get(m.key)?.licenseRef ?? null } })); },
    request: ({ t, v, all }) => put(`/admin/modules/${t.id}`, { enabled: yes(all.enabled), ...("licenseRef" in v ? { licenseRef: v.licenseRef } : {}) }), saved: ({ t, all }) => `${t.label} is ${yes(all.enabled) ? "on" : "off"} for your company`,
  },
  vibe_decide: { targets: (e) => rows(e, "SELECT c.id, c.title AS label, u.name AS detail, NULL::uuid AS deal_id, NULL::uuid AS account_id FROM vibe_changes c JOIN users u ON u.id = c.created_by WHERE c.status = 'waiting' ORDER BY c.created_at DESC"),
    request: ({ t, v }) => post(`/vibe/changes/${t.id}/${v.act}`, { note: v.note ?? "" }), saved: ({ t, v }) => `${{ publish: "Live for everyone", decline: "Declined", withdraw: "Taken back" }[v.act as string]}: ${t.label}` },
};

/** The card a prompt opens: what can be picked, what's saved now, and what the prompt fills in. */
export interface AskChange { action: AskActionKey; label: string; button: string; note: string | null; say: string | null; sayFor: [string, string] | null; pick: string | null; many: boolean;
  fields: ActionField[]; targets: { id: string; label: string; detail: string | null; was: Record<string, ActionValue | null>; fields: ActionField[] | null }[]; chosen: string[]; values: Values; scope: { dealId: string | null; accountId: string | null } }

const sendable = (f: ActionField): ActionField => { const { hint: _h, options, ...rest } = f; return { ...rest, ...(options ? { options: options.map(([v, l]) => [v, l] as [string, string]) } : {}) }; };
const inScope = (s: Scope) => (t: ActionTarget) => (!!s.dealId && t.dealId === s.dealId) || (!!s.accountId && t.accountId === s.accountId && (!s.dealId || !t.dealId));

export async function prepareChange(e: Env, action: AskActionKey, prompt: string, today: string, raw: Record<string, unknown> = {}): Promise<{ change: AskChange } | { line: string }> {
  const def: AskActionDef = ASK_ACTIONS[action], h = HANDLERS[action];
  if (def.apart) e = { ...e, scope: { dealId: null, accountId: null, named: false, name: null } };
  if (def.needs === "account" && !e.scope.accountId) return { line: "Which account is this about? Say it again with the account's name." };
  if (def.needs === "deal" && !e.scope.dealId) return { line: "Which deal is this about? Say it again with the deal's name." };
  let targets = h.targets ? await h.targets(e) : [];
  if (def.pick) {
    if (e.scope.named) targets = targets.filter(inScope(e.scope));
    if (!targets.length) return { line: `I don't see any ${def.none ?? "records"}${e.scope.named ? ` for ${e.scope.name}` : ""}.` };
  }
  const words = typeof raw.target === "string" ? `${prompt} ${raw.target}` : prompt;
  const chosen = !h.targets ? [] : def.pick ? chooseTargets(def, targets, words, e.scope.named ? e.scope.name : null, inScope(e.scope)) : [targets[0]!.id];
  // Long lists show what the prompt points at first.
  if (targets.length > 100) targets = [...targets.filter((t) => chosen.includes(t.id) || inScope(e.scope)(t)), ...targets.filter((t) => !chosen.includes(t.id) && !inScope(e.scope)(t))].slice(0, 100);
  const own = chosen.length === 1 ? targets.find((t) => t.id === chosen[0])?.fields : undefined;
  const fields = (await h.fields?.(e)) ?? def.fields;
  return { change: { action, label: def.label, button: def.button, note: def.note ?? null, say: def.say ?? null, sayFor: def.sayFor ?? null, pick: def.pick ?? null, many: !!def.many,
    fields: fields.map(sendable), targets: targets.map((t) => ({ id: t.id, label: t.label, detail: t.detail ?? null, was: t.was ?? {}, fields: t.fields?.map(sendable) ?? null })),
    chosen, values: fillAction(own ?? fields, prompt, today, raw), scope: { dealId: e.scope.dealId, accountId: e.scope.accountId } } };
}

/**
 * Turns a card the person confirmed into the request the app's own button would make. Records are looked up again
 * under the person's own access, so something that changed or was decided since the card opened is caught here.
 */
export async function requestFor(e: Env, action: string, targetIds: string[], given: Record<string, unknown>): Promise<{ req: Req; saved: (body: unknown) => string; link: (body: unknown) => ReturnType<NonNullable<Handler["link"]>> } | { status: number; error: string }> {
  const def = askAction(action);
  if (!def) return { status: 404, error: "Selverity doesn't know that change" };
  const h = HANDLERS[action as AskActionKey];
  if (def.needs === "account" && !e.scope.accountId) return { status: 400, error: "Choose the account first" };
  let targets: ActionTarget[] = [];
  if (h.targets) {
    const now = await h.targets(e);
    if (!targetIds.length) return { status: 400, error: `Choose: ${(def.pick ?? "what to change").toLowerCase()}` };
    if (targetIds.length > 1 && !def.many) return { status: 400, error: "Choose one" };
    targets = targetIds.map((id) => now.find((t) => t.id === id)).filter((t) => !!t);
    if (targets.length !== new Set(targetIds).size) return { status: 409, error: "That has changed since you opened it, or it isn't yours to change. Ask again to see it as it is now." };
  }
  const t = targets[0] ?? { id: "", label: "" };
  const fields = t.fields ?? (await h.fields?.(e)) ?? def.fields;
  const v: Values = {}, was = t.was ?? {}, cleared: string[] = [];
  for (const f of fields) {
    if (!(f.key in given)) continue;
    const c = checkActionValue(f, given[f.key]);
    if (!c.ok) return { status: 400, error: c.problem };
    const before = was[f.key] ?? null;
    if (c.value === null ? before === null : f.type === "number" ? before !== null && Number(before) === c.value : before === c.value) continue;
    if (c.value === null) { if (!f.optional) return { status: 400, error: `${f.label} can't be empty` }; cleared.push(f.key); (v as Record<string, unknown>)[f.key] = null; } else v[f.key] = c.value;
  }
  const all = { ...was, ...v };
  const missing = fields.find((f) => !f.optional && (all[f.key] ?? null) === null);
  if (missing) return { status: 400, error: `Fill in: ${missing.label.toLowerCase()}` };
  if (fields.length && !Object.keys(v).length && Object.keys(was).length && action !== "ask_send") return { status: 400, error: "That's already how it is, so there's nothing to save" };
  const s: Save = { env: e, targets, t, v, all };
  return { req: await h.request(s), saved: (body) => h.saved(s, body), link: (body) => h.link?.(body, s) ?? null };
}
