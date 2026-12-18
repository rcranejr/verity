/** Typed client for the Verity API. Every request carries the signed-in user's token. */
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
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init?.headers ?? {}) },
  });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) { session.clear(); window.dispatchEvent(new Event("verity:signed-out")); }
    throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`, body?.problems);
  }
  return body as T;
}

export type Role = "rep" | "manager" | "vp" | "revops" | "admin";
export interface Me { id: string; name: string; email: string; role: Role; manager_id: string | null }
export interface DealSummary { id: string; name: string; owner_name: string; amount: number; stage: string; close_date: string | null; is_closed: boolean; is_won: boolean; truthScore: number }
export type QuestionStatus = "verified" | "claimed" | "missing" | "at_risk";
export interface Truth { score: number; questions: { key: string; status: QuestionStatus; value: number }[]; byMethodology: Record<string, number> }
export interface Evidence { id: string; question_key: string; status: "verified" | "claimed" | "contradicted"; source_type: string; source_ref: string; speaker: string | null; quote: string | null; summary: string; occurred_at: string; created_by: string }
export interface DealRoom { deal: DealSummary & { owner_id: string }; truth: Truth; evidence: Evidence[]; calls: { id: string; source: string; title: string; occurred_at: string }[] }
export interface Numbers { worst: number; commit: number; best: number }
export type Category = "closed" | "commit" | "best_case" | "pipeline" | "omit";
export interface ForecastDeal { id: string; name: string; amount: number; stage: string; truthScore: number; isClosed: boolean; isWon: boolean; repCategory: Category | null; crmCategory: Category; evidenceCategory: Category }
export interface CurrentForecast { quarter: { fiscalYear: number; quarter: number }; checkpoint: number; deals: ForecastDeal[]; crm: Numbers; evidence: Numbers; noteThreshold: number }
export interface Submission { checkpoint_week: number; worst_case: number; commit_amount: number; best_case: number; crm_numbers: Numbers; evidence_numbers: Numbers; note: string | null; submitted_at: string }
export const CATEGORY_LABELS: Record<Category, string> = { closed: "Closed", commit: "Commit", best_case: "Best case", pipeline: "Pipeline", omit: "Omit" };
export interface AdminUser { id: string; email: string; name: string; role: Role; manager_id: string | null; active: boolean }

export const money = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
export const moneyK = (n: number) => (Math.abs(n) >= 1_000_000 ? `$${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M` : `$${Math.round(n / 1000)}K`);
export const QUESTION_LABELS: Record<string, string> = {
  why_change: "Why change?", worth: "What is it worth?", decider: "Who decides and pays?", champion: "Who is fighting for us?",
  process: "How do they buy?", criteria: "What will they judge us on?", competition: "Who else are we up against?", why_now: "Why now?",
};
export const STATUS_LABELS: Record<string, string> = { verified: "Verified", claimed: "Claimed", missing: "Missing", at_risk: "At risk", contradicted: "Contradicted" };
