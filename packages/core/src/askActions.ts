import { COMMON, dateInWords, numbersIn, wordsOf } from "./ask.js";
import { MODULES } from "./modules.js";
import { LEADER_ROLES, ROLES } from "./ontology.js";
import { RENEWAL_STAGES } from "./pulse.js";

/**
 * Everything in Selverity a prompt can change. Each entry says what a person may type to reach it, what it needs, and
 * what the card shows. Saving goes through the same route the app's own button uses, so its checks always apply:
 * an entry here never grants anything. `apps/api/src/askActions.ts` finds the records and makes the request.
 */
export type ActionValue = string | number;
export interface ActionField {
  key: string; label: string; type: "text" | "long" | "date" | "number" | "choice";
  /** Value, what the person reads, and the words that mean it. */
  options?: [value: string, label: string, words?: RegExp][];
  optional?: boolean; min?: number; max?: number;
  /** Finds the value in a prompt: the first group is what it says. */
  hint?: RegExp;
}
export interface AskActionDef {
  label: string; about: string; words: RegExp;
  roles?: readonly string[]; feature?: string; vibe?: boolean; /** Only when Claude is connected. */ claude?: boolean;
  /** What the person picks from. Left out when there's nothing to pick. */
  pick?: string; many?: boolean;
  /** One account or deal must be known before the choices can be listed. */
  needs?: "account" | "deal";
  /** Not about a deal or account, so names in the prompt aren't read as one. */
  apart?: boolean;
  /** Completes "I don't see any …". */
  none?: string;
  fields: ActionField[]; button: string;
  /** What the person has to type for a step that locks, is permanent, or goes live for everyone. */
  say?: string; /** The word is only needed for this choice. */ sayFor?: [field: string, value: string];
  note?: string;
}

const LEADS = LEADER_ROLES as readonly string[];
const SELLS = ["rep", ...LEADS];
const text = (key: string, label: string, hint?: RegExp, more: Partial<ActionField> = {}): ActionField => ({ key, label, type: "text", max: 200, hint, ...more });
const long = (key: string, label: string, hint?: RegExp, more: Partial<ActionField> = {}): ActionField => ({ key, label, type: "long", max: 1000, hint, ...more });
const num = (key: string, label: string, hint?: RegExp, more: Partial<ActionField> = {}): ActionField => ({ key, label, type: "number", min: 0, hint, ...more });
const pickOne = (key: string, label: string, options: ActionField["options"], more: Partial<ActionField> = {}): ActionField => ({ key, label, type: "choice", options, ...more });
const date = (key: string, label: string, more: Partial<ActionField> = {}): ActionField => ({ key, label, type: "date", ...more });
const yesNo = (key: string, label: string, yes: RegExp, no: RegExp, more: Partial<ActionField> = {}) => pickOne(key, label, [["no", "No", no], ["yes", "Yes", yes]], more);
const opt = { optional: true };
const AMOUNT = "\\$?\\s*(\\d[\\d,.]*\\s*(?:k|m|thousand|million)?)\\b";
const after = (w: string) => new RegExp(`\\b(?:${w})\\b[^\\d$]{0,20}${AMOUNT}`, "i");
/** The words after "because", "note:" or "said", kept as a note. */
const NOTE = /(?:\bbecause\b|\bnote\b\s*:?|\breason\b\s*:?|:)\s+(.{3,})$/i;
const TO = (w: string) => new RegExp(`\\b(?:${w})\\b[^:]*?(?:\\bto\\b|\\bis\\b|\\bas\\b|:)\\s+(.{2,})$`, "i");
const PLAN_ROLES: ActionField["options"] = [["champion", "Champion", /\bchampion\b/i], ["economic_buyer", "Economic buyer", /\b(economic buyer|decision maker|signs|decider)\b/i],
  ["influencer", "Influencer", /\binfluencer\b/i], ["blocker", "Blocker", /\bblocker\b/i], ["unknown", "Not known yet", /\bunknown\b/i]];
const SOURCES: ActionField["options"] = [["call", "A call", /\bon (a|the|our) call\b/i], ["meeting", "A meeting", /\bin (a|the|our) meeting\b/i], ["email", "An email", /\b(by|in an?) email\b/i], ["document", "A document", /\bdocument\b/i], ["guess", "Our estimate", /\b(guess|estimate)\b/i]];
const COVERAGE: ActionField["options"] = [["full", "We do all of it", /\b(full|fully)\b/i], ["partial", "We do part of it", /\b(partial|partly)\b/i], ["none", "We don't do it", /\b(none|not covered|don'?t cover)\b/i], ["unknown", "Not known yet", /\bunknown\b/i]];
const ROLE_OPTIONS: ActionField["options"] = ROLES.map((r) => [r.key, r.label, new RegExp(`\\b(?:as|to|a|an|the)\\s+(?:an?\\s+)?(?:${r.key}|${r.label})\\b`, "i")]);

const define = <K extends string>(x: Record<K, AskActionDef>) => x;
export const ASK_ACTIONS = define({
  // ---------- Your inbox ----------
  approve_crm: { label: "Approve CRM updates", about: "approve suggested CRM updates that are waiting", words: /^(approve|accept|confirm|ok)\b.*\b(crm|suggested|updates?|(close date|stage|amount|next step) change)\b/i,
    pick: "Updates to approve", many: true, none: "waiting CRM updates", fields: [], button: "Approve", note: "Each one changes the deal here and goes to your CRM." },
  reject_crm: { label: "Reject CRM updates", about: "turn down suggested CRM updates that are waiting", words: /^(reject|decline|dismiss|turn down|ignore)\b.*\b(crm|suggested|updates?|(close date|stage|amount|next step) change)\b/i,
    pick: "Updates to reject", many: true, none: "waiting CRM updates", fields: [], button: "Reject" },
  move_outcome: { label: "Close out a move", about: "say how one of today's moves went", roles: ["rep"], words: /^(mark|finish|complete|close out|check off|log)\b.*\bmoves?\b/i,
    pick: "Move", none: "open moves for today", button: "Save the outcome",
    fields: [pickOne("outcome", "How it went", [["answered", "Done, or they answered", /\b(done|answered|finish|complete|check off)\b/i], ["not_yet", "Not yet", /\bnot yet\b/i], ["new_risk", "New risk", /\brisk\b/i]]), long("note", "Note", NOTE, opt)],
    note: "An answer saves as \"To confirm\" until the buyer says it themselves." },
  debrief: { label: "Meeting debrief", about: "record how a past meeting went", words: /^(log|record|add|save|do|finish)?\s*(the |my |a )?.*\bdebrief\b|^(mark|log)\b.*\bmeeting\b/i,
    pick: "Meeting", none: "recent meetings without a debrief", button: "Save the debrief",
    fields: [pickOne("outcome", "Did you get your answer?", [["yes", "Yes, they answered", /\b(yes|answered|went well|got (it|the answer))\b/i], ["not_yet", "Not yet", /\bnot yet\b/i], ["new_risk", "A new risk came up", /\brisk\b/i]]), long("note", "Note", NOTE, opt)] },
  recap: { label: "Recap draft", about: "edit a recap email draft, or mark it sent or dismissed; Selverity doesn't send it", words: /^(mark|edit|change|dismiss|update|rewrite)\b.*\b(recap|follow.?up)\b/i,
    pick: "Draft", none: "recap drafts waiting", button: "Save the draft",
    fields: [pickOne("status", "Status", [["draft", "Still a draft"], ["sent", "I sent it", /\bsent\b/i], ["dismissed", "Dismiss it", /\bdismiss/i]]), text("subject", "Subject", TO("subject")), long("body", "Message", TO("body|message"), { max: 20000 })],
    note: "Selverity doesn't send email. Send it from your own mailbox, then mark it sent." },
  alerts_read: { label: "Mark alerts read", about: "mark all buyer alerts as read", apart: true, words: /^(mark|clear)\b.*\b(alerts?|notifications?|bell)\b/i, fields: [], button: "Mark all read" },
  alerts: { label: "Notification settings", about: "change the person's own alerts and morning digest", apart: true, words: /^(turn|switch|change|set|stop|start|send me|enable|disable|update)\b.*\b(digest|alerts?|notifications?)\b/i, button: "Save the settings",
    fields: [pickOne("live", "Buyer alerts as they happen", [["no", "Off", /\b(off|stop|disable)\b.*\balerts?\b|\balerts? off\b/i], ["yes", "On", /\b(on|start|enable)\b.*\balerts?\b|\balerts? on\b/i]]),
      pickOne("digest", "Morning digest", [["no", "Off", /\b(off|stop|disable)\b.*\bdigest\b|\bdigest off\b/i], ["yes", "On", /\b(on|start|enable)\b.*\bdigest\b|\bdigest on\b/i]]),
      num("digestHour", "Digest hour (0 to 23)", /\b(?:at|to)\s+(\d{1,2})\b/i, { max: 23 }), pickOne("email", "Send by email", [["no", "Off", /\bemails? off\b|\boff\b.*\bemail\b/i], ["yes", "On", /\bemails? on\b|\bby email\b/i]])] },

  // ---------- The buyer's words ----------
  count_answer: { label: "Confirm the buyer's answer", about: "check a buyer's logged reply against their emails and calls, and count it if it's there", words: /^(confirm|verify|count|approve|accept)\b.*\b(answer|reply|response|evidence|proof|said|words)\b/i,
    pick: "What the buyer said", none: "buyer replies waiting to be confirmed", fields: [], button: "Count their reply", note: "It counts as confirmed when Selverity finds these words in the buyer's emails or calls. Otherwise it stays \"To confirm\", and you can send them a link." },
  ask_answer: { label: "Log a buyer's reply", about: "save the reply to something the person asked a buyer", words: /^(log|record|add|save|paste)\b.*\b(reply|answer|response)\b/i,
    pick: "What you asked", none: "questions waiting for a buyer's reply", button: "Save the reply",
    fields: [long("text", "Their exact words", /["“](.{2,}?)["”]|:\s+([^"“].+)$/i, { max: 4000 }), text("from", "Who said it", /\b(?:from|by)\s+([A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+)?)/)], note: "It stays \"To confirm\" until it's in one of their emails or calls, or they confirm it on a link." },
  ask_reopen: { label: "Reopen a question", about: "reopen a question to a buyer that was answered", words: /^re-?open\b.*\b(ask|question|answer)\b/i, pick: "Question", none: "answered questions to reopen", fields: [], button: "Reopen it" },
  ask_send: { label: "Record an ask", about: "record a question the person is taking to someone at an account, by email, meeting, call or as a CRM task", needs: "account", words: /^(record|log|add|create)\b.*\b(ask|question|task)\b(?!.*\b(reply|answer)\b)/i,
    pick: "What it's for", none: "open gaps to ask about", button: "Record the ask",
    fields: [pickOne("channel", "How", [["email", "Email", /\bemail\b/i], ["meeting", "Meeting", /\bmeeting\b/i], ["call", "Call", /\bcall\b/i], ["task", "Task in the CRM", /\btask\b/i]]), text("personName", "Who", undefined), long("askText", "What you'll ask", /:\s+(.{3,})$/, { max: 2000 })],
    note: "Selverity records it. You send it yourself, except a task, which goes to HubSpot when it's connected." },
  confirm_withdraw: { label: "Withdraw a Buyer Confirm link", about: "stop a Buyer Confirm link from working", words: /^(withdraw|cancel|stop|take back|revoke)\b.*\b(buyer confirm|confirm\w*|link)\b/i, pick: "Link", none: "open Buyer Confirm links", fields: [], button: "Withdraw the link", note: "The buyer won't be able to open it any more." },

  // ---------- Plays and outreach ----------
  play_start: { label: "Start a play", about: "start an outreach play for an account", words: /^(start|open|create|begin|run)\b.*\bplay\b/i, pick: "Account or signal", none: "accounts of yours", fields: [], button: "Start the play" },
  play_status: { label: "Play outcome", about: "mark how an outreach play went", words: /^(mark|log|set|update)\b.*\bplay\b/i, pick: "Play", none: "open plays", button: "Save the outcome",
    fields: [pickOne("status", "How it went", [["sent", "Sent", /\bsent\b/i], ["replied", "They replied", /\brepl(ied|y)\b/i], ["booked", "Meeting booked", /\bbooked\b/i], ["skipped", "Skipped", /\bskip/i]])] },
  play_edit: { label: "Edit a play", about: "change an outreach play's message or contact", words: /^(edit|change|update)\b.*\bplay\b/i, pick: "Play", none: "open plays", button: "Save the play",
    fields: [text("subject", "Subject", TO("subject")), long("body", "Message", TO("body|message"), { max: 4000 }), text("contactName", "Contact", TO("contact"), opt), text("contactEmail", "Contact's email", /([\w.+-]+@[\w-]+\.[\w.-]+)/, opt)] },
  play_rewrite: { label: "Rewrite a play", about: "have Claude rewrite an outreach play's message", claude: true, words: /^(rewrite|redraft|shorten|reword)\b.*\bplay\b/i, pick: "Play", none: "open plays", fields: [long("instruction", "What should change", /\bplay\b[^:]*?(?:to be|to|so|:)\s+(.{3,})$/i, { optional: true, max: 300 })], button: "Rewrite it" },
  outreach: { label: "Log outreach", about: "log an outreach touch or a booked first meeting on an account", words: /^(log|record|mark)\b.*\b(outreach|touch|meeting booked|booked)\b/i, pick: "Account", none: "accounts of yours", button: "Log it",
    fields: [pickOne("outcome", "What happened", [["sent", "Reached out", /\b(outreach|touch|sent)\b/i], ["booked", "Meeting booked", /\bbooked\b/i], ["skip", "Skipped for now", /\bskip/i]])] },

  // ---------- Accounts and plans ----------
  account_add: { label: "Add an account", about: "add a new prospect account", apart: true, roles: SELLS, words: /^(add|create|new)\b.*\b(account|prospect|company)\b(?!.*\b(plan|person|stakeholder|value|step)\b)/i, button: "Add the account",
    fields: [text("name", "Company", /\b(?:account|prospect|company)\b\s*(?:called|named|for|:)?\s+(.+?)(?:,|\s+\S+\.\w{2,}|$)/i), text("website", "Website", /\b((?:https?:\/\/)?[\w-]+\.(?:com|io|net|org|co|ai)\S*)/i, { optional: true, max: 300 })] },
  deal_start: { label: "Start a deal", about: "start a new deal on an account, when the company lets deals start in Selverity", roles: SELLS, words: /^(start|create|add|open)\s+(an?|another|the)?\s*(new\s+)?(deal|opportunity)\b(?=.*\b(with|at|for|on|worth)\b|\W*$)|^new (deal|opportunity)\b/i, pick: "Company", none: "companies you can start a deal on. If deals start in your CRM, an admin can change that under CRM connection", button: "Start the deal",
    fields: [text("name", "Deal name", /["“](.+?)["”]/), num("amount", "Amount", new RegExp(`(?:\\bfor\\b|\\bworth\\b|\\bat\\b|\\$)[^\\d$]{0,4}${AMOUNT}`, "i")), date("closeDate", "Close date")], note: "It goes to your CRM too, if one is connected." },
  deal_close: { label: "Close a deal", about: "mark one of the person's own deals as won or lost, when no CRM keeps it", words: /^(mark|close|set)\b.*\b(won|lost)\b/i, pick: "Deal", none: "open deals you can close here. Deals in your CRM are closed there", button: "Close the deal",
    fields: [pickOne("result", "How it ended", [["won", "We won it", /\b(won|win)\b/i], ["lost", "We lost it", /\b(lost|lose)\b/i]])], note: "A won deal becomes a customer, and what you promised carries over." },
  account_website: { label: "Change an account's website", about: "correct an account's website, which decides whose email counts as the buyer's", roles: LEADS, words: /^(change|set|update|correct|fix|make)\b.*\b(website|web site|domain)\b/i, pick: "Account", none: "accounts", button: "Change the website",
    fields: [text("website", "Website", /\b(?:to|is|as|:)\s+((?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+\S*)/i, { max: 300 })],
    note: "Only people with an email address at this website can confirm evidence for the buyer from now on. Open Buyer Confirm links sent to any other address are withdrawn. What's already confirmed stays." },
  plan_start: { label: "Start an account plan", about: "start the plan for an account that has none", words: /^(start|create|begin)\b.*\baccount plan\b/i, pick: "Account", none: "accounts without a plan", fields: [], button: "Start the plan" },
  person_role: { label: "Set someone's role", about: "set or confirm a person's role on an account: champion, economic buyer, influencer, blocker", words: /^(confirm|set|mark|make|change|update)\b.*\b(champion|economic buyer|influencer|blocker|role)\b/i,
    pick: "Person", none: "people on an account plan", button: "Save the role", fields: [pickOne("confirmedRole", "Role", PLAN_ROLES)] },
  person_add: { label: "Add a person", about: "add a person to an account plan", words: /^add\b.*\b(person|stakeholder|contact|champion|economic buyer|influencer|blocker)\b/i, pick: "Account", none: "account plans", button: "Add the person",
    fields: [text("name", "Name", /\b[Aa]dd\s+(?:a\s+)?(?:person|stakeholder|contact)?\s*([A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+)+)/), text("title", "Title", /,\s*(?:the\s+)?([^,]{2,60}?)(?:,|\s+(?:to|at|on|as)\b|$)/, opt), pickOne("confirmedRole", "Role", PLAN_ROLES, opt)] },
  value_edit: { label: "Change a value item", about: "change the amount of a value item on an account plan, or note that the buyer agreed it", words: /^(change|set|update|confirm|mark)\b.*\b(value|saving|savings|benefit|roi)\b/i, pick: "Value item", none: "value items on an account plan", button: "Save the value item",
    fields: [num("amount", "Amount", /\b(?:to|is|at)\s+\$?\s*(\d[\d,.]*\s*(?:k|m|thousand|million)?)\b/i), yesNo("buyerConfirmed", "The buyer agreed this number", /^(confirm|mark)\b|\bagreed\b/i, /\bnot agreed\b/i)], note: "Only say the buyer agreed it if they told you so." },
  value_add: { label: "Add a value item", about: "add a value item, such as a yearly saving, to an account plan", words: /^add\b.*\b(value|saving|savings|benefit)\b/i, pick: "Account", none: "account plans", button: "Add the value item",
    fields: [text("label", "What it is", /["“](.+?)["”]|\bfor\s+(.+?)(?:\s+(?:to|on|at)\b|$)/i), num("amount", "Amount", new RegExp(AMOUNT, "i")), pickOne("kind", "How often", [["annual", "A year", /\b(annual|yearly|a year|per year)\b/i], ["ongoing", "Ongoing", /\bongoing\b/i]]), text("calculation", "How it's worked out", /=\s*(.+)$/, opt)] },
  capability_edit: { label: "Change what we cover", about: "set how well the product covers something a buyer needs", words: /^(change|set|update|mark)\b.*\b(capabilit\w+|coverage|covered|cover)\b/i, pick: "What they need", none: "needs on an account plan", button: "Save the coverage", fields: [pickOne("coverage", "Coverage", COVERAGE)] },
  capability_add: { label: "Add something they need", about: "add something the buyer needs to an account plan", words: /^add\b.*\b(capabilit\w+|requirement|need)\b/i, pick: "Account", none: "account plans", button: "Add it", fields: [text("capability", "What they need", /:\s+(.{2,})$/, { max: 500 }), pickOne("coverage", "Coverage", COVERAGE, opt)] },
  mutual_add: { label: "Add a mutual plan step", about: "add a step to the mutual plan with the buyer", words: /^add\b.*\b(mutual|close) plan\b/i, pick: "Account", none: "accounts of yours", button: "Add the step",
    fields: [text("text", "Step", /["“](.+?)["”]|:\s+([^"“].*?)(?:\s+by\s+.+)?$|\badd\s+(?!a step\b|step\b)(.+?)\s+to\s+(?:the|our)\b/i, { max: 500 }), text("owners", "Who", /\bowner\s*:?\s+(.+)$/i, { optional: true, max: 300 }), date("dueDate", "Due", opt)] },
  mutual_edit: { label: "Change a mutual plan step", about: "change a mutual plan step's status or date, or note that the buyer agreed it", words: /^(mark|change|set|update|move|push|confirm|complete|finish)\b.*\b(mutual plan|close plan|plan step|step)\b(?<!next step)/i, pick: "Step", none: "mutual plan steps", button: "Save the step",
    fields: [pickOne("status", "Status", [["planned", "Planned", /\bplanned\b/i], ["proposed", "Proposed", /\bproposed\b/i], ["in_progress", "In progress", /\b(in progress|started|under ?way)\b/i], ["done", "Done", /\b(done|complete|finish)/i]]), date("dueDate", "Due", opt),
      yesNo("buyerAgreed", "The buyer agreed it", /\bagreed\b|^confirm\b/i, /\bnot agreed\b/i)], note: "Only say the buyer agreed it if they told you so." },
  step_add: { label: "Add a plan step", about: "add one of our own next actions to an account plan", words: /^add\b.*\b(step|action)\b.*\bplan\b/i, pick: "Account", none: "account plans", button: "Add the step",
    fields: [text("text", "Step", /["“](.+?)["”]|:\s+([^"“].*?)(?:\s+by\s+.+)?$/i, { max: 500 }), text("ownerName", "Who", /\bowner\s*:?\s+(.+)$/i, opt), date("dueDate", "Due", opt)] },
  plan_remove: { label: "Remove from a plan", about: "remove a person, value item, need or step from an account plan", words: /^(remove|delete|take)\b.*\b(plan|stakeholder|person|value item|step|capability)\b/i, pick: "What to remove", none: "items on an account plan", fields: [], button: "Remove it", say: "remove", note: "This can't be undone here." },
  plan_ready: { label: "Mark a plan ready", about: "mark an account plan as ready", words: /^(mark|set)\b.*\bplan\b.*\bready\b/i, pick: "Account plan", none: "account plans still in draft", fields: [], button: "Mark it ready" },
  plan_draft: { label: "Draft a plan with Claude", about: "have Claude fill in the empty parts of an account plan from the evidence", claude: true, words: /^(draft|write|fill in)\b.*\bplan\b/i, pick: "Account plan", none: "account plans", fields: [], button: "Draft it", note: "Claude only fills empty sections. It never changes what you wrote." },
  plan_edit: { label: "Change an account plan", about: "change an account plan's priority, current state, future state, time to value or history", words: /^(change|set|update|edit|write)\b.*\b(plan|priority|current state|future state|time to value|milestone|relationship history|annual revenue)\b/i, pick: "Account plan", none: "account plans", button: "Save the plan",
    fields: [long("priorityText", "Their priority", TO("priority"), { optional: true, max: 2000 }), pickOne("prioritySource", "Where the priority came from", SOURCES, opt), long("currentState", "Today", TO("current state"), { optional: true, max: 4000 }), long("futureState", "Where they want to be", TO("future state"), { optional: true, max: 4000 }),
      pickOne("futureStateSource", "Where that came from", SOURCES, opt), num("ttvDays", "Days to first value", /\b(?:time to value|value in)\b\D{0,15}(\d{1,4})/i, { optional: true, min: 1 }), text("ttvMilestone", "First milestone", TO("milestone"), { optional: true, max: 500 }),
      num("annualRevenue", "Their yearly revenue", after("annual revenue|yearly revenue"), opt), long("relationshipHistory", "History with them", TO("history"), { optional: true, max: 4000 })] },
  initiative_ask: { label: "Ask about an initiative", about: "put something heard from outside on the next meeting brief as a question", words: /^(add|put|ask)\b.*\b(initiative|brief)\b/i, pick: "Initiative", none: "initiatives to ask about", fields: [], button: "Put it on the brief" },
  vertical: { label: "Set an account's vertical", about: "say which industry vertical an account is in", words: /^(set|change|move|put|mark|confirm)\b.*\b(vertical|industry)\b/i, pick: "Account", none: "accounts you can change", button: "Save the vertical", fields: [pickOne("nodeId", "Vertical", [])] },
  trait: { label: "Correct an account's profile", about: "say that something usual for the industry isn't true at this account, or take that back", needs: "account", words: /^(mark|say|set)\b.*\b(trait|not true|different|profile)\b/i, pick: "What's usual", none: "profile notes on this account", button: "Save it",
    fields: [pickOne("state", "Here", [["different", "Not true here", /\b(not true|different)\b/i], ["clear", "Usual after all", /\b(true after all|clear|usual)\b/i]]), text("note", "What's true instead", NOTE, { optional: true, max: 300 })] },
  set_field: { label: "Fill in a custom field", about: "fill in one of the company's own fields on a deal or account", words: /^(set|fill in|fill out|update|change|clear)\b.*\bfield\b/i, pick: "Field", none: "custom fields", fields: [text("value", "Value", TO("field"), opt)], button: "Save the field", note: "It counts as \"To confirm\" unless you point it to the buyer's own words." },

  // ---------- Leading a team ----------
  team_call: { label: "Submit the team forecast", about: "submit the person's forecast call for their whole team at this checkpoint", roles: ["manager", "vp", "cro"], feature: "forecast", apart: true,
    words: /^(submit|enter|send in|lock|make)\b.*\b(forecast|call|commit|numbers?)\b|^(my |our |the )?team('s)? (call|commit|forecast) is\b/i, button: "Submit the team call", say: "submit", note: "It locks once it's in.",
    fields: [num("worst", "Worst case", after("worst(?: case)?")), num("commit", "Commit", after("commit")), num("best", "Best case", after("best(?: case)?")), long("note", "Why, if it's above the evidence", /\bbecause\b\s+(.{3,})$/i, { optional: true, max: 2000 })] },
  review_deal: { label: "Review a deal", about: "record a leader's decision on a deal in this week's evidence review", roles: LEADS, words: /^(review|mark)\b.*\b(reviewed|review|holds|coach|call should move|evidence)\b|^coach\b/i, pick: "Deal", none: "open deals on your team", button: "Save the review",
    fields: [pickOne("outcome", "Decision", [["holds", "Evidence holds", /\bholds?\b/i], ["coach", "Coach the rep", /\bcoach\b/i], ["move_call", "Call should move", /\b(call should move|move the call)\b/i]]), long("note", "Note", NOTE, opt)] },
  discount_ok: { label: "Approve a discount", about: "approve the discount on someone's proposal", roles: ["manager", "vp", "cro", "admin"], feature: "proposals", words: /^(approve|accept|ok)\b.*\bdiscount\b/i, pick: "Proposal", none: "discounts to approve", button: "Approve the discount", fields: [text("reason", "Reason", NOTE, { max: 300 })] },
  send_ok: { label: "Approve sending a proposal", about: "let someone send a proposal whose proof score is below the line", roles: ["manager", "vp", "cro", "admin"], feature: "proposals", words: /^(approve|accept|ok)\b.*\bproposal\b/i, pick: "Proposal", none: "proposals to approve", fields: [], button: "Approve sending it" },

  // ---------- Proposals ----------
  proposal_start: { label: "Start a proposal", about: "start a proposal on a deal", feature: "proposals", words: /^(start|create|begin|draft|make)\b(?!.*\blink\b).*\b(proposal|quote)\b/i, pick: "Deal", none: "open deals of yours without a proposal", fields: [], button: "Start the proposal" },
  proposal_send: { label: "Create proposal links", about: "freeze a proposal version and make a private link for one buyer", feature: "proposals", words: /^(send|share|create|make|get)\b.*\bproposal\b/i, pick: "Proposal", none: "proposals of yours", button: "Create the link",
    fields: [pickOne("format", "Which one", [["one", "One-pager", /\bone.?pager\b/i], ["full", "Full proposal", /\b(proposal|full)\b/i]]), text("name", "Buyer's name", /\bto\s+([A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+)?)/, { max: 120 }), text("email", "Buyer's email", /([\w.+-]+@[\w-]+\.[\w.-]+)/, opt)], note: "You get a link to send yourself. Selverity emails no one." },
  quote_line: { label: "Change a quote line", about: "change the quantity, price or discount on a proposal's quote line", feature: "proposals", words: /^(change|set|update|give|make)\b.*\b(quote|discount|price|quantity|qty|seats)\b/i, pick: "Quote line", none: "quote lines of yours", button: "Save the quote",
    fields: [num("qty", "Quantity", after("quantity|qty|seats")), num("listPrice", "List price", after("price")), num("discountPct", "Discount %", /(\d[\d.]*)\s*(?:%|percent)/i, { max: 100 })], note: "A bigger discount than the one approved needs approving again." },
  quote_add: { label: "Add a quote line", about: "add a product line to a proposal's quote", feature: "proposals", words: /^add\b.*\b(quote|proposal)\b/i, pick: "Proposal", none: "proposals of yours", button: "Add the line",
    fields: [text("product", "Product", /["“](.+?)["”]|\badd\s+(.+?)\s+(?:to|at)\b/i), num("qty", "Quantity", after("quantity|qty")), num("listPrice", "List price", /\bat\s+\$?\s*(\d[\d,.]*\s*(?:k|m)?)\b/i), pickOne("recurring", "Billed", [["yes", "Every year", /\b(year|annual|recurring)\b/i], ["no", "Once", /\b(once|one.?time)\b/i]])] },
  quote_remove: { label: "Remove a quote line", about: "remove a product line from a proposal's quote", feature: "proposals", words: /^(remove|delete)\b.*\b(quote|proposal|line)\b/i, pick: "Quote line", none: "quote lines of yours", fields: [], button: "Remove the line", say: "remove", note: "This can't be undone here." },
  proposal_basis: { label: "Forecast from the proposal", about: "choose whether the deal amount follows the one-pager's starting number or the priced quote", feature: "proposals", words: /^(use|sync|match|set)\b.*\b(forecast|deal amount)\b.*\b(quote|proposal|one.?pager)\b|^(use|sync)\b.*\b(quote|one.?pager|starting number)\b/i, pick: "Proposal", none: "proposals of yours", button: "Use this number",
    fields: [pickOne("basis", "Number to use", [["initial", "The one-pager's starting number", /\b(one.?pager|starting|initial)\b/i], ["actual", "The priced quote", /\b(quote|priced)\b/i]])], note: "This changes the deal's amount and your forecast." },
  proposal_edit: { label: "Change a proposal", about: "change a proposal's title, starting number or phased start", feature: "proposals", words: /^(change|set|update|edit|rename)\b.*\b(proposal|phased|starting number|pilot)\b/i, pick: "Proposal", none: "proposals of yours", button: "Save the proposal",
    fields: [text("title", "Title", TO("title|rename"), opt), num("initialAmount", "One-pager's starting number", after("starting number"), opt), yesNo("phased", "Start with a phase one", /\bphased\b/i, /\b(not phased|without a phase)\b/i, opt), num("povPrice", "Phase one price", after("phase one|pilot"), opt),
      num("povDays", "Phase one days", /\b(\d{1,3})\s*days?\b/i, { optional: true, min: 7, max: 365 }), text("povScope", "Phase one covers", TO("scope"), { optional: true, max: 300 })] },

  // ---------- Solutions engineers ----------
  se_request: { label: "Ask for SE help", about: "ask a solutions engineer for help on the person's own deal", words: /^(request|ask for|get|need|book)\b.*\b(se|sales engineer|solutions engineer|demo|security review|poc|rfp)\b/i, pick: "Deal", none: "open deals of yours", button: "Send the request",
    fields: [pickOne("kind", "What kind", [["demo", "Demo", /\bdemo\b/i], ["security", "Security review", /\bsecurity\b/i], ["integration", "Integration", /\bintegration\b/i], ["poc", "Proof of concept", /\b(poc|proof of concept)\b/i], ["rfp", "RFP", /\brfp\b/i], ["other", "Something else"]]), long("ask", "What you need", /:\s+(.{3,})$/, { max: 500 }), date("dueDate", "Needed by", opt)] },
  se_take: { label: "Take an SE request", about: "take an open request for SE help", roles: ["se"], words: /^(take|claim|accept|pick up)\b.*\brequest\b/i, pick: "Request", none: "open requests", fields: [], button: "Take it" },
  se_done: { label: "Finish an SE request", about: "close a request the person took", roles: ["se"], words: /^(finish|close|complete|mark)\b.*\brequest\b/i, pick: "Request", none: "requests you've taken", button: "Mark it done", fields: [long("outcome", "How it ended", NOTE, { optional: true, max: 500 })] },
  tech_start: { label: "Start the technical win", about: "start the technical win checklist on a deal", words: /^(start|create|begin)\b.*\btech(nical)? win\b/i, pick: "Deal", none: "deals of yours without one", fields: [], button: "Start the checklist" },
  tech_item: { label: "Technical win item", about: "change one item on a deal's technical win checklist", words: /^(mark|set|confirm|update|change)\b.*\b(tech(nical)?( win)?|criteria|checklist|integration|security)\b/i, pick: "Item", none: "technical win items on your deals", button: "Save the item",
    fields: [pickOne("status", "Status", [["verified", "Confirmed", /\bconfirm|\bverified\b|\bdone\b/i], ["claimed", "To confirm", /\b(to confirm|claimed)\b/i], ["missing", "Missing", /\bmissing\b/i]]), long("detail", "The buyer's words, or the source", NOTE, opt)], note: "\"Confirmed\" needs the buyer's words or the source." },
  demo_debrief: { label: "Demo debrief", about: "record how a demo went", words: /^(log|record|mark|save)\b.*\bdemo\b/i, pick: "Demo", none: "demos without a debrief", button: "Save the debrief",
    fields: [pickOne("outcome", "How it went", [["landed", "It landed", /\b(landed|went well|great)\b/i], ["concern", "A new concern", /\bconcern\b/i], ["objection", "A technical objection is open", /\bobjection\b/i]]), long("note", "Note", NOTE, opt)] },

  // ---------- Customers ----------
  renewal_stage: { label: "Move a renewal", about: "move a customer's renewal along", roles: ["csm", ...LEADS], feature: "csm_workbench", words: /^(move|mark|set|change|update)\b.*\brenewal\b/i, pick: "Customer", none: "customers", button: "Save the renewal",
    fields: [pickOne("stage", "Stage", RENEWAL_STAGES.map((s) => [s, s.replace("_", " ").replace(/^./, (c) => c.toUpperCase()), new RegExp(`\\b${s.replace("_", " ")}\\b${s === "terms_agreed" ? "|\\bagreed\\b" : ""}`, "i")]))] },
  expansion_owner: { label: "Who owns expansion", about: "choose whether the AE or CSM owns a customer's expansion", roles: ["csm", ...LEADS], feature: "csm_workbench", words: /^(set|make|change|give)\b.*\bexpansion\b/i, pick: "Customer", none: "customers", button: "Save the owner", fields: [pickOne("owner", "Owner", [["ae", "Account executive", /\b(ae|account executive|rep)\b/i], ["csm", "Customer success", /\b(csm|customer success)\b/i]])] },
  expansion_act: { label: "Act on an expansion signal", about: "hand an expansion signal to the AE, save it as a draft deal or dismiss it", feature: "csm_workbench", words: /^(hand|dismiss|draft|save)\b.*\b(expansion|signal)\b/i, pick: "Signal", none: "open expansion signals", button: "Do it", fields: [pickOne("action", "What to do", [["hand", "Hand it to the AE", /\bhand\b/i], ["draft", "Save as a draft deal", /\bdraft\b/i], ["dismiss", "Dismiss it", /\bdismiss\b/i]])] },

  // ---------- Running Selverity ----------
  user_edit: { label: "Change a person's access", about: "change a colleague's role, manager, sign-in or Vibe access", roles: ["admin"], apart: true, words: /^(give|grant|remove|take|change|set|make|turn|deactivate|reactivate|update)\b.*\b(access|role|manager|user|account executive|rep|admin|csm|se|vp|cro|revops)\b|^(deactivate|reactivate)\b/i, pick: "Person", none: "people", button: "Save the person",
    fields: [pickOne("role", "Role", ROLE_OPTIONS), pickOne("managerId", "Manager", [], opt), pickOne("active", "Can sign in", [["no", "No", /\bdeactivate\b/i], ["yes", "Yes", /\breactivate\b/i]]), pickOne("vibeAccess", "Vibe access", [["no", "No", /^(remove|take|turn off)\b.*\bvibe\b/i], ["yes", "Yes", /^(give|grant|turn on)\b.*\bvibe\b/i]])],
    note: "Vibe access lets someone change how Selverity works for your whole company." },
  user_add: { label: "Add a user", about: "add a colleague to Selverity", roles: ["admin"], apart: true, words: /^(add|invite|create)\b.*(\b(user|colleague|teammate)\b|@)/i, button: "Add the person",
    fields: [text("name", "Name", /\b(?:[Aa]dd|[Ii]nvite|user|colleague|teammate)\s+([A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+)+)/), text("email", "Email", /([\w.+-]+@[\w-]+\.[\w.-]+)/), pickOne("role", "Role", ROLE_OPTIONS), pickOne("managerId", "Manager", [], opt)] },
  module: { label: "Turn a methodology on or off", about: "turn a sales methodology on or off for the company", roles: ["admin"], apart: true, words: new RegExp(`^(turn|switch|enable|disable|activate)\\b.*\\b(methodolog\\w+|module|${MODULES.map((m) => m.name).filter((n) => !n.startsWith("Selverity")).join("|")})\\b`, "i"), pick: "Methodology", none: "methodologies to change", button: "Save it",
    fields: [pickOne("enabled", "On or off", [["no", "Off", /\b(off|disable)\b/i], ["yes", "On", /\b(on|enable|activate)\b/i]]), text("licenseRef", "License reference, if it needs one", /\blicen[cs]e\s*:?\s+(\S+)/i, opt)] },
  vibe_decide: { label: "Decide a Vibe change", about: "publish, decline or take back a drafted change to how Selverity works", vibe: true, feature: "claude_builder", apart: true, words: /^(publish|decline|withdraw|take back)\b.*\b(change|draft|vibe|field|gate)\b/i, pick: "Draft", none: "drafted changes waiting", button: "Go ahead", say: "publish", sayFor: ["act", "publish"],
    fields: [pickOne("act", "Decision", [["publish", "Publish for everyone", /^publish\b/i], ["decline", "Decline", /^decline\b/i], ["withdraw", "Take it back", /^(withdraw|take back)\b/i]]), text("note", "Note", NOTE, { optional: true, max: 500 })], note: "Publishing changes Selverity for your whole company." },
});
export type AskActionKey = keyof typeof ASK_ACTIONS;
const DEFS = Object.entries(ASK_ACTIONS) as [AskActionKey, AskActionDef][];
export const askAction = (k: string): AskActionDef | undefined => (Object.hasOwn(ASK_ACTIONS, k) ? ASK_ACTIONS[k as AskActionKey] : undefined);

export interface ActionAccess { role: string; features: string[]; vibe: boolean; claude: boolean }
export const mayUse = (d: AskActionDef, a: ActionAccess) => (!d.roles || d.roles.includes(a.role)) && (!d.feature || a.features.includes(d.feature)) && (!d.vibe || a.vibe) && (!d.claude || a.claude);
export const askActionsFor = (a: ActionAccess): AskActionKey[] => DEFS.filter(([, d]) => mayUse(d, a)).map(([k]) => k);
/** Why someone can't use an action, in words that tell them who can. */
export function whoMay(d: AskActionDef, a: ActionAccess): string {
  if (d.vibe && !a.vibe) return "You need Vibe access to do that. An admin can give it to you on the Users page.";
  if (d.claude && !a.claude) return "That needs Claude, which isn't connected here.";
  if (d.feature && !a.features.includes(d.feature)) return "That isn't part of your company's plan.";
  const one = d.roles?.length === 1 ? ROLES.find((r) => r.key === d.roles![0])!.label.toLowerCase() : null;
  return one ? `Only ${/^[aeiou]/.test(one) ? "an" : "a"} ${one} can do that.` : "Only managers and leaders can do that.";
}

const POLITE = /^\s*(?:(?:please|now|ok(?:ay)?,?|hey,?|can you|could you|would you|will you|i want to|i'd like to|i need to|let'?s)\s+)+/i;
const ASKING = /^\s*(who|what|when|where|why|how|which|is|are|was|were|does|do|did|has|have|should|will|show|tell|list|summari[sz]e)\b/i;
export const imperative = (prompt: string) => prompt.trim().replace(POLITE, "").trim();
/** These belong to the "Change the deal" form, whatever else the sentence mentions. */
const DEAL_BASICS = /^(change|set|update|move|push|pull|put|make)\b.*\b(next step|close date|forecast category|best case|pipeline|omit)\b/i;

/** The change a prompt asks for, read from its words. Allowed ones are tried first; one the person can't use still says why. */
export function actionInWords(prompt: string, allowed: AskActionKey[]): AskActionKey | null {
  const p = imperative(prompt);
  if (ASKING.test(p) || (p.endsWith("?") && p === prompt.trim()) || DEAL_BASICS.test(p)) return null;
  const hit = DEFS.filter(([, d]) => d.words.test(p)).map(([k]) => k);
  return hit.find((k) => allowed.includes(k)) ?? hit[0] ?? null;
}

const GO: [string, string, RegExp][] = [
  ["/screens/build", "Build an app", /^(?:build|make|create|add|draft)\b.*\b(apps?|screens?|boards?|dashboards?)\b/i],
  ["/vibe", "Vibe", /\b(gates?|custom fields?|fields?|buyer journey|stage map|vibe)\b/i],
  ["/settings/capture", "Capture", /\b(gmail|google|outlook|microsoft|calendar|zoom|recorder|capture|mailbox)\b/i],
  ["/admin/integrations", "CRM connection", /\b(hubspot|salesforce|crm|sync|integrations?)\b/i],
  ["/admin/branding", "Proposal branding", /\b(branding|logo|brand colou?rs?|library|send line|discount limit)\b/i],
  ["/admin/verticals", "Vertical Studio", /\b(verticals?|traits?|industr(y|ies))\b/i],
  ["/proposals", "Proposals", /\b(proposals?|quotes?|sections?|one.?pager)\b/i],
  ["/deals", "Deals", /\b(upload|recording|transcript)\b/i],
];
/** Where to go for something that needs its own page: a file, another company's sign-in, or a layout. */
export function pageInWords(prompt: string, allowed: (path: string) => boolean): { to: string; label: string } | null {
  const p = imperative(prompt);
  if (ASKING.test(p) || !/^(add|connect|disconnect|sync|upload|change|set|update|edit|remove|delete|rename|import|create|map|make|move|reorder|publish|draft|open|go to|build)\b/i.test(p)) return null;
  const hit = GO.find(([to, , re]) => re.test(p) && allowed(to));
  return hit ? { to: hit[0], label: hit[1] } : null;
}

// ---------- Filling the card in ----------

export interface ActionTarget { id: string; label: string; detail?: string | null; dealId?: string | null; accountId?: string | null; /** What's saved now, by field. */ was?: Record<string, ActionValue | null>; /** Fields of its own, such as a custom field's type. */ fields?: ActionField[] }

/** The records a prompt means. One choice is chosen; several that fit equally well are left for the person, unless the action takes several. */
export function chooseTargets(def: AskActionDef, targets: ActionTarget[], prompt: string, scopeName: string | null, preferred: (t: ActionTarget) => boolean): string[] {
  if (targets.length === 1) return [targets[0]!.id];
  const skip = new Set([...wordsOf(scopeName ?? ""), ...COMMON, ...wordsOf(def.label), "to", "on", "at", "in", "is", "as", "by", "from", "this", "that", "it", "all", "done", "step", "plan", "mark", "set", "change", "confirm"]);
  const said = new Set(wordsOf(prompt).filter((w) => w.length > 1 && !skip.has(w)));
  const score = (t: ActionTarget) => { const l = new Set(wordsOf(t.label)), d = new Set(wordsOf(t.detail ?? "")); return [...said].reduce((n, w) => n + (l.has(w) ? 2 : d.has(w) ? 1 : 0), 0); };
  const scored = targets.map((t) => ({ t, n: score(t) }));
  const best = Math.max(...scored.map((s) => s.n));
  let hit = best > 0 ? scored.filter((s) => s.n === best).map((s) => s.t) : [];
  if (!hit.length && !def.many && /\b(first|top)\b/i.test(prompt)) hit = [targets[0]!];
  if (!hit.length && def.many) return targets.map((t) => t.id);
  if (hit.length !== 1 && !def.many) { const near = (hit.length ? hit : targets).filter(preferred); if (near.length === 1) hit = near; }
  return def.many || hit.length === 1 ? hit.map((t) => t.id) : [];
}

const clean = (s: string) => s.trim().replace(/[.!]+$/, "").replace(/^["“]|["”]$/g, "").trim();
/** What the prompt's own words say for one field. */
function said(f: ActionField, prompt: string, today: string): ActionValue | undefined {
  if (f.type === "choice") return f.options?.find(([, , re]) => re?.test(prompt))?.[0];
  if (f.type === "date") return dateInWords(prompt, today) ?? undefined;
  const m = f.hint && prompt.match(f.hint);
  const got = m ? m.slice(1).find((x) => x !== undefined) : undefined;
  if (got === undefined) return undefined;
  if (f.type === "number") return numbersIn(got)[0];
  const t = clean(got);
  return t && t.length <= (f.max ?? 1000) ? (/^\S+[@.]\S+$/.test(t) ? t : t.charAt(0).toUpperCase() + t.slice(1)) : undefined;
}

/** One value, or why it can't be saved. Used for Claude's suggestions and again when the person saves. */
export function checkActionValue(f: ActionField, v: unknown): { ok: true; value: ActionValue | null } | { ok: false; problem: string } {
  if (v === undefined || v === null || v === "") return { ok: true, value: null };
  const no = (problem: string) => ({ ok: false as const, problem: `${f.label}: ${problem}` });
  if (f.type === "choice") return f.options?.some(([k]) => k === v) ? { ok: true, value: v as string } : no("choose one of the options");
  if (f.type === "date") return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v ? { ok: true, value: v } : no("use a real date");
  if (f.type === "number") {
    const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\$?[\d,.]+\s*$/.test(v) ? Number(v.replace(/[$,\s]/g, "")) : NaN;
    return !Number.isFinite(n) ? no("use a number") : n < (f.min ?? 0) || n > (f.max ?? 1e12) ? no(f.max ? `use ${f.min ?? 0} to ${f.max}` : `use ${f.min ?? 0} or more`) : { ok: true, value: n };
  }
  if (typeof v !== "string") return no("use text");
  const t = v.trim();
  return t.length > (f.max ?? 1000) ? no(`keep it under ${f.max ?? 1000} characters`) : { ok: true, value: t || null };
}

/** The values a card opens with: Claude's where they hold up, else what the words say. Numbers must be ones the person typed. */
export function fillAction(fields: ActionField[], prompt: string, today: string, raw: Record<string, unknown> = {}): Record<string, ActionValue> {
  const p = imperative(prompt), typed = numbersIn(prompt);
  const out: Record<string, ActionValue> = {};
  for (const f of fields) {
    const words = said(f, p, today);
    const given = checkActionValue(f, raw[f.key]);
    const holds = given.ok && given.value !== null && (f.type === "choice" || (f.type === "date" ? words === undefined : numbersIn(String(given.value)).every((n) => typed.includes(n))));
    const v = holds ? given.value! : words;
    if (v !== undefined && checkActionValue(f, v).ok) out[f.key] = v;
  }
  return out;
}

// ---------- Saving by typing ----------

const TAIL = "(?:[\\s,]+(?:it|this|that|them|all|both|now|please|thanks|thank you|go ahead|and save(?: it)?|the changes?|to the deal|yes|confirm|save(?: it)?))*\\s*[.!]*";
const YES = new RegExp(`^(?:please\\s+)?(?:yes|yep|yeah|yup|sure|ok|okay|confirm|confirmed|save|do|go ahead|go for it|looks good|looks right|that'?s right|correct)${TAIL}$`, "i");
const NO = /^(?:no|nope|cancel|never ?mind|discard|drop|forget|stop|don'?t (?:save|do|send|submit))(?:[\s,]+(?:it|this|that|thanks|thank you|please|don'?t save(?: it)?|the changes?))*\s*[.!]*$/i;
const VERB = new RegExp(`^(?:please\\s+)?(approve|accept|reject|submit|publish|remove|create|send|add|take|withdraw|mark|start|rewrite|reopen|dismiss|decline)${TAIL}$`, "i");

export type Reply = { kind: "yes"; all: boolean; verb: string | null } | { kind: "no" };
/** A short reply about the card on screen: "confirm", "yes, save it", "submit", "cancel". Anything longer is a new prompt. */
export function replyInWords(textTyped: string): Reply | null {
  const t = textTyped.trim();
  if (NO.test(t)) return { kind: "no" };
  const all = /\b(all|both|them)\b/i.test(t);
  if (YES.test(t)) return { kind: "yes", all, verb: null };
  const verb = t.match(VERB)?.[1]?.toLowerCase();
  return verb ? { kind: "yes", all, verb } : null;
}
/** Whether a typed reply saves this card. "Approve" never saves a card whose button rejects, and a locked step needs its own word. */
export function replyFits(r: Reply & { kind: "yes" }, card: { button: string; say?: string | null }): "yes" | "say" | "other" {
  if (card.say) return r.verb === card.say ? "yes" : r.verb ? "other" : "say";
  if (!r.verb) return "yes";
  return wordsOf(card.button).includes(r.verb === "accept" ? "approve" : r.verb) ? "yes" : "other";
}
