/**
 * Today: the rep's home screen. Ranks the few actions that most move the rep's number,
 * and builds a pre-call brief for each meeting from the deal's evidence and account plan.
 * Everything here is rules, not AI, so the ranking is explainable and the same every time.
 */
import { QUESTIONS, type QuestionKey } from "./dealTruth.js";
import { evidenceGain } from "./momentum.js";

/** Default playbook: the question to ask when a Deal Proof answer is missing or at risk. Editable later in Playbook Studio. */
export const DEFAULT_ASKS: Record<QuestionKey, string> = {
  decider: "Who signs off on an investment like this, and when can we meet them together?",
  worth: "A year from now, how would you measure this in dollars?",
  why_now: "What happens to your team if this slips to next quarter?",
  process: "Walk me through what happens between your yes and a signed contract. Who's involved, and how long does legal usually take?",
  champion: "Who else inside wants this as much as you do?",
  competition: "What else are you considering, including doing nothing?",
  criteria: "What matters most to you?",
  why_change: "What happens if you do nothing about this?",
};
/** Which gap to close first when several are open: the order the buyer works through them (see buyerPath.ts). */
export const GAP_PRIORITY: QuestionKey[] = ["why_change", "criteria", "decider", "champion", "worth", "process", "why_now", "competition"];

export type GapStatus = "verified" | "claimed" | "missing" | "at_risk";
export interface TruthQuestion { key: QuestionKey; status: GapStatus; value?: number }

const label = (k: QuestionKey) => QUESTIONS.find((q) => q.key === k)!.label;

/** Open gaps in priority order: at risk first, then missing, then claimed but not confirmed by the buyer. */
export function openGaps(questions: TruthQuestion[]): TruthQuestion[] {
  const rank: Record<GapStatus, number> = { at_risk: 0, missing: 1, claimed: 2, verified: 9 };
  return questions
    .filter((q) => q.status !== "verified")
    .sort((a, b) => rank[a.status] - rank[b.status] || GAP_PRIORITY.indexOf(a.key) - GAP_PRIORITY.indexOf(b.key));
}

export type ActionKind = "close_gap" | "follow_up" | "crm_updates" | "re_engage" | "submit_forecast" | "plan";

export interface TodayAction {
  kind: ActionKind;
  context: string;      // e.g. "Ridgeline · $184K"
  title: string;
  detail: string;
  link: string;
  button: string;
  value: number;        // dollars this action protects or moves; used only for ranking
  why: string;          // why it ranked where it did, in plain English
  worth: number;        // evidence-backed dollars a buyer answer adds (0 when the move protects rather than adds)
  atStake: number;      // the deal or deals this move touches
  dealId: string | null;
  questionKey: QuestionKey | null;
  ask: string | null;   // the exact question to ask, when there is one
}

export interface TodayDeal {
  id: string;
  name: string;
  amount: number;
  closeDate: string | null;
  repCategory: string | null;
  evidenceCategory: string;
  questions: TruthQuestion[];
  recentActivities: number;
  accountId: string | null;
  planStatus: "none" | "draft" | "ready";
}

export interface TodayInput {
  now: Date;
  deals: TodayDeal[];                                   // the rep's open deals this quarter
  followUps: { id: string; dealName: string; amount: number; meetingTitle: string; nextSteps: number }[];
  pendingUpdates: { count: number; fields: string[]; amount: number };
  forecast: { checkpoint: number; submitted: boolean; atStake: number } | null;
}

const kfmt = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M` : `$${Math.round(n / 1000)}K`);
const daysUntil = (date: string | null, now: Date) => (date ? Math.round((new Date(date).getTime() - now.getTime()) / 86_400_000) : 999);

export function buildActions(input: TodayInput): TodayAction[] {
  const out: TodayAction[] = [];
  const { now } = input;

  if (input.forecast && !input.forecast.submitted) {
    out.push({
      kind: "submit_forecast", context: `Forecast · week ${input.forecast.checkpoint}`,
      title: `Submit your week ${input.forecast.checkpoint} call`, detail: "Your manager rolls it up today. Worst, commit and best, against the evidence.",
      link: "/forecast", button: "Open forecast", value: input.forecast.atStake * 0.5,
      why: "An open forecast checkpoint that hasn't been submitted",
      worth: 0, atStake: input.forecast.atStake, dealId: null, questionKey: null, ask: null,
    });
  }

  for (const d of input.deals) {
    const urgency = daysUntil(d.closeDate, now) <= 30 ? 1 : 0.6;
    const weight = d.repCategory === "commit" ? 1 : d.repCategory === "best_case" ? 0.6 : 0.3;
    const gaps = openGaps(d.questions);
    const gap = gaps[0];
    if (gap && d.repCategory !== "omit") {
      const backed = d.evidenceCategory === "commit" ? 0.3 : 1;
      const only = gaps.length === 1;
      out.push({
        kind: "close_gap", context: `${d.name} · ${kfmt(d.amount)}`,
        title: `${gap.status === "at_risk" ? "Resolve" : "Close the gap on"} "${label(gap.key)}"`,
        detail: `${only ? `"${label(gap.key)}" is the only gap left` : `${gaps.length} questions aren't confirmed by the buyer; this one matters most`}${d.repCategory === "commit" && d.evidenceCategory !== "commit" ? ", and it's why the evidence doesn't back your Commit" : ""}. Ask: "${DEFAULT_ASKS[gap.key]}"`,
        link: `/deals/${d.id}`, button: "Open deal", value: d.amount * weight * urgency * backed,
        why: `${kfmt(d.amount)} deal in your ${d.repCategory?.replace("_", " ") ?? "pipeline"}${urgency === 1 ? ", closing within 30 days" : ""}`,
        worth: evidenceGain(d.amount, gap.value ?? 0), atStake: d.amount, dealId: d.id, questionKey: gap.key, ask: DEFAULT_ASKS[gap.key],
      });
    }
    if (d.recentActivities === 0 && (d.repCategory === "commit" || d.repCategory === "best_case")) {
      out.push({
        kind: "re_engage", context: `${d.name} · ${kfmt(d.amount)}`,
        title: "Get back in front of the buyer", detail: "No calls, emails or meetings in the last 14 days on a deal you're counting on.",
        link: `/deals/${d.id}`, button: "Open deal", value: d.amount * weight * 0.9,
        why: "A forecast deal with no recent activity",
        worth: 0, atStake: d.amount, dealId: d.id, questionKey: null, ask: null,
      });
    }
    if (d.accountId && d.planStatus !== "ready" && d.amount >= 100_000 && d.repCategory === "commit") {
      out.push({
        kind: "plan", context: `${d.name} · ${kfmt(d.amount)}`,
        title: d.planStatus === "none" ? "Start the account plan" : "Finish the account plan",
        detail: "Your biggest deals need a plan the proposal can be built from.", link: `/accounts/${d.accountId}`, button: "Open plan",
        value: d.amount * 0.2, why: "A large commit deal without a ready account plan",
        worth: 0, atStake: d.amount, dealId: d.id, questionKey: null, ask: null,
      });
    }
  }

  for (const f of input.followUps) {
    out.push({
      kind: "follow_up", context: `${f.dealName} · ${kfmt(f.amount)}`,
      title: `Send the recap from ${f.meetingTitle}`,
      detail: `Draft ready${f.nextSteps ? `, with the ${f.nextSteps} next step${f.nextSteps === 1 ? "" : "s"} they agreed to` : ""}.`,
      link: `/follow-ups/${f.id}`, button: "Review draft", value: f.amount * 0.8,
      why: "A recap is worth most within a day of the meeting",
      worth: 0, atStake: f.amount, dealId: null, questionKey: null, ask: null,
    });
  }

  if (input.pendingUpdates.count > 0) {
    const n = input.pendingUpdates.count;
    out.push({
      kind: "crm_updates", context: `CRM · ${n} update${n === 1 ? "" : "s"}`,
      title: "Approve the fields Selverity filled from your calls",
      detail: `${[...new Set(input.pendingUpdates.fields)].join(", ")}. About ${Math.max(10, n * 7)} seconds.`,
      link: "#crm-updates", button: "Review", value: input.pendingUpdates.amount * 0.25,
      why: "Keeps your CRM, and your manager's view, accurate without typing",
      worth: 0, atStake: input.pendingUpdates.amount, dealId: null, questionKey: null, ask: null,
    });
  }

  return out.sort((a, b) => b.value - a.value);
}

export interface BriefInput {
  dealName: string;
  stage: string;
  questions: TruthQuestion[];
  contradictions: { summary: string; speaker: string | null }[];
  competition: string[];
  stakeholders: { name: string; title: string | null; role: string | null; visionConfirmed: boolean }[];
  openSteps: string[];
  isNewDeal: boolean;
}

export interface Brief { goal: string; questions: { key: QuestionKey; label: string; ask: string }[]; risks: string[] }

/** The goal for a meeting is the biggest open gap; the questions are the playbook asks for the top gaps. */
export function meetingBrief(b: BriefInput): Brief {
  const gaps = openGaps(b.questions);
  const top = gaps.slice(0, 2);
  let goal: string;
  if (b.isNewDeal || gaps.filter((g) => g.status === "missing").length >= 5) {
    goal = "New deal. Find the pain in their words, and who else feels it.";
  } else if (top[0]) {
    goal = `Leave with a buyer answer to "${label(top[0].key)}"${top[0].status === "at_risk" ? ". What the buyer said contradicts what's in the CRM" : ""}.`;
  } else {
    goal = "Every question is buyer-confirmed. Confirm the close plan and the date.";
  }
  const risks: string[] = [];
  for (const c of b.contradictions) risks.push(`${c.speaker ? `${c.speaker}: ` : ""}${c.summary}`);
  for (const c of b.competition) risks.push(`Competition: ${c}`);
  const unknown = b.stakeholders.filter((s) => !s.role || s.role === "unknown");
  if (unknown.length) risks.push(`Role not confirmed: ${unknown.map((s) => `${s.name}${s.title ? ` (${s.title})` : ""}`).join(", ")}`);
  const notAligned = b.stakeholders.filter((s) => s.role && ["champion", "economic_buyer"].includes(s.role) && !s.visionConfirmed);
  if (notAligned.length) risks.push(`Hasn't confirmed the vision: ${notAligned.map((s) => s.name).join(", ")}`);
  const qs = (b.isNewDeal ? (["why_change", "worth", "champion"] as QuestionKey[]).map((key) => ({ key })) : top.length ? top : [])
    .map((q) => ({ key: q.key, label: label(q.key), ask: DEFAULT_ASKS[q.key] }));
  return { goal, questions: qs, risks };
}

/** The start and end of "today" in the user's time zone, as UTC instants. */
export function zonedDayBounds(now: Date, timeZone: string): { start: Date; end: Date; label: string } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const y = get("year"), m = get("month"), d = get("day");
  const offsetAt = (utc: Date) => {
    const p = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(utc);
    const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
    return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - utc.getTime();
  };
  const midnight = (yy: number, mm: number, dd: number) => {
    const guess = new Date(Date.UTC(yy, mm - 1, dd));
    return new Date(guess.getTime() - offsetAt(new Date(guess.getTime() - offsetAt(guess))));
  };
  const start = midnight(y, m, d);
  const end = midnight(y, m, d + 1);
  const label = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", month: "long", day: "numeric" }).format(now);
  return { start, end, label };
}
