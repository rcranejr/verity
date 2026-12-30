import { ASK_ACTIONS, mayUse, type ActionAccess, type AskActionDef } from "./askActions.js";
import { LEADER_ROLES, ROLE_KEYS } from "./ontology.js";
import type { FeatureKey } from "./plans.js";
import { recordSource } from "./records.js";
import { SCREEN_LIMITS, screenProblems, type Screen, type ScreenDef, type ScreenField, type ScreenOf } from "./screens.js";

/**
 * What a customer builds: tabs of blocks, where a block is a set of records, one of Selverity's own features, a button
 * that does something, or their own words. It's data, never code. Every feature and action keeps its own checks, so an
 * app can put things together in a new way but can't give anyone something they couldn't already see or do.
 */

const LEADERS = LEADER_ROLES as readonly string[];
export type FeatureSubject = "deal" | "account" | "meeting";
export interface AppFeature { key: string; label: string; about: string; /** Where it lives in the app. ":id" is the subject. */ path: string; subject?: FeatureSubject; roles?: readonly string[]; feature?: FeatureKey; vibe?: boolean; words: RegExp }
const SELLING = ["rep", "manager", "vp", "cro", "cco", "revops", "admin", "se"];
export const APP_FEATURES: AppFeature[] = [
  { key: "today", label: "Today", about: "the person's best next moves, meetings and confirmed revenue", path: "/today", words: /\b(today(?:'s moves)?|my day|next moves)\b/i },
  { key: "ask", label: "Ask", about: "ask Selverity anything, or tell it what to change", path: "/ask", words: /\b(ask selverity|prompt box|chat|assistant|ask box)\b/i },
  { key: "deals", label: "Deals", about: "every open deal by the date it is due or by stage, with what each buyer is asking", path: "/deals", roles: SELLING, words: /\bdeals page\b/i },
  { key: "deal_room", label: "Deal Room", about: "one deal: the road to signing, what has to be true first, evidence, team and Buyer Confirm", path: "/deals/:id", subject: "deal", roles: SELLING, words: /\bdeal rooms?\b/i },
  { key: "accounts", label: "Accounts map", about: "every account by size and warmth", path: "/accounts", words: /\b(accounts? (?:map|page|bubbles?|chart)|bubble chart)\b/i },
  { key: "account_guide", label: "Account plan", about: "one account's plan on a page: the goal, the plays, who to win, dated moves and what could stop it", path: "/accounts/:id/plan", subject: "account", words: /\baccount (?:plans?|guides?)\b/i },
  { key: "company", label: "Account grid", about: "one account: what each team owns, what is in a deal and what is still open, in dollars", path: "/accounts/:id", subject: "account", words: /\b(company pages?|account grids?)\b/i },
  { key: "account_plan", label: "Plan details", about: "the detail behind one account's plan: people, value, needs and white space", path: "/accounts/:id/details", subject: "account", words: /\b(plan details|white ?space)\b/i },
  { key: "mutual_plan", label: "Mutual plan", about: "the plan agreed with one buyer, step by step", path: "/accounts/:id/mutual-plan", subject: "account", words: /\bmutual (?:action )?plan\b(?! steps)/i },
  { key: "meeting_brief", label: "Meeting brief", about: "how to prepare for one meeting", path: "/meetings/:id", subject: "meeting", words: /\b(meeting briefs?|meeting prep(?:aration)?|prepare for (?:a |my )?meetings?)\b/i },
  { key: "signal_sprint", label: "Signal Sprint", about: "a focused block of outreach to accounts with fresh signals", path: "/build-block", words: /\b(signal sprints?|prospecting|outreach)\b/i },
  { key: "forecast", label: "Forecast", about: "the person's own forecast: their call, the CRM and the evidence", path: "/forecast", roles: ["rep", ...LEADERS], feature: "forecast", words: /\b(?:my |the )?forecasts?\b/i },
  { key: "team_forecast", label: "Team forecast", about: "the team's forecast by person, with calls and overrides", path: "/team-forecast", roles: LEADERS, feature: "forecast", words: /\bteam(?:'s)? forecasts?\b/i },
  { key: "forecast_check", label: "Forecast check", about: "how past calls turned out, and when to stop working a deal", path: "/forecast-check", feature: "forecast", words: /\bforecast (?:check|accuracy)\b/i },
  { key: "team_pace", label: "Team pace", about: "each person's pace toward quota", path: "/team-pace", roles: LEADERS, words: /\b(team pace|quota pace)\b/i },
  { key: "monday", label: "Monday review", about: "the weekly team review: what we said, what changed, new promises", path: "/monday", roles: [...LEADERS, "cco"], words: /\b(monday review|weekly review|team review)\b/i },
  { key: "coaching", label: "Evidence review", about: "leaders check the evidence behind each call and coach", path: "/coaching", roles: LEADERS, words: /\b(evidence review|coaching)\b/i },
  { key: "proposals", label: "Proposals page", about: "where every proposal is, who read it, and new drafts", path: "/proposals", roles: SELLING, feature: "proposals", words: /\bproposals page\b/i },
  { key: "customers", label: "Customers page", about: "every customer's health, renewal and growth", path: "/customers", roles: ["csm", ...LEADERS, "cco"], feature: "csm_workbench", words: /\bcustomers page\b/i },
  { key: "customer", label: "Customer page", about: "one customer: pulse, promises, renewal and expansion", path: "/customers/:id", subject: "account", roles: ["csm", ...LEADERS, "cco"], feature: "csm_workbench", words: /\bcustomer page\b/i },
  { key: "customer_health", label: "Customer health", about: "health and renewals across all customers", path: "/customer-health", roles: ["vp", "cro", "cco", "revops", "admin"], feature: "csm_workbench", words: /\bcustomer health\b/i },
  { key: "csm", label: "CSM Workbench", about: "a customer success manager's day", path: "/csm", roles: ["csm", ...LEADERS, "cco"], feature: "csm_workbench", words: /\bcsm workbench\b/i },
  { key: "se", label: "SE Workbench", about: "a solutions engineer's requests, demos and technical wins", path: "/se", roles: ["se", ...LEADERS], feature: "se_workbench", words: /\bse workbench\b/i },
  { key: "what_we_sell", label: "What you sell", about: "products, who they fit and how to sell them", path: "/what-we-sell", roles: ["admin", "revops"], words: /\bwhat (?:we|you) sell\b/i },
  { key: "verticals", label: "Vertical Studio", about: "industry knowledge used on every account", path: "/admin/verticals", roles: ["admin", "revops"], words: /\bvertical studio\b/i },
  { key: "branding", label: "Proposal branding", about: "logo, colors and library for proposals", path: "/admin/branding", roles: ["admin"], words: /\b(proposal )?branding\b/i },
  { key: "methodologies", label: "Methodologies", about: "which sales methodologies are on", path: "/admin/modules", roles: ["admin"], words: /\bmethodolog(?:y|ies)\b/i },
  { key: "users", label: "Users", about: "people, roles and access", path: "/admin/users", roles: ["admin"], words: /\b(users page|user management)\b/i },
  { key: "integrations", label: "CRM connection", about: "connect and sync the CRM", path: "/admin/integrations", roles: ["admin", "revops"], feature: "crm_sync", words: /\bcrm connection\b/i },
  { key: "journey", label: "Buyer journey", about: "the gates every deal passes", path: "/admin/journey", vibe: true, words: /\b(buyer journey|gates editor)\b/i },
  { key: "capture", label: "Capture", about: "connect mail, calendar and recorders", path: "/settings/capture", words: /\bcapture\b/i },
  { key: "notifications", label: "Notifications", about: "alerts and the morning digest", path: "/settings/notifications", words: /\bnotification settings\b/i },
];
export const appFeature = (k: string) => APP_FEATURES.find((x) => x.key === k);
export const mayOpen = (f: AppFeature, a: Pick<ActionAccess, "role" | "features" | "vibe">) => (!f.roles || f.roles.includes(a.role)) && (!f.feature || a.features.includes(f.feature)) && (!f.vibe || a.vibe);

/** The four forms Ask opens that aren't in the change registry. */
const FORMS: Record<string, Pick<AskActionDef, "label" | "about" | "roles" | "feature" | "needs" | "words" | "vibe" | "claude">> = {
  log: { label: "Log what you heard", about: "record what a buyer said or what the person knows about a deal", needs: "deal", words: /^(log|record|note)\b.*\b(call|heard|said|notes?|what)\b|^log a call\b/i },
  confirm: { label: "Ask the buyer to confirm", about: "make a link or email that asks a buyer to confirm what was heard", needs: "deal", words: /^(ask|get|send)\b.*\b(buyers?|customers?)\b/i },
  update: { label: "Update the deal", about: "change a deal's next step, close date or forecast category", needs: "deal", words: /^(update|change|edit|move)\b.*\b(deal|next step|close date|category)\b/i },
  forecast_call: { label: "Submit your forecast", about: "submit the person's own forecast call", roles: ["rep"], feature: "forecast", words: /^(submit|enter|make)\b.*\b(my |a |their )?(forecast|call)\b/i },
};
export const FORM_KEYS = Object.keys(FORMS);
export const APP_ACTIONS: Record<string, Pick<AskActionDef, "label" | "about" | "roles" | "feature" | "needs" | "words" | "vibe" | "claude">> = { ...FORMS, ...ASK_ACTIONS };
export const appActionsFor = (a: ActionAccess) => Object.entries(APP_ACTIONS).filter(([, d]) => mayUse(d as AskActionDef, a)).map(([k]) => k);

interface Placed { /** Which tab it's on. Blocks without one share the first. */ tab?: string | null }
export interface RecordsBlock extends ScreenDef, Placed { kind: "records"; title?: string | null; /** Buttons on every row, already about that record. */ actions?: string[] }
export interface FeatureBlock extends Placed { kind: "feature"; feature: string }
export interface ActionBlock extends Placed { kind: "action"; action: string; /** The button's own words. */ label?: string | null; /** Show the form itself instead of a button. */ open?: boolean }
export interface TextBlock extends Placed { kind: "text"; text: string }
export type AppBlock = RecordsBlock | FeatureBlock | ActionBlock | TextBlock;
export interface AppDef { blocks: AppBlock[] }
export interface BuiltApp { name: string; roles: string[]; def: AppDef }

export const APP_LIMITS = { blocks: 16, records: 6, tabs: 8, rowActions: 4, text: 2000, tab: 30, label: 60 } as const;

/** Screens saved before apps had blocks are one set of records. */
export const appDef = (def: AppDef | ScreenDef): AppDef => ("blocks" in def ? def : { blocks: [{ kind: "records", ...def }] });
export const appTabs = (d: AppDef): string[] => [...new Set(d.blocks.map((b) => b.tab?.trim() || ""))];

export const blockName = (b: AppBlock): string => b.kind === "records" ? b.title?.trim() || recordSource(b.of).label : b.kind === "feature" ? appFeature(b.feature)?.label ?? b.feature : b.kind === "action" ? b.label?.trim() || APP_ACTIONS[b.action]?.label || b.action : "Text";

/** Everything wrong with an app, in plain English. An empty list means it can go live. */
export function appProblems(app: BuiltApp, fieldsOf: (of?: ScreenOf) => ScreenField[]): string[] {
  const p: string[] = [], { blocks } = app.def;
  if (!app.name.trim()) p.push("Give it a name.");
  if (app.name.length > SCREEN_LIMITS.nameMax) p.push(`Keep the name under ${SCREEN_LIMITS.nameMax} characters.`);
  for (const r of app.roles) if (!(ROLE_KEYS as string[]).includes(r)) p.push(`"${r}" isn't a role in Selverity.`);
  if (!blocks.length) p.push("Add at least one part.");
  if (blocks.length > APP_LIMITS.blocks) p.push(`It can have at most ${APP_LIMITS.blocks} parts.`);
  if (blocks.filter((b) => b.kind === "records").length > APP_LIMITS.records) p.push(`It can have at most ${APP_LIMITS.records} sets of records.`);
  if (appTabs(app.def).length > APP_LIMITS.tabs) p.push(`It can have at most ${APP_LIMITS.tabs} tabs.`);
  for (const b of blocks) {
    if ((b.tab?.length ?? 0) > APP_LIMITS.tab) p.push(`Keep tab names under ${APP_LIMITS.tab} characters.`);
    if (b.kind === "feature") { if (!appFeature(b.feature)) p.push(`Selverity has no feature called "${b.feature}".`); }
    else if (b.kind === "action") { if (!APP_ACTIONS[b.action]) p.push(`Selverity has no action called "${b.action}".`); if ((b.label?.length ?? 0) > APP_LIMITS.label) p.push(`Keep a button under ${APP_LIMITS.label} characters.`); }
    else if (b.kind === "text") { if (!b.text.trim()) p.push("A text part is empty."); if (b.text.length > APP_LIMITS.text) p.push(`Keep text under ${APP_LIMITS.text} characters.`); }
    else {
      const one: Screen = { name: "x", roles: [], def: b }, more = screenProblems(one, fieldsOf(b.of));
      if (b.ask && b.of && b.of !== "deals" && b.of !== "proposals") more.push("Only deals and proposals can ask the buyer this way.");
      if ((b.actions?.length ?? 0) > APP_LIMITS.rowActions) more.push(`A row can have at most ${APP_LIMITS.rowActions} buttons.`);
      for (const a of b.actions ?? []) if (!APP_ACTIONS[a]) more.push(`Selverity has no action called "${a}".`);
      p.push(...more.map((x) => (blocks.length > 1 ? `${blockName(b)}: ${x}` : x)));
    }
  }
  return [...new Set(p)];
}
