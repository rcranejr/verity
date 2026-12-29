import type { CustomFieldDef, SalesStage } from "./customLayer.js";
import { QUESTION_KEYS } from "./dealTruth.js";
import { SCREEN_QUESTION_LABELS, screenFields, type ScreenField, type ScreenFieldType, type ScreenOf } from "./screens.js";

/**
 * Every kind of record a customer's own app can list. `apps/api/src/records.ts` reads each one under the viewer's own
 * row-level security, so a source here never widens what anyone sees.
 */
export interface RecordSource {
  key: ScreenOf; label: string; one: string; about: string;
  /** Words that mean it, when Claude isn't connected. */
  words: RegExp;
  /** Shown when nobody chose columns. */
  columns: string[];
  sort: { field: string; dir: "asc" | "desc" };
  /** What a board groups by when nobody said. */
  group: string;
}
const src = (key: ScreenOf, label: string, one: string, about: string, words: RegExp, columns: string[], sort: [string, "asc" | "desc"], group: string): RecordSource => ({ key, label, one, about, words, columns, sort: { field: sort[0], dir: sort[1] }, group });

export const RECORD_SOURCES: RecordSource[] = [
  src("deals", "Deals", "deal", "deals, with where the buyer stands on each question", /\b(deals?|opportunit(?:y|ies)|pipeline)\b/i, ["account", "owner", "amount", "stage", "close_date"], ["amount", "desc"], "stage"),
  src("proposals", "Proposals", "proposal", "proposals and quotes, with their summaries and how far each has got", /\b(proposals|quotes)\b|\bproposal (?:summar|status|title|price|total)/i, ["owner", "p.annual", "p.status"], ["p.annual", "desc"], "p.status"),
  src("accounts", "Accounts", "account", "companies, with their open pipeline and when we last heard from them", /\b(accounts|companies|prospects)\b/i, ["owner", "amount", "open_deals", "heard"], ["amount", "desc"], "owner"),
  src("people", "People", "person", "the buyer's people on each account plan, and their role in the decision", /\b(people|contacts|stakeholders)\b/i, ["title", "role", "account"], ["account", "asc"], "role"),
  src("meetings", "Meetings and activity", "activity", "meetings, calls and emails, past and coming up", /\b(meetings|activit(?:y|ies)|calendar|calls|emails)\b/i, ["kind", "when", "deal", "owner"], ["when", "desc"], "kind"),
  src("evidence", "What buyers said", "quote", "the buyer's own words and what reps logged, each marked confirmed or to confirm", /\b(evidence|buyer'?s? (?:quotes|words)|what (?:the )?buyers? said)\b/i, ["question", "state", "who", "deal", "when"], ["when", "desc"], "question"),
  src("asks", "Questions to buyers", "question", "questions we've put to people at an account, and their replies", /\b(questions (?:to|for|we asked) (?:the )?buyers?|open questions|asks)\b/i, ["who", "state", "answer", "account", "when"], ["when", "desc"], "state"),
  src("promises", "Promises", "promise", "what we or the buyer promised to do, and by when", /\b(promises|commitments|to.?dos?|tasks)\b/i, ["who", "due", "state", "deal"], ["due", "asc"], "state"),
  src("steps", "Mutual plan steps", "step", "steps agreed with the buyer on the mutual plan", /\b(mutual plan steps|plan steps|mutual plans?|close plan steps)\b/i, ["account", "due", "state", "agreed"], ["due", "asc"], "state"),
  src("signals", "Buying signals", "signal", "news and changes at an account worth acting on", /\b(buying signals|signals|triggers|news)\b/i, ["account", "kind", "when", "opener"], ["when", "desc"], "kind"),
  src("customers", "Customers", "customer", "current customers: yearly revenue, health and renewal", /\b(customers|renewals|customer health|churn)\b/i, ["amount", "renewal", "health", "state", "csm"], ["renewal", "asc"], "state"),
  src("customer_promises", "Promises to customers", "promise", "what a customer was promised when they bought, and whether it's proven", /\b(promises to customers|customer promises|value delivered)\b/i, ["account", "today", "state", "amount"], ["state", "asc"], "state"),
  src("expansion", "Expansion signals", "signal", "chances to grow a customer", /\b(expansion(?: signals| opportunities)?|upsells?)\b/i, ["account", "amount", "state", "quote"], ["amount", "desc"], "state"),
  src("se_requests", "SE requests", "request", "requests for a solutions engineer's help", /\b(se requests|demo requests|requests for (?:se|demo) help)\b/i, ["kind", "deal", "state", "due", "assigned"], ["due", "asc"], "state"),
  src("tech", "Technical win items", "item", "what has to be true technically for each deal to close", /\b(tech(?:nical)? win(?: items| checklists?)?)\b/i, ["deal", "state", "detail"], ["deal", "asc"], "state"),
  src("recaps", "Recap drafts", "recap", "follow-up emails drafted after calls", /\b(recaps?(?: drafts)?|follow.?ups)\b/i, ["deal", "state", "when"], ["when", "desc"], "state"),
];
export const recordSource = (k?: string | null) => RECORD_SOURCES.find((s) => s.key === (k ?? "deals")) ?? RECORD_SOURCES[0]!;

const f = (key: string, label: string, type: ScreenFieldType = "text", more: Partial<ScreenField> = {}): ScreenField => ({ key, label, type, ...more });
const pick = (key: string, label: string, options: [string, string][], more: Partial<ScreenField> = {}) => f(key, label, "choice", { options: options.map(([k, l]) => ({ key: k, label: l })), ...more });
const PROOF: [string, string][] = [["verified", "Confirmed"], ["claimed", "To confirm"], ["at_risk", "At risk"], ["missing", "Missing"]];
const mine = (label = "Mine") => f("mine", label, "boolean");
const deal = f("deal", "Deal"), account = f("account", "Account"), owner = f("owner", "Owner");

const FIELDS: Partial<Record<ScreenOf, ScreenField[]>> = {
  accounts: [f("name", "Account"), owner, mine("My own accounts"), f("website", "Website"), f("amount", "Open pipeline", "money"), f("open_deals", "Open deals", "number"), f("heard", "Last heard from", "date")],
  people: [f("name", "Name"), f("title", "Title"), pick("role", "Role", [["champion", "Champion"], ["economic_buyer", "Economic buyer"], ["influencer", "Influencer"], ["blocker", "Blocker"], ["unknown", "Not known yet"]]),
    f("known", "Role checked by the rep", "boolean"), account, owner, mine("On my own accounts")],
  meetings: [f("name", "What"), pick("kind", "Kind", [["meeting", "Meeting"], ["call", "Call"], ["email", "Email"], ["task", "Task"]]), f("when", "When", "date"), deal, account, owner, mine("My own")],
  evidence: [f("name", "What was said"), pick("question", "About", QUESTION_KEYS.map((k) => [k, SCREEN_QUESTION_LABELS[k]])), pick("state", "Proof", PROOF, { proof: true }), f("who", "Who said it"), f("when", "When", "date"), deal, account, owner, mine("On my own deals")],
  asks: [f("name", "Question"), f("who", "Who we asked"), pick("state", "Status", [["asked", "Asked"], ["answered", "Answered"], ["verified", "Confirmed"], ["reopened", "Reopened"]]), f("answer", "Their reply"), account, f("when", "Asked", "date"), owner, mine("Asked by me")],
  promises: [f("name", "Promise"), f("who", "Who"), pick("side", "Whose", [["ours", "Ours"], ["buyer", "The buyer's"]]), f("due", "Due", "date"), pick("state", "Status", [["open", "Open"], ["kept", "Kept"], ["dropped", "Dropped"]]), deal, mine("Mine")],
  steps: [f("name", "Step"), account, f("owners", "Who"), f("due", "Due", "date"), pick("state", "Status", [["planned", "Planned"], ["proposed", "Proposed"], ["in_progress", "In progress"], ["done", "Done"]]), f("agreed", "Buyer agreed", "boolean"), owner, mine("On my own accounts")],
  signals: [f("name", "Signal"), account, pick("kind", "Kind", [["person_move", "Someone moved"], ["trigger", "Trigger"], ["initiative", "Initiative"], ["risk", "Risk"]]), f("when", "When", "date"), f("detail", "Detail"), f("opener", "How to open"), owner, mine("On my own accounts")],
  customers: [f("name", "Customer"), f("amount", "Yearly revenue", "money"), f("renewal", "Renewal date", "date"), f("health", "Health score", "number"), pick("state", "Renewal", [["not_started", "Not started"], ["discussed", "Discussed"], ["terms_agreed", "Terms agreed"], ["sent", "Sent"], ["signed", "Signed"]]),
    f("csm", "CSM"), f("next", "Next move"), f("sponsor", "Sponsor"), f("tickets", "Open tickets", "number"), owner, mine("Mine")],
  customer_promises: [f("name", "Promise"), account, f("today", "Where it is today"), pick("state", "Status", [["open", "Open"], ["delivered", "Delivered"], ["proven", "Proven"], ["at_risk", "At risk"]]), f("amount", "At risk", "money"), f("source", "Where it came from")],
  expansion: [f("name", "Signal"), account, f("amount", "Worth", "money"), pick("state", "Status", [["open", "Open"], ["handed", "Handed over"], ["drafted", "Drafted"], ["dismissed", "Dismissed"]]), f("quote", "What they said"), f("source", "Source")],
  se_requests: [f("name", "Request"), pick("kind", "Kind", [["demo", "Demo"], ["security", "Security review"], ["integration", "Integration"], ["poc", "Proof of concept"], ["rfp", "RFP"], ["other", "Other"]]), deal, pick("state", "Status", [["open", "Open"], ["taken", "Taken"], ["done", "Done"]]), f("due", "Needed by", "date"), f("owner", "Asked by"), f("assigned", "Taken by"), mine("Asked or taken by me")],
  tech: [f("name", "Item"), deal, pick("state", "Proof", PROOF, { proof: true }), f("detail", "Detail"), owner, mine("On my own deals")],
  recaps: [f("name", "Subject"), deal, pick("state", "Status", [["draft", "Draft"], ["sent", "Sent"], ["dismissed", "Dismissed"]]), f("when", "Drafted", "date"), owner, mine("On my own deals")],
};

/** What a record of each kind can show, the customer's own fields included. */
export function sourceFields(of: ScreenOf | undefined, stages: SalesStage[], custom: CustomFieldDef[]): ScreenField[] {
  if (!of || of === "deals" || of === "proposals") return screenFields(stages, custom);
  return [...(FIELDS[of] ?? []), ...(of === "accounts" ? screenFields(stages, custom).filter((x) => x.key.startsWith("account.")) : [])];
}
