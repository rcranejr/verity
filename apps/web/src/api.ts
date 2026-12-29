import type { AmountFrom, Goal, PlanQuarter, SharedStep, SpaceStatus, Against, AheadStep, Backed, BetLabel, BetStage, BuyerNow, BuyerPerson, PathState, Side, SidesApart, ConfirmedRevenue, GuideStep, Intent, Stop, Motion, OutreachKey, ProposalFacts, ResolvedSection, Seat, SortedNote } from "@verity/core";
import type { Brand } from "./components/ProposalPages";
/** Typed client for the Selverity API. Every request carries the signed-in user's token. */
const TOKEN_KEY = "verity.token";

export const session = {
  get: () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } },
  set: (t: string) => { try { localStorage.setItem(TOKEN_KEY, t); } catch { /* storage unavailable */ } },
  clear: () => { try { localStorage.removeItem(TOKEN_KEY); } catch { /* storage unavailable */ } },
};

export class ApiError extends Error {
  constructor(public status: number, message: string, public problems?: string[]) { super(message); }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = session.get();
  const res = await fetch(`/api${path}`, {
    ...init,
    // Only say the body is JSON when there is one: the server rejects an empty body labelled as JSON.
    headers: { ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init?.headers ?? {}) },
  });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) { session.clear(); window.dispatchEvent(new Event("verity:signed-out")); }
    throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`, body?.problems);
  }
  return body as T;
}

export type Role = "rep" | "manager" | "vp" | "cro" | "cco" | "revops" | "admin" | "se" | "csm";
export interface Me { id: string; name: string; email: string; role: Role; manager_id: string | null; vibe_access: boolean; /** What Selverity opens on for this person. */ start_with: "ask" | "menu"; /** The side deals are shown from. */ side: Side; features?: string[]; demo?: { canRebuild: boolean; outdated: boolean } | null }
export interface DealSummary { id: string; name: string; owner_name: string; amount: number; stage: string; close_date: string | null; is_closed: boolean; is_won: boolean; truthScore: number; account_id?: string | null; rep_category?: Category | null; next_step?: string | null }
export type QuestionStatus = "verified" | "claimed" | "missing" | "at_risk";
export interface Truth { score: number; questions: { key: string; status: QuestionStatus; value: number }[]; byMethodology: Record<string, number> }
export interface Evidence { id: string; question_key: string; status: "verified" | "claimed" | "contradicted"; source_type: string; source_ref: string; speaker: string | null; quote: string | null; summary: string; occurred_at: string; created_by: string }
export interface VScoreLite { score: number; reasons: string[] }
export interface FourVs { accountId: string | null; planStatus: "none" | "draft" | "ready"; value: VScoreLite | null; vision: VScoreLite | null; velocity: { score: number | null; daysInStage: number | null; benchmarkDays: number | null; reason: string } | null }
export interface MethodologyScore { key: string; name: string; tier: "included" | "licensed"; score: number; gap: string | null; elements: { element: string; signals: string[]; score: number }[] }
export interface DealConnected {
  accountName: string | null;
  forecast: { rep: Category | null; crm: Category; evidence: Category };
  meetings: { id: string; subject: string | null; occurred_at: string }[];
  crmUpdates: { id: string; field: string; proposed_value: string; quote: string; speaker: string | null }[];
  followUps: { id: string; subject: string; meeting_title: string }[];
  recentActivities: number;
  technical: { items: TechItem[]; team: string[]; requests: { id: string; kind: string; ask: string; status: string; due_date: string | null; assigned_name: string | null }[] };
}
export interface DealRoom { deal: DealSummary & { owner_id: string; account_id: string | null; let_go_at: string | null }; truth: Truth; methodologies: MethodologyScore[]; evidence: Evidence[]; calls: { id: string; source: string; title: string; occurred_at: string }[]; fourVs: FourVs; connected: DealConnected; /** The person owns this deal and it's open, so its evidence is theirs to act on. */ canAct: boolean; /** What the buyer has been doing, kept apart from what they've confirmed. */ intent: Intent; /** Set when it's time to stop trying. */ stop: Stop | null; /** The deal from the buyer's chair. */ path: PathState; people: BuyerPerson[]; /** Our side: the open sales stages, and days in this one. */ ours: { stages: { key: string; label: string }[]; daysInStage: number | null }; /** Where we're ahead of the buyer. */ apart: SidesApart | null }

export type PlanRole = "champion" | "economic_buyer" | "influencer" | "blocker" | "unknown";
export type PlanSource = "call" | "meeting" | "email" | "document" | "guess";
export interface AccountSummary { id: string; name: string; ownerName: string | null; openAmount: number; openDeals: number; planStatus: "none" | "draft" | "ready"; value: number | null; vision: number | null; readiness: number | null }
export interface Stakeholder { id?: string; name: string; title: string | null; source: string; suggested_role: PlanRole | null; confirmed_role: PlanRole | null; vision_confirmed: boolean; contacted?: boolean; source_url?: string | null }
export interface ValueItem { id?: string; kind: "annual" | "ongoing"; label: string; amount: number; calculation: string | null; source_ref: string | null; buyer_confirmed: boolean }
export interface Capability { id?: string; capability: string; coverage: "full" | "partial" | "none" | "unknown"; source_ref: string | null }
export interface PlanStep { id?: string; text: string; owner_name: string | null; due_date: string | null; committed: boolean }
export interface PlanRow {
  id: string; status: "draft" | "ready"; snapshot: { label: string; value: string; source: string; url?: string | null }[]; research_sources: { n: number; url: string; title: string }[]; researched_at: string | null; annual_revenue: string | null; relationship_history: string | null;
  priority_text: string | null; priority_source: PlanSource | null; priority_source_ref: string | null; current_state: string | null; future_state: string | null;
  future_state_source: PlanSource | null; future_state_source_ref: string | null; current_state_source: PlanSource | null; ttv_days: number | null; ttv_milestone: string | null; ttv_buyer_confirmed: boolean; updated_at: string;
}
export interface VScore { score: number; parts: Record<string, number>; reasons: string[] }
export interface AccountPlan {
  account: { id: string; name: string; owner_id: string | null; website: string | null }; deals: { id: string; name: string; amount: number; stage: string; close_date: string | null; is_closed: boolean }[];
  plan: PlanRow | null; stakeholders: Stakeholder[]; valueItems: ValueItem[]; capabilities: Capability[]; steps: PlanStep[];
  value: (VScore & { annualValue: number; confirmedAnnualValue: number }) | null; vision: (VScore & { coveragePct: number | null; aligned: number; alignTotal: number }) | null;
  readiness: { gaps: string[]; pct: number } | null;
}
export const ROLE_LABELS: Record<PlanRole, string> = { champion: "Champion", economic_buyer: "Economic buyer", influencer: "Influencer", blocker: "Blocker", unknown: "Unknown" };
export const SOURCE_LABELS: Record<PlanSource, string> = { call: "On a call", meeting: "In a meeting", email: "In an email", document: "In a document", guess: "I'm inferring it (saved as a guess)" };
export interface Numbers { worst: number; commit: number; best: number }
export type Category = "closed" | "commit" | "best_case" | "pipeline" | "omit";
export interface ForecastDeal { id: string; name: string; amount: number; stage: string; truthScore: number; isClosed: boolean; isWon: boolean; repCategory: Category | null; crmCategory: Category; evidenceCategory: Category }
export interface CurrentForecast {
  quarter: { fiscalYear: number; quarter: number }; checkpoint: number; deals: ForecastDeal[]; crm: Numbers; evidence: Numbers; noteThreshold: number;
  quota: number | null; closedWon: number; rollsUpTo: string | null; volume: VolumeScore; activityWindowDays: number;
  accuracy: { quarters: number; bias: number | null; meanAbs: number | null; label: string }; recentActivities: Record<string, number>;
}
export interface Submission { checkpoint_week: number; worst_case: number; commit_amount: number; best_case: number; crm_numbers: Numbers; evidence_numbers: Numbers; note: string | null; submitted_at: string }
export const CATEGORY_LABELS: Record<Category, string> = { closed: "Closed", commit: "Commit", best_case: "Best case", pipeline: "Pipeline", omit: "Omit" };
export interface TeamHistory extends Numbers { week: number; note: string | null; submittedAt: string; crm: Numbers; evidence: Numbers }
export interface VolumeScore { score: number; parts: { pipeline: number; deals: number; activity: number }; reasons: string[]; coverage: number | null; openPipeline: number; openDealCount: number; unbackedDeals: number }
export interface TeamReport {
  user: { id: string; name: string; role: Role }; isManager: boolean; history: TeamHistory[]; call: TeamHistory | null; latestCall: TeamHistory | null;
  crm: Numbers; evidence: Numbers; closedWon: number; quota: number | null; volume: VolumeScore;
  accuracy: { quarters: number; bias: number | null; meanAbs: number | null; label: string }; activities: number;
}
export interface TeamForecast {
  quarter: { fiscalYear: number; quarter: number }; checkpoint: number; noteThreshold: number; activityWindowDays: number;
  manager: { id: string; name: string; role: Role }; rollsUpTo: string | null; isMe: boolean; canSubmit: boolean;
  reports: TeamReport[];
  totals: { repCalls: Numbers; submitted: number; teamCommitTotal: number; crm: Numbers; evidence: Numbers; closedWon: number; quota: number | null };
  myCalls: (TeamHistory & { perRep: Record<string, number> | null })[];
  atRisk: { id: string; name: string; ownerName: string; amount: number; truthScore: number; evidenceCategory: Category; crmCategory: Category; recentActivities: number }[];
}
export interface AdminUser { id: string; email: string; name: string; role: Role; manager_id: string | null; active: boolean; vibe_access: boolean }

export const money = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
export const moneyK = (n: number) => (Math.abs(n) >= 1_000_000 ? `$${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M` : `$${Math.round(n / 1000)}K`);
export const QUESTION_LABELS: Record<string, string> = {
  why_change: "Why change?", worth: "What is it worth?", decider: "Who decides and pays?", champion: "Who is fighting for us?",
  process: "How do they buy?", criteria: "What matters most to them?", competition: "Who else are we up against?", why_now: "Why now?",
};
export const STATUS_LABELS: Record<string, string> = { verified: "Confirmed", claimed: "To confirm", missing: "Missing", at_risk: "At risk", contradicted: "Contradicted" };

export interface ModuleInfo { key: string; name: string; kind: "qualification" | "discovery" | "forecast" | "pipeline" | "coaching"; tier: "included" | "licensed"; core: boolean; rightsHolder: string | null; description: string; enabled: boolean; hasLicense: boolean }
export type SectionStatus = "sourced" | "needs_buyer" | "missing";
export interface ProposalContent { planStatus: string; preparedFor: { name: string; title: string | null }[]; [section: string]: unknown }
export const PROPOSAL_SECTIONS: [string, string][] = [
  ["executiveSummary", "Executive summary"], ["currentState", "Current state"], ["futureState", "Future state"], ["costOfInaction", "Cost of inaction"],
  ["financialImpact", "Financial impact (ROI)"], ["solution", "Solution and capabilities"], ["entryAndExit", "Entry POV and exit"], ["mutualActionPlan", "Mutual action plan"],
];

export type ConfirmedHome = ConfirmedRevenue & { scope: "mine" | "team" };
export interface TodayAction { kind: string; context: string; title: string; detail: string; link: string; button: string; value: number; why: string;
  worth: number; atStake: number; dealId: string | null; questionKey: string | null; ask: string | null; done: MoveOutcome | null;
  /** Who to help, and the question they are working through. */ buyer: { name: string | null; question: string | null; changed: boolean; matters: string | null; mattersConfirmed: boolean } | null; /** Where our call or stage is ahead of this buyer. */ apart: SidesApart | null }
export type MoveOutcome = "answered" | "not_yet" | "new_risk";
export interface Projection { meetingsPerWeek: number; pipeline: number; coverage: number | null; short: number; extraMeetings: number }
export interface Runway {
  quarterLabel: string; nextQuota: number; winRate: number; avgDeal: number; meetingToDeal: number; weeksLeft: number; targetCoverage: number;
  needed: number; backed: number; unverified: number; toBuild: number; dealsPerWeek: number; weeklyGoal: number; meetingsThisWeek: number;
  pace: number; weeksOnPace: number; coverageNow: number | null; atPace: Projection; perMeeting: number; touches7d: number; landed7d: number; landedRate: number | null;
}
export interface TakeNeed { key: string; label: string; status: QuestionStatus; worth: number; forCommit: boolean }
export interface Momentum {
  dial: { quota: number | null; closedWon: number; evidenceBacked: number; toGo: number | null };
  movedToday: number;
  streak: { days: number; today: boolean; week: { day: string; date: string; hit: boolean; future: boolean }[] };
  runway: Runway | null;
  tip: { tip: string; because: string };
  take: { dealId: string; name: string; amount: number; isCommit: boolean; commitNeeds: TakeNeed[]; alsoOpen: TakeNeed[] }[];
  fourVs: { value: string; vision: string; velocity: string; volume: string };
  wrap: { moved: string | null; slipped: string | null; tomorrow: string | null };
}
export interface BuildBlockData {
  focus: { accountId: string; name: string; total: number; units: { unit: string; product: string; amount: number; note: string | null }[] } | null;
  accounts: { accountId: string; name: string; signalId: string | null; source: string; kind: string; headline: string; detail: string | null; person: string | null; opener: string | null; at: string; tag?: string | null; label?: string | null }[];
  week: { meetings: number; goal: number } | null;
  today: Partial<Record<"booked" | "sent" | "skip", number>>;
}
export interface PlayData {
  id: string; accountId: string; account: string; signalId: string | null; play: string; status: "draft" | "sent" | "replied" | "booked" | "skipped"; sentAt: string | null;
  contact: { name: string; title: string | null; email: string | null; why: string } | null;
  whyNow: string[]; subject: string; body: string; followUps: { afterDays: number; body: string }[];
  results: { sent: number; replied: number; booked: number }; canRewrite: boolean;
}
export interface TeamPaceData {
  manager: string; weekOf: string;
  team: { quarterLabel: string | null; quota: number; needed: number; backed: number; coverage: number | null; targetCoverage: number | null; short: number; meetings: number; goal: number; onPace: number; reps: number; unverified: number; weeksLeft: number | null };
  reps: { id: string; name: string; runway: Runway; status: "building" | "behind_week" | "busy_not_landing" | "living_off_quarter"; label: string }[];
  coach: { repId: string; name: string; headline: string; detail: string }[];
}
export interface CrmUpdate { id: string; dealId: string; dealName: string; field: string; fieldLabel: string; current: string | null; proposed: string; reason: string; quote: string; speaker: string | null; sourceRef: string }
export interface TodayData {
  name: string; dateLabel: string; timeZone: string;
  actions: TodayAction[]; alsoToday: TodayAction[];
  meetings: { id: string; title: string; at: string; dealId: string | null; dealName: string | null; amount: number | null; goal: string | null; questionCount: number;
    ended: boolean; debrief: "yes" | "not_yet" | "new_risk" | null; debriefKey: string | null; debriefQuestion: string }[];
  momentum: Momentum;
  quarter: { quota: number | null; closedWon: number; evidenceBacked: number; /** Won plus everything the rep has in Commit. */ called: number; coverage: number | null; checkpoint: number; submitted: boolean };
  crmUpdates: CrmUpdate[];
  followUps: { id: string; dealName: string; meetingTitle: string; subject: string }[];
}
export interface MeetingBriefData {
  /** Null for a call nobody put on a calendar. done: how it went, once someone has said. */
  meeting: null | { id: string; title: string | null; at: string; mine: boolean; done: "yes" | "not_yet" | "new_risk" | null };
  canReadPhotos: boolean;
  /** A recording of this meeting Selverity already has. */
  recorded: null | { id: string; title: string; heard: number; followUpId: string | null };
  brief: null | {
    leave: string; asking: string | null; seats: Seat[]; isClosed: boolean; mine: boolean;
    deal: { id: string; name: string; stage: string; amount: number; closeDate: string | null; nextStep: string | null; accountId: string | null; truthScore: number };
    goal: string; questions: { key: string; label: string; ask: string }[]; risks: string[];
    people: { name: string; title: string | null; role: PlanRole | null; visionConfirmed: boolean }[];
    steps: { text: string; owner_name: string | null; committed: boolean }[];
    lastHeard: { quote: string; speaker: string | null; at: string }[];
    /** Heard, but the buyer hasn't confirmed it. sentAt: when they were asked. */
    toConfirm: { label: string; statement: string; sentAt: string | null }[];
  };
}
export interface SortResult extends SortedNote { wasCloseDate: string | null; known: string[]; by: "claude" | "rules" }
export interface FollowUpData { id: string; deal_id: string; deal_name: string; mine: boolean; meeting_title: string; subject: string; body: string; next_steps: { text: string; owner: string; due: string | null }[]; status: "draft" | "sent" | "dismissed"; created_at: string }

export type ClaimStatus = "verified" | "claimed" | "inferred" | "at_risk";
export interface CockpitData {
  account: { id: string; name: string; owner_id: string; website: string | null }; canSetWebsite: boolean;
  plan: { status: string; updatedAt: string } | null;
  deal: { id: string; name: string; amount: number } | null;
  openAmount: number; openDeals: number;
  cockpit: {
    truth: number; trend: { at: string; truth: number }[]; gained4w: number;
    thesis: { id: string; text: string; status: ClaimStatus; evidence: string; verify: string; weight: number }[];
    chapters: { key: string; title: string; short: string; public: boolean; pct: number; line: string; next: string }[];
    gaps: { id: string; chapter: string; title: string; gain: number; status: ClaimStatus; cta: string; target: "deal" | "build" | "mutual"; stake: string }[];
    available: number;
    finish: { label: string; done: boolean; detail: string }[];
    levels: { level: string; people: { name: string; title: string | null; contacted: boolean; strength: number }[] }[];
    engagedLevels: number;
  };
  tip: { tip: string; because: string };
  initiatives: { id: string; title: string; outside_quote: string | null; outside_source: string | null; inside_quote: string | null; inside_source: string | null; status: "verified" | "ask" | "risk_cleared" | "risk"; asked_at: string | null }[];
  timeline: { source: string; label: string; at: string }[];
  whiteSpace: { units: { name: string; note: string | null }[]; products: string[]; cells: { unit: string; product: string; status: string; amount: number }[] };
}
export interface MutualPlanData {
  account: { id: string; name: string };
  plan: { priority_text: string | null; future_state: string | null; ttv_days: number | null; ttv_milestone: string | null; ttv_buyer_confirmed: boolean } | null;
  steps: { id: string; position: number; text: string; owners: string | null; due_date: string | null; previous_due_date: string | null; status: "done" | "in_progress" | "proposed" | "planned"; buyer_agreed: boolean; changed_by: string | null }[];
  sharedWith: { name: string; title: string | null }[];
  canEdit: boolean;
}
export interface TechItem { id: string; deal_id: string; key: string; label: string; status: "verified" | "claimed" | "missing"; detail: string | null }
export interface WorkbenchData {
  supported: { pipeline: number; deals: number; aes: number };
  atRisk: { name: string; amount: number }[];
  verifiedItems: number; totalItems: number;
  focus: number | null; demoToNext: { moved: number; total: number } | null; load: { id: string; name: string; taken: number; done: number }[] | null; isLead: boolean;
  ses: { id: string; name: string }[] | null; viewing: { id: string; name: string } | null; canAct: boolean; teamDemoRate: number | null; myWork: { taken: number } | null;
  requests: { id: string; deal_id: string; kind: string; ask: string; due_date: string | null; status: "open" | "taken"; mine: boolean; assigned_name: string | null; dealName: string; owner: string; amount: number; repCategory: Category | null }[];
  wins: { dealId: string; name: string; amount: number; owner: string; repCategory: Category | null; verified: number; total: number; atRisk: boolean; items: TechItem[] }[];
  preps: { id: string; deal_id: string; dealName: string | null; title: string; closing_question: string | null; meeting_at: string | null; upcoming: boolean;
    debrief_outcome: "landed" | "concern" | "objection" | null; debrief_note: string | null;
    items: { kind: "show" | "prove" | "skip"; title: string; why: string }[]; story: { words: string; who: string; capability: string; proof: string; moment: string }[] }[];
}
export interface CustomerRow {
  id: string; name: string; arr: number; renewalDate: string | null; daysToRenewal: number | null; stage: string; csm: string | null;
  pulse: number; band: "thriving" | "steady" | "watch" | "risk"; parts: { key: string; name: string; score: number; value: string }[];
  quote: { text: string; source: string | null; sentiment: string | null } | null;
  promises: { kept: number; total: number; statuses: string[] }; atRisk: number; expansion: number;
}
export interface CustomerData {
  id: string; name: string; arr: number; seats: number | null; customerSince: string | null; renewalDate: string | null; daysToRenewal: number | null;
  team: { ae: string | null; csm: string | null; se: string | null };
  renewal: { csmCall: number | null; health: { source: string; score: number; label: string } | null; evidence: number; atRisk: number; disagreement: string | null; nextMove: string | null };
  promises: { id: string; promise: string; source: string; today: string | null; status: "proven" | "delivered" | "at_risk" | "open"; amount_at_risk: number }[];
  signals: { id: string; title: string; source: string; quote: string | null; value: number; status: "open" | "handed" | "drafted" }[];
  expansionOwner: "ae" | "csm"; canEditOwner: boolean;
  fourVs: { value: string; vision: string; velocity: string; volume: string };
}
export const dateLabel = (d: string | null, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) =>
  d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" }) : "—";
export interface AccountOverview {
  id: string; name: string; ownerName: string | null; planStatus: "none" | "draft" | "ready"; openAmount: number; openDeals: number;
  truth: number; gained4w: number; chapters: { short: string; pct: number; public: boolean }[]; topGap: { title: string; gain: number } | null;
  whiteSpaceOpen: number; newSignals: number; forecastable: boolean;
}

export type SegKind = "said" | "ours" | "plain";
export interface ProposalSectionView { key: string; title: string; segments: { text: string; kind: SegKind; source?: string }[]; figures?: { label: string; value: string; kind: SegKind }[]; note?: string; phases?: { step: string; price: string; body: string }[] }
export interface ProposalFormatView { sections: ResolvedSection[]; facts: ProposalFacts; fill: number | null }
export interface ProposalView {
  id: string; dealId: string; dealName: string; accountId: string | null; accountName: string | null; owner: string; canEdit: boolean; canApprove: boolean;
  draft: { title: string; preparedFor: string; sections: ProposalSectionView[]; claims: { said: number; ours: number; missing: number }; truth: number;
    fixes: { key: string; title: string; gain: number; action: "use_quote" | "ask"; to: string | null; ask: string; asked: string | null }[];
    totals: { annual: number; oneTime: number; value: number; confirmedValue: number; paybackMonths: number | null; maxDiscount: number } };
  sendLine: number; discountLimit: number;
  brand: Brand & { discountLimit: number; sendLine: number };
  library: { id: string; kind: string; title: string; required: boolean }[];
  formats: Record<"one" | "full", ProposalFormatView>;
  segs: Record<string, { text: string; kind: SegKind; source?: string }[]>;
  sectionCatalog: { key: string; name: string }[];
  forecastNumbers: { initial: number | null; actual: number; basis: "initial" | "actual" | null; dealAmount: number };
  settings: { title: string | null; phased: boolean; povPrice: number | null; povDays: number | null; povScope: string | null };
  lines: { id: string; product: string; unit: string | null; qty: number; list_price: number; discount_pct: number; recurring: boolean }[];
  forecast: { dealAmount: number; quoteAnnual: number; inSync: boolean };
  gates: { send: string | null; sendApprovedBy: string | null; discount: string | null; discountApprovedBy: { name: string | null; reason: string | null } | null };
  suggestedRecipients: { name: string; title: string | null }[];
  versions: { version: number; truth: number; sentAt: string | null }[];
  activity: null | { version: number; format: "one" | "full"; sentAt: string | null; truth: number; opens: number; people: number;
    recipients: { name: string; title: string | null; token: string; sharedBy: string | null; opened: boolean }[];
    heat: { key: string; name: string; reads: number; who: string[] }[]; feed: { when: string | null; what: string; kind: string }[]; moves: { text: string; to: string | null; kind: string }[] };
}
export interface ProposalList {
  proposals: { id: string; dealId: string; dealName: string; accountName: string | null; owner: string; annual: number; truth: number;
    claims: { said: number; ours: number; missing: number }; stage: number;
    sent: { version: number; sentAt: string | null; opens: number; people: number } | null;
    recipients: { name: string; title: string | null; sharedBy: string | null; opened: boolean }[];
    pages: { key: string; name: string; reads: number; who: string[] }[];
    question: string | null; move: string | null }[];
  startable: { id: string; name: string; amount: number; ready: number; verified: number; total: number; missing: string[] }[];
}
export interface BuyerProposal {
  content: { format?: "one" | "full"; brand?: Brand; facts?: ProposalFacts; sections?: ResolvedSection[]; segs?: Record<string, { text: string }[]>;
    title?: string; preparedFor?: string };
  version: number; format: "one" | "full"; accountName: string; sentAt: string; recipient: { name: string; title: string | null };
}
export interface BrandingData extends Brand { discountLimit: number; sendLine: number; library: { id: string; kind: "story" | "security" | "team" | "terms" | "custom"; title: string; body: string; stat: string | null; required: boolean }[] }

export type Zone = "press" | "protect" | "build" | "park";
export interface AccountsHome {
  scope: "mine" | "all"; isLead: boolean; headline: string;
  stats: { whiteSpace: number; accounts: number; truth: number; truthChange: number; trend: number[]; moved: number; singleThreaded: number };
  accounts: { id: string; name: string; owner: string | null; truth: number; momentum: number; zone: Zone; quietDays: number | null; customer: boolean; trend: number[]; whiteSpace: number; openAmount: number; voices: number; gap: string | null; next: string; deals: { id: string; name: string; amount: number; stageLabel: string; question: string }[] }[];
  /** Open deals with no company on them. */ loose: number;
  moving: { accountId: string; account: string; tag: string; tone: "accent" | "amber" | "red" | "green"; text: string }[];
}
export interface BetPerson { name: string; title: string | null; why: string; contacted: boolean; email: string | null; url: string | null }
export interface PlayMove { id: string | null; text: string; due: string | null; who: string | null; done: boolean; from: "yours" | "shared" | "auto"; agreed: boolean; canChange: boolean }
export interface GuideBet {
  /** What we'd sell and to whom. */ title: string; place: { unit: string; productId: string | null; product: string } | null; amount: number | null; amountFrom: AmountFrom | null; date: string; /** Nobody gave this date yet. */ pencilled: boolean; moves: PlayMove[];
  id: string; unit: string; statement: string; whyNow: Backed | null; reasons: Backed[]; against: Against[]; label: BetLabel; stage: BetStage; byHand: boolean; saved: boolean;
  product: { id: string; name: string } | null; deal: { id: string; name: string; amount: number; mine: boolean } | null; person: string | null; titles: string[];
  approach: { tailored: boolean; people: BetPerson[]; opener: string; whyOpener: string; avoid: string[]; followUps: { share?: string; second?: string; change?: string } };
  outreach: { step: OutreachKey; sent: number; dueAt: string | null; due: boolean; wrote: boolean; startedAt: string | null; days: { step: OutreachKey; day: number }[] };
  touches: { id: string; kind: "sent" | "warm" | "replied"; outcome: "talked" | "referred" | "no" | null; person: string | null; referredTo: string | null; note: string | null; at: string; canUndo: boolean }[];
  said: { who: string | null; text: string; at: string; confirmed: boolean }[]; changed: { headline: string; changes: string[] } | null; contradicted: boolean;
  ahead: AheadStep[]; next: { key: string; ask: string; why: string } | null;
}
export interface Guide {
  account: { id: string; name: string; website: string | null }; motion: Motion; profile: { id: string; name: string; products: { id: string; name: string }[] } | null; profiles: { id: string; name: string }[];
  owned: { product: string; unit: string }[]; research: Partial<Record<"company" | "people" | "signals" | "pasted", { at: string; sources: number }>>; pasted: string;
  learned: { found: Backed[]; missing: string[] } | null; fitStale: boolean; parkedAt: string | null; bets: GuideBet[]; chosenId: string | null; currentId: string | null; openDeals: { id: string; name: string }[];
  people: { name: string; title: string | null; contacted: boolean }[]; move: { step: GuideStep; move: string; why: string; letGo: { tries: number; people: number } | null };
  canSetWebsite: boolean; canEdit: boolean; claude: boolean;
  /** Play ids in date order. */ plays: string[]; goal: Goal; quarters: PlanQuarter[]; ideas: { unit: string; productId: string | null; product: string; amount: number | null; why: string | null }[];
}
export interface AccountMapCell { unit: string; productId: string | null; product: string; status: SpaceStatus; amount: number; why: string | null; source: { title: string | null; url: string | null } | null; against: string | null; question: string | null; setByHand: boolean; typical: number | null; deal: { id: string; name: string; amount: number } | null; playId: string | null }
export interface AccountMap {
  account: { id: string; name: string }; headline: string; teams: { name: string; note: string | null; people: string[] }[]; products: { id: string | null; name: string }[]; /** What else we sell, with nothing mapped yet. */ others: { id: string; name: string }[]; cells: AccountMapCell[];
  totals: { owned: number; deals: number; dealCount: number; open: number; notPlaced: number }; deals: { id: string; name: string; amount: number }[]; unplaced: { id: string; name: string; amount: number }[];
  people: { name: string; title: string | null; role: string | null; contacted: boolean }[]; signals: { headline: string; source: string; occurred_at: string; person_name: string | null }[]; seller: string | null; canEdit: boolean;
}
export interface DealsHome {
  scope: "mine" | "quarter" | "team"; isLead: boolean; headline: string; total: number;
  cats: { key: "commit" | "best_case" | "pipeline"; call: number; backed: number }[];
  stages: { key: string; label: string }[];
  counts: { moved: number; slipping: number; stuck: number };
  pattern: { text: string; ask: string } | null;
  deals: { id: string; name: string; owner: string; mine: boolean; amount: number; buyer: BuyerNow; apart: SidesApart | null; stage: string; stageLabel: string; closeDate: string | null; closeLabel: string | null; daysToClose: number | null;
    call: "commit" | "best_case" | "pipeline" | "omit"; evidence: "commit" | "best_case" | "pipeline"; truth: number; daysInStage: number | null; quietDays: number | null; isNew: boolean; movedThisWeek: boolean; stuck: boolean }[];
  slips: { id: string; name: string; amount: number; why: string; ask: string }[];
  feed: { dealId: string; deal: string; text: string; tone: "green" | "accent" | "red" }[];
}

export interface MoneyStep { gate: number; name: string; count: number; amount: number; medianDays: number | null; deals: { id: string; name: string; amount: number }[] }
export interface StepsHome { open: number; count: number; stageSteps: MoneyStep[]; buyerSteps: MoneyStep[]; apart: { count: number; amount: number; deals: { id: string; name: string; amount: number; line: string }[] } }
/** Everything one company's page is made of, besides the deal that's open on it. */
export interface CompanyHome {
  account: { id: string; name: string; website: string | null; owner: string | null } | null; name: string;
  deals: { id: string; name: string; amount: number; stageLabel: string; isClosed: boolean; isWon: boolean; owner: string; mine: boolean; /** A CRM keeps this deal. */ inCrm: boolean; closeDate: string | null; question: string | null }[];
  /** The play each deal grew from. */ plays: { id: string; dealId: string }[];
  customer: { arr: number; renewalDate: string | null; daysToRenewal: number | null; csm: string | null; pulse: number; band: string; promises: { text: string; today: string | null; status: string; source: string }[]; next: { title: string; why: string; ask: string } | null;
    since: string | null; /** What the buyer confirmed before they signed, word for word. */ because: { question: string; quote: string; who: string | null; at: string }[]; csmId: string | null; canEdit: boolean; csms: { id: string; name: string }[] } | null;
  dates: { total: number; done: number; next: { text: string; due: string | null } | null; dealId: string | null; steps: SharedStep[]; apart: string | null } | null;
  proposals: { id: string; dealId: string; sent: boolean }[];
  canLink: boolean;
  /** The admin lets deals start here, and this person sells. */
  canStart: boolean; /** The connected CRM's name. */ crm: string | null;
}
export interface CrmChoices { dealStart: "crm" | "both"; wonCustomer: boolean; wonPromises: boolean; wonToCrm: boolean; peopleToCrm: boolean; canEdit: boolean; crm: string | null }

export interface BuyersHome { team: boolean; count: number; buyers: (BuyerNow & { dealId: string; deal: string; amount: number; owner: string; mine: boolean; apart: SidesApart | null })[] }

// Account personality and the account plan's moves.
export type MoveState = "not" | "asked" | "answered" | "verified";
export type Channel = "email" | "meeting" | "call" | "task";
export interface AskView { id: string; moveKey: string; person: string | null; channel: Channel; text: string; status: "asked" | "answered" | "verified" | "reopened"; askedAt: string; askedBy: string | null; answer: string | null; answerFrom: string | null; answeredAt: string | null; crmTaskId: string | null;
  /** Logged and saved on the deal, but nothing from the buyer backs it yet. */
  toConfirm: boolean; dealId: string | null }
export interface MoveItem {
  key: string; source: "gap" | "trait" | "signal"; chapter: string; title: string; gain: number | null; stake: string; atRisk: boolean; sprint: boolean;
  usual: string | null; why: string | null; person: string | null; channel: "email" | "meeting" | "call" | null; subject: string | null; ask: string | null;
  state: MoveState; lastAsk: AskView | null;
}
export interface PersonalityTrait { id: string; kind: string; term: string; text: string; state: "confirmed" | "expected" | "different" | "unknown"; evidence: string; fromNode: string }
export interface MovesData {
  account: { id: string; name: string }; deal: { id: string; name: string; amount: number } | null; truth: number; available: number;
  personality: { label: string; node: string; chain: { id: string; name: string; level: string }[]; confidence: number | null; confirmed: boolean; traits: PersonalityTrait[];
    warnings: { kind: "timing" | "cycle"; text: string; traitId: string | null }[] } | null;
  people: { name: string; title: string | null; role: string | null; contacted: boolean; email: string | null }[];
  moves: MoveItem[]; inFlight: AskView[]; nextCall: { subject: string | null; at: string; kind: string } | null; hubspot: boolean; canSeeEngine: boolean;
}
export interface WaitingAsks { asks: { id: string; accountId: string; account: string; person: string | null; channel: Channel; text: string; days: number; nudge: string }[] }

export interface ResolvedTrait extends PersonalityTrait { key: string; strength: string; origin: string; source: string | null; uses: string[]; minSize: number | null }
export interface EngineData {
  account: { id: string; name: string; industry: string | null; employees: number | null; size_value: number | null; website: string | null };
  classification: { confidence: number; clues: { src: string; text: string }[]; options: { nodeId: string; name: string; confidence: number }[]; confirmed_by: string | null } | null;
  node: { id: string; name: string } | null; chain: { id: string; name: string; level: string }[]; label: string | null;
  inherited: { total: number; byLevel: { name: string; n: number }[]; yours: number };
  states: Record<string, number>; traits: ResolvedTrait[]; moves: { id: string; title: string }[];
  warnings: { kind: string; text: string }[]; norms: { cycleMonths?: [number, number]; groupSize?: [number, number]; pilot?: string; note?: string };
  benchmarks: { source: "yours" | "research"; closed: number; winRate: number | null; cycleMonths: [number, number] | number | null; pilotShare: number | null; note: string } | null;
}
export interface ClassificationQueue { accounts: { id: string; name: string; owner: string | null; confidence: number; current: string | null; options: { nodeId: string; name: string; confidence: number }[] }[]; total: number }
export interface VerticalSuggestion { traitId: string; nodeId: string; node: string; text: string; head: string; detail: string; cta: string }
export interface VerticalsData {
  stats: { verticals: number; sectors: number; covered: number | null; unsure: number; drafts: string[]; suggestions: number; proposedTerms: number };
  nodes: { id: string; parentId: string | null; name: string; level: "sector" | "vertical" | "sub"; status: "draft" | "published"; traits: number; accounts: number; drafts: number; yours: boolean }[];
  suggestions: VerticalSuggestion[];
}
export interface VerticalDetail {
  node: { id: string; name: string; level: string; status: "draft" | "published"; draftStep: number; version: number; naics: string[]; synonyms: string[]; sizeUnit: string | null;
    norms: { cycleMonths?: [number, number]; pilot?: string }; origin: string; publishedAt: string | null };
  path: string[]; inheritedCount: number;
  traits: { id: string; kind: string; term: string; termId: string | null; termProposed: boolean; text: string; strength: string; minSize: number | null; source: string | null; origin: string; status: "draft" | "accepted" | "dropped"; changesParent: boolean }[];
  plays: { id: string; triggerKey: string; product: string; opener: string }[]; triggers: { key: string; text: string }[];
  impact: { accounts: string[]; reps: number; traits: number; triggers: number }; suggestions: VerticalSuggestion[]; canDraft: boolean;
}
