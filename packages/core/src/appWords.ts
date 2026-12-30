import { APP_ACTIONS, APP_FEATURES, blockName, type AppBlock, type BuiltApp, type RecordsBlock } from "./apps.js";
import type { RoleKey } from "./ontology.js";
import { recordSource, RECORD_SOURCES, type RecordSource } from "./records.js";
import { canGroupBy, isDealLike, SCREEN_LIMITS, type ScreenField, type ScreenFilter, type ScreenOf } from "./screens.js";
import { FILLER, nameFromWords, ROLE_WORDS, screenFromWords } from "./screenWords.js";

/** An app read from the words alone, for when Claude isn't connected. It says which words it didn't use rather than guessing. */
export interface AppWords { reply: string; app: BuiltApp | null; rule?: string }

export const APP_EXAMPLES = [
  "My week: my meetings, overdue promises and my forecast",
  "Deals over $50k where the buyer hasn't confirmed value, with a button to log what I heard",
  "All my proposals with their summaries",
  "Accounts with their buying signals, and a button to log outreach",
  "Renewals this quarter for CSMs, with expansion signals",
];

const esc = (s: string) => s.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The action a phrase such as "log what I heard" means. */
export function actionFromWords(phrase: string): string | null {
  const p = phrase.trim().replace(/^(?:quickly |just |easily )/i, "").replace(/[.!]$/, "").trim();
  const named = Object.entries(APP_ACTIONS).find(([, d]) => d.label.toLowerCase() === p.toLowerCase());
  return (named ?? Object.entries(APP_ACTIONS).find(([, d]) => d.words.test(p)))?.[0] ?? null;
}

/** One kind of record, from the words around it. Returns the words it didn't use. */
function recordsFrom(src: RecordSource, clause: string, fields: ScreenField[]): { block: RecordsBlock; left: string } {
  const b: RecordsBlock = { kind: "records", of: src.key, view: "list", filters: [], columns: [...src.columns], groupBy: null, sort: { ...src.sort }, ask: null };
  let m = ` ${clause.replace(new RegExp(src.words.source, "ig"), " ")} `;
  const eat = (re: RegExp) => { const x = m.match(re); if (x) m = m.replace(x[0], " "); return x; };
  const put = (f: ScreenFilter) => { b.filters = [...b.filters.filter((x) => x.field !== f.field), f]; };
  if (/\bmy\b/i.test(m) && fields.some((f) => f.key === "mine")) put({ field: "mine", op: "is", value: true });
  // "Meetings" means meetings, and "activity" means all of it.
  const kinds = src.key === "meetings" ? ([["meeting", /\bmeetings\b/i], ["call", /\bcalls\b/i], ["email", /\bemails\b/i]] as const).filter(([, re]) => re.test(clause)).map(([k]) => k as string) : [];
  if (kinds.length && !/\bactivit/i.test(clause)) { put({ field: "kind", op: "is", value: kinds }); b.columns = b.columns.filter((c) => c !== "kind" || kinds.length > 1); if (kinds.length === 1) b.title = { meeting: "Meetings", call: "Calls", email: "Emails" }[kinds[0]!]; }
  const when = fields.find((f) => ["due", "renewal", "when", "heard"].includes(f.key))?.key;
  if (when) {
    if (eat(/\b(?:overdue|past due|late)\b/i)) { put({ field: when, op: "past" }); if (fields.some((f) => f.key === "state")) { const open = fields.find((f) => f.key === "state")!.options!.filter((o) => !["kept", "dropped", "done", "signed"].includes(o.key)).map((o) => o.key); put({ field: "state", op: "is", value: open }); } }
    else if (eat(/\b(?:this|coming|next) week(?:'s)?\b/i)) put({ field: when, op: "within_days", value: 7 });
    else if (eat(/\bupcoming\b|\bcoming up\b/i)) put({ field: when, op: "within_days", value: 14 });
    else if (eat(/\b(?:due |renewing )?(?:in )?this month(?:'s)?\b/i)) put({ field: when, op: "this_month" });
    else if (eat(/\b(?:due |renewing )?(?:in )?this quarter(?:'s)?\b/i)) put({ field: when, op: "this_quarter" });
    if (b.filters.some((f) => f.field === when)) b.sort = { field: when, dir: "asc" };
  }
  for (const f of fields.filter((y) => y.type === "choice")) for (const o of f.options ?? []) if (!b.filters.some((x) => x.field === f.key) && eat(new RegExp(`\\b${esc(o.label)}\\b`, "i"))) put({ field: f.key, op: "is", value: [o.key] });
  const group = fields.filter(canGroupBy).find((f) => eat(new RegExp(`\\b(?:grouped )?(?:by|per) (?:the )?${f.key === "state" ? "status|by state" : esc(f.label)}\\b`, "i")));
  if (group) b.groupBy = group.key;
  if (eat(/\bboards?\b/i)) { b.view = "board"; b.groupBy ??= src.group; }
  else if (eat(/\b(?:how many|how much|totals?|number of)\b/i)) b.view = "number";
  return { block: b, left: m };
}

const LEAD = "(?:(?:my|our|all|the|their|its|a|an|list|of|show|me|open|overdue|upcoming|late|past due|this week'?s?|next week'?s?|recent|board|see|with|new|any|and|plus|also|add|include|create|build|make|screen|app|page|for|to)\\s+)*";

export function appFromWords(message: string, current: BuiltApp | null, fieldsOf: (of?: ScreenOf) => ScreenField[]): AppWords {
  let rest = ` ${message.trim().replace(/[’‘]/g, "'").replace(/\s+/g, " ")} `;
  const app: BuiltApp = structuredClone(current ?? { name: "", roles: [], def: { blocks: [] } }), blocks = app.def.blocks;
  // A rule stops the whole request, however much of it could be built.
  const ruled = screenFromWords(message, null, fieldsOf());
  if (ruled.rule) return { reply: ruled.reply, app: null, rule: ruled.rule };
  const tabbed = /\btabs?\b/i.test(message);
  rest = rest.replace(/,?\s*\b(?:in|on|with|as|across)\s+(?:separate |different |their own |its own )?tabs?\b/i, " ");
  const did: string[] = [], unread: string[] = [];
  const eat = (re: RegExp) => { const x = rest.match(re); if (x) rest = rest.replace(x[0], " , "); return x; };

  let x = eat(/\b(?:called|named)\s+"?([^",.]+)"?/i);
  if (x) app.name = cap(x[1]!.trim()).slice(0, SCREEN_LIMITS.nameMax);
  x = current && rest.match(/\b(?:rename|call|name)\s+(?:it|this|the (?:screen|app))\s+(?:to\s+|as\s+)?"?([^"]+?)"?\s*[.!]?\s*$/i);
  if (x) { app.name = cap(x[1]!.trim()).slice(0, SCREEN_LIMITS.nameMax); return { reply: "Changed.", app }; }

  // Taking a part out.
  if (current && (x = rest.match(/^\s*(?:remove|delete|drop|take out)\s+(?:the\s+)?(.+?)\s*[.!]?\s*$/i))) {
    const w = x[1]!.toLowerCase().replace(/\s+(?:part|block|section|button|list|tab)$/, "");
    const gone = blocks.filter((b) => blockName(b).toLowerCase().includes(w) || (b.kind === "records" && recordSource(b.of).words.test(w)));
    if (gone.length === 1 && blocks.length > 1) { app.def.blocks = blocks.filter((b) => b !== gone[0]); return { reply: `Took out ${blockName(gone[0]!)}.`, app }; }
  }

  // Buttons: "with a button to log what I heard", "let reps ask for a demo".
  const made: AppBlock[] = [], rowActions: string[] = [];
  for (let i = 0; i < 6; i++) {
    x = eat(/\b(?:and |with |plus |add |include )*(?:an? |another )?(?:buttons?|form) (?:to|for|that lets? (?:me|us|them|reps?|people)) ("[^"]+"|.+?)(?=\s*(?:,|;|\.\s|\.?\s*$)|\s+and (?:an? |another )?(?:buttons?|form|my|the|list|show)\b|\s+(?:on|for) (?:each|every)\b|\s+for (?:reps?|managers?|csms?|everyone)\b)/i)
      ?? eat(/\b(?:and |that |which )*lets? (?:me|us|them|reps?|people|everyone) (.+?)(?=\s*(?:,|;|\.\s|\.?\s*$)|\s+and (?:my|the|list|show)\b)/i);
    if (!x) break;
    const phrase = x[1]!.replace(/^"|"$/g, ""), key = actionFromWords(phrase);
    if (!key) { if (/ask the buyer/i.test(phrase)) rest += " ask the buyer "; else unread.push(phrase); continue; }
    if (eat(/\b(?:on|for) (?:each|every)(?: \w+)?\b/i)) rowActions.push(key); else made.push({ kind: "action", action: key });
  }

  // "A tool to add a new prospect": the form itself is the point.
  x = rest.match(/\b(?:an? )?(?:tool|app|page|screen|place|way) (?:to|where (?:we|i|reps?|people|they) can|that lets? \w+) (.+?)(?=\s*(?:,|;|:|$))/i);
  const only = x && actionFromWords(x[1]!);
  if (x && only) { rest = rest.replace(x[0], " , "); made.push({ kind: "action", action: only, open: true }); }
  const named = rest.replace(/[\s,;.]+$/, "").replace(/\s+,/g, ",").trim();

  // Selverity's own features, the most exact name first.
  const features = APP_FEATURES.map((f) => ({ f, m: rest.match(f.words)?.[0] ?? "" })).filter((y) => y.m).sort((a, b) => b.m.length - a.m.length);
  for (const { f } of features) if (!(f.key === "forecast" && /\bforecast (?:call|category)\b/i.test(rest)) && eat(f.words)) made.push({ kind: "feature", feature: f.key });

  // Other kinds of record, each in its own part of the sentence. What's left is about deals or proposals.
  const others = RECORD_SOURCES.filter((s) => !isDealLike({ of: s.key })), dealish: string[] = [];
  let title = "";
  const body = rest.replace(/^([^:]{2,60}):/, (_m, t: string) => { title = t.trim(); return ""; }).replace(/[\s,;]+$/, "").replace(/^[\s,;]+/, "");
  if (title && !app.name) app.name = cap(title.replace(/^(?:build|make|create) (?:me )?/i, "").replace(/^(?:an?|the) /i, "")).slice(0, SCREEN_LIMITS.nameMax);
  const clauses = body.split(/\s*[,;]\s*|\s+(?:and|plus|along with|with)\s+(?=(?:my |our |all |the |their |its |overdue |upcoming |open |recent )*[a-z' ]+$|(?:my |our |their |overdue |upcoming )?[a-z]+\s*,)/i);
  for (const clause of clauses) {
    if (!clause?.trim()) continue;
    const src = others.map((s) => ({ s, m: clause.match(new RegExp(`^\\s*${LEAD}(?:${s.words.source})`, "i"))?.[0] ?? "" })).filter((y) => y.m).sort((a, b) => b.m.length - a.m.length)[0]?.s;
    if (!src) { dealish.push(clause.trim()); continue; }
    const r = recordsFrom(src, clause, fieldsOf(src.key));
    made.push(r.block); dealish.push(...[r.left.match(new RegExp(`\\b(?:only )?for (?:the |our |all )?(?:${ROLE_WORDS.map(([, w]) => w).join("|")})\\b.*$`, "i"))?.[0] ?? ""].filter(Boolean));
    unread.push(...(r.left.toLowerCase().match(/[a-z0-9$][a-z0-9$%'-]*/g) ?? []).filter((w) => !FILLER.has(w) && !ROLE_WORDS.some(([, y]) => new RegExp(`^(?:${y})$`, "i").test(w)) && !/^(buying|new|recent|open|app|tool|week|everyone)$/.test(w)));
  }

  // Who it's for, when no deal list reads it.
  let left = (made.some((b) => b.kind === "records") ? dealish.join(", ") : body).trim();
  if (title) left = `${left} ${title.match(new RegExp(`\\bfor (?:the |our |all )?(?:${ROLE_WORDS.map(([, w]) => w).join("|")})\\b`, "i"))?.[0] ?? ""}`.trim();
  const isDeals = RECORD_SOURCES.filter((s) => isDealLike({ of: s.key })).some((s) => s.words.test(left));
  const R = `(?:${ROLE_WORDS.map(([, w]) => w).join("|")})`;
  if (!isDeals && made.length) {
    x = left.match(new RegExp(`\\b(?:only )?for (?:the |our |all )?${R}(?:(?:,| and|,? or|, and) (?:the )?${R})*\\b`, "i"));
    if (x) { app.roles = ROLE_WORDS.filter(([, w]) => new RegExp(`\\b(?:${w})\\b`, "i").test(x![0])).map(([k]) => k as RoleKey); left = left.replace(x[0], " "); }
    unread.push(...(left.toLowerCase().match(/[a-z0-9$][a-z0-9$%'-]*/g) ?? []).filter((w) => !FILLER.has(w) && !/^(app|tool|week|tabs?|tab)$/.test(w)));
  }

  // Deals and proposals, or a change to the records already there.
  const at = blocks.findIndex((b) => b.kind === "records"), was = at >= 0 ? (blocks[at] as RecordsBlock) : null;
  const adding = !!current && /^\s*(?:also |please )?(?:add|include|put)\b/i.test(message) && isDeals && !(was && isDealLike(was));
  if (isDeals || (!made.length && left)) {
    const change = !!current && !!was && isDealLike(was) && !adding;
    const w = screenFromWords(left, change ? { name: app.name, roles: app.roles, def: was } : null, fieldsOf(change ? was.of : "deals"));
    if (w.rule) return { reply: w.reply, app: null, rule: w.rule };
    if (w.screen) {
      const { name, roles, def } = w.screen, block: RecordsBlock = { ...(change ? was : {}), ...def, kind: "records" };
      if (change) blocks[at] = block; else made.unshift(block);
      if (roles.length || change) app.roles = roles;
      if (!app.name) app.name = made.length > 1 || features.length ? nameFromWords(named) : name;
      const odd = w.reply.match(/I didn't use (.+), so check/)?.[1];
      if (odd) unread.push(...[...odd.matchAll(/"([^"]+)"/g)].map((y) => y[1]!));
      did.push("records");
    } else if (!made.length && !did.length) return { reply: `I couldn't read that. Say what you want to see or do, for example "${APP_EXAMPLES[0]}".`, app: null };
  }
  if (made.length && tabbed) { const lead = made.find((b) => b.kind !== "action") ?? made[0]!; for (const b of made) b.tab = blockName(b.kind === "action" ? lead : b).slice(0, 30); }
  // In the order they were asked for.
  const place = (b: AppBlock) => { const re = b.kind === "records" ? recordSource(b.of).words : b.kind === "feature" ? APP_FEATURES.find((f) => f.key === b.feature)!.words : null; const i = re ? message.search(re) : -1; return i < 0 ? 1e6 : i; };
  made.sort((a, b) => place(a) - place(b));
  // The person's order: records first for what they look at, buttons above them.
  blocks.push(...made.filter((b) => b.kind !== "action"));
  const buttons = made.filter((b) => b.kind === "action");
  if (current) blocks.push(...buttons); else blocks.unshift(...buttons);
  if (rowActions.length) { const r = blocks.find((b): b is RecordsBlock => b.kind === "records"); if (r) r.actions = [...new Set([...(r.actions ?? []), ...rowActions])].slice(0, 4); }
  if (!app.name) app.name = nameFromWords(named) || cap(blockName(blocks[0]!));
  const missed = [...new Set(unread)].slice(0, 6);
  return { reply: `${current ? "Changed." : "Here it is."}${missed.length ? ` I didn't use ${missed.map((w) => `"${w}"`).join(", ")}, so check it does what you meant.` : ""}`, app };
}
