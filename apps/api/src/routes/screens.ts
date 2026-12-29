import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import Anthropic from "@anthropic-ai/sdk";
import {
  APP_ACTIONS, APP_EXAMPLES, APP_FEATURES, APP_LIMITS, ASKABLE, FILTER_OPS, RECORD_SOURCES, ROLES, SCREEN_LIMITS, SCREEN_OF, SCREEN_RULES, appActionsFor, appDef, appFeature, appFromWords, appProblems, canGroupBy, effectiveFeatures,
  isDealLike, mayOpen, runScreen, sourceFields, type ActionAccess, type AppBlock, type AppDef, type BuiltApp, type ScreenDef, type ScreenField, type ScreenOf, type ScreenRecord,
} from "@verity/core";
import { buildAppV1, OutputError, type AiGateway, type BuildAppOutput } from "@verity/ai";
import { audit, type Db, type RequestContext } from "@verity/db";
import type { InContext } from "../app.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { recordsOf, type AppRecord } from "../records.js";
import { loadOntologyWithJourney } from "../ontology.js";
import { hasBuilder } from "./builder.js";
import { proposalsForScreens, type ScreenProposal } from "./proposals.js";
import { NEEDS_VIBE_ACCESS, hasVibeAccess } from "./journey.js";

const uuid = z.string().uuid();
const recordsSchema = z.object({
  of: z.enum(SCREEN_OF).optional(),
  view: z.enum(["list", "board", "number"]),
  filters: z.array(z.object({ field: z.string().max(60), op: z.string().max(20), value: z.union([z.string().max(100), z.number(), z.boolean(), z.array(z.string().max(100)).max(30)]).optional() })).max(20),
  columns: z.array(z.string().max(60)).max(20),
  groupBy: z.string().max(60).nullable().optional(),
  sort: z.object({ field: z.string().max(60), dir: z.enum(["asc", "desc"]) }).nullable().optional(),
  ask: z.string().max(30).nullable().optional(),
});
const placed = { tab: z.string().max(60).nullable().optional() };
const blockSchema = z.discriminatedUnion("kind", [
  recordsSchema.extend({ kind: z.literal("records"), title: z.string().max(120).nullable().optional(), actions: z.array(z.string().max(40)).max(10).optional(), ...placed }),
  z.object({ kind: z.literal("feature"), feature: z.string().max(40), ...placed }),
  z.object({ kind: z.literal("action"), action: z.string().max(40), label: z.string().max(120).nullable().optional(), open: z.boolean().optional(), ...placed }),
  z.object({ kind: z.literal("text"), text: z.string().max(4000), ...placed }),
]);
/** An app's blocks, or one set of records on its own, as screens were first saved. */
const defSchema = z.union([z.object({ blocks: z.array(blockSchema).max(40) }), recordsSchema]).transform((d) => appDef(d as AppDef));
const screenSchema = z.object({ name: z.string().trim().max(120), roles: z.array(z.string().max(20)).max(12), def: defSchema });
const proposeBody = z.object({
  message: z.string().trim().min(1).max(2000),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) })).max(20).default([]),
  working: screenSchema.nullable().optional(),
});
const saveBody = screenSchema.extend({
  screenId: uuid.nullable().optional(),
  /** The newest version when editing began, so nobody's change is silently overwritten. 0 for a new screen. */
  baseVersion: z.number().int().min(0),
  publish: z.boolean(),
});

type FieldsOf = (of?: ScreenOf) => ScreenField[];
/** What this customer's records can show, from their stages and their own fields. */
async function fieldsFor(db: Db): Promise<FieldsOf> {
  const { stages, fields } = await loadOntologyWithJourney(db), seen = new Map<string, ScreenField[]>();
  return (of = "deals") => seen.get(of) ?? seen.set(of, sourceFields(of, stages, fields)).get(of)!;
}
/** Who the viewer is, for the features and actions that are theirs. */
async function accessFor(db: Db, claude: boolean): Promise<ActionAccess> {
  const { plan, role } = (await db.query<{ plan: string; role: string }>("SELECT t.plan, app_user_role()::text AS role FROM tenants t WHERE t.id = app_tenant_id()")).rows[0]!;
  const overrides = Object.fromEntries((await db.query<{ feature: string; enabled: boolean }>("SELECT feature, enabled FROM tenant_feature_overrides")).rows.map((r) => [r.feature, r.enabled]));
  return { role, features: effectiveFeatures(plan, overrides), vibe: await hasVibeAccess(db), claude };
}

type Row = AppRecord & { proposal?: ScreenProposal };
/** Whether a screen needs anything from proposals, which take longer to read. */
const usesProposals = (d: ScreenDef) => d.of === "proposals" || [...d.columns, d.groupBy, d.sort?.field, ...d.filters.map((f) => f.field)].some((k) => k?.startsWith("p."));

/** The deals, or proposals, the signed-in person may see (row-level security decides), with every value the screen can use. */
async function loadRecords(db: Db, ctx: RequestContext, fields: ScreenField[], at: Date, def: ScreenDef): Promise<Row[]> {
  const rows = (await db.query<{ id: string; name: string; account_id: string | null; account: string | null; owner_id: string; owner: string; amount: string; stage: string; close_date: string | null;
    is_closed: boolean; is_won: boolean; rep_category: string | null; next_step: string | null; entered: Date | null; spoke: Date | null }>(
    `SELECT d.id, d.name, d.account_id, a.name AS account, d.owner_id, u.name AS owner, d.amount, d.stage, d.close_date::text, d.is_closed, d.is_won, d.rep_category, d.next_step,
       (SELECT max(h.entered_at) FROM deal_stage_history h WHERE h.deal_id = d.id AND h.stage = d.stage) AS entered,
       (SELECT max(e.occurred_at) FROM evidence e WHERE e.deal_id = d.id AND e.source_type <> 'rep_entry' AND e.occurred_at <= $1) AS spoke
     FROM deals d JOIN users u ON u.id = d.owner_id LEFT JOIN accounts a ON a.id = d.account_id`, [at])).rows;
  const truth = await truthForDeals(db, rows.map((r) => r.id), await loadWeights(db), at);
  const proposals = usesProposals(def) ? await proposalsForScreens(db) : new Map<string, ScreenProposal>();
  const custom = new Set(fields.filter((f) => /^(deal|account)\./.test(f.key)).map((f) => f.key));
  const values = custom.size ? (await db.query<{ concept: string; record_id: string; field_key: string; value: string | number | boolean; verified: boolean }>(
    `SELECT v.concept, v.record_id, v.field_key, v.value, (e.id IS NOT NULL AND e.status = 'verified' AND e.source_type <> 'rep_entry') AS verified
     FROM custom_field_values v LEFT JOIN evidence e ON e.id = v.evidence_id`)).rows : [];
  const own = new Map<string, typeof values>();
  for (const v of values) { const k = `${v.concept}:${v.record_id}`; own.set(k, [...(own.get(k) ?? []), v]); }
  const days = (d: Date | null) => (d ? Math.max(0, Math.floor((at.getTime() - d.getTime()) / 86_400_000)) : null);
  return rows.filter((r) => def.of !== "proposals" || proposals.has(r.id)).map((r) => {
    const p = proposals.get(r.id), t = truth.get(r.id)!, state: NonNullable<ScreenRecord["state"]> = {};
    const v: ScreenRecord["values"] = {
      name: r.name, account: r.account, owner: r.owner, mine: r.owner_id === ctx.userId, amount: Number(r.amount), stage: r.stage, status: r.is_closed ? (r.is_won ? "won" : "lost") : "open",
      close_date: r.close_date, category: r.rep_category, next_step: r.next_step, proof: t.score, days_in_stage: days(r.entered), days_quiet: days(r.spoke),
    };
    if (p) Object.assign(v, { "p.title": p.title, "p.summary": p.summary.map((x) => x.text).join(" ") || null, "p.status": p.status, "p.annual": p.annual, "p.sent": p.sentOn, "p.words": p.words });
    for (const q of t.questions) v[`q.${q.key}`] = q.status;
    for (const x of [...(own.get(`deal:${r.id}`) ?? []), ...(r.account_id ? own.get(`account:${r.account_id}`) ?? [] : [])]) {
      const k = `${x.concept}.${x.field_key}`;
      if (custom.has(k)) { v[k] = x.value; state[k] = x.verified ? "verified" : "claimed"; }
    }
    return { id: r.id, dealId: r.id, accountId: r.account_id, link: def.of === "proposals" && p ? `/proposals/${p.id}` : `/deals/${r.id}`, values: v, state, proposal: p };
  });
}

/** Runs a checked definition for the signed-in person, and sends back only what the screen shows. */
async function show(db: Db, ctx: RequestContext, def: ScreenDef, fields: ScreenField[], at: Date) {
  const fy = (await db.query<{ m: number }>("SELECT fiscal_year_start_month AS m FROM tenant_settings")).rows[0]?.m ?? 1;
  const r = runScreen(def, isDealLike(def) ? await loadRecords(db, ctx, fields, at, def) : await recordsOf(db, def.of!, at), fields, at.toISOString().slice(0, 10), fy);
  const deals = isDealLike(def), shown = (r.records as Row[]).slice(0, SCREEN_LIMITS.rows), ids = shown.map((x) => x.id);
  const asks = def.ask && deals ? new Map((await db.query<{ deal_id: string; at: Date }>(
    `SELECT r.deal_id, max(r.created_at) AS at FROM confirm_items i JOIN confirm_requests r ON r.id = i.request_id
     WHERE r.deal_id = ANY($1::uuid[]) AND i.question_key = $2 AND i.kind <> 'agreed' AND i.answer IS NULL AND r.completed_at IS NULL AND r.expires_at > $3 GROUP BY 1`, [ids, def.ask, at])).rows.map((x) => [x.deal_id, x.at])) : new Map<string, Date>();
  const questions = !deals ? [] : def.columns.filter((c) => c.startsWith("q.")).map((c) => c.slice(2));
  // Who said it, for the answers on screen: the newest piece behind each.
  const said = questions.length ? (await db.query<{ deal_id: string; question_key: string; speaker: string | null; text: string; at: Date }>(
    `SELECT DISTINCT ON (deal_id, question_key) deal_id, question_key, speaker, coalesce(quote, summary) AS text, occurred_at AS at FROM evidence
     WHERE deal_id = ANY($1::uuid[]) AND question_key = ANY($2::text[]) AND occurred_at <= $3 ORDER BY deal_id, question_key, occurred_at DESC, created_at DESC`, [ids, questions, at])).rows : [];
  const wants = new Set(["name", ...def.columns, ...(def.groupBy ? [def.groupBy] : []), "amount", ...(def.of === "proposals" ? ["p.annual"] : [])]);
  return {
    count: r.count, amount: r.amount, confirmed: r.confirmed, more: r.count - shown.length,
    groups: r.groups.map((g) => ({ ...g, ids: g.ids.filter((id) => ids.includes(id)) })),
    records: shown.map((x) => ({
      id: x.id, dealId: x.dealId, accountId: x.accountId, link: x.link, values: Object.fromEntries(Object.entries(x.values).filter(([k]) => wants.has(k))), state: Object.fromEntries(Object.entries(x.state ?? {}).filter(([k]) => wants.has(k))),
      hasProposal: !!x.proposal, summary: wants.has("p.summary") ? x.proposal?.summary ?? [] : [],
      said: Object.fromEntries(said.filter((e) => e.deal_id === x.id).map((e) => [`q.${e.question_key}`, { who: e.speaker, text: e.text, at: e.at }])),
      // Only the deal's owner writes to its buyer, and only while the answer is still open.
      canAsk: deals && !!def.ask && x.values.mine === true && x.values.status === "open" && x.values[`q.${def.ask}`] !== "verified",
      askedAt: asks.get(x.id) ?? null,
    })),
  };
}

/** Every set of records in an app, run for the signed-in person, in the order of its blocks. The other blocks load themselves. */
async function showAll(db: Db, ctx: RequestContext, d: AppDef, fieldsOf: FieldsOf, at: Date) {
  const out: (Awaited<ReturnType<typeof show>> | null)[] = [];
  for (const b of d.blocks) out.push(b.kind === "records" ? await show(db, ctx, b, fieldsOf(b.of), at) : null);
  return out;
}

/** Claude's app as a definition: "name" is always shown, repeats are dropped, and one choice becomes a list of one. */
const fromClaude = (a: NonNullable<BuildAppOutput["app"]>, fieldsOf: FieldsOf): BuiltApp => ({
  name: a.name.trim(), roles: [...new Set(a.roles)],
  def: { blocks: a.blocks.map((b): AppBlock => {
    if (b.kind !== "records") return b;
    const fields = fieldsOf(b.of);
    return { ...b, columns: [...new Set(b.columns)].filter((c) => c !== "name"), ask: b.ask as ScreenDef["ask"], actions: [...new Set(b.actions)],
      filters: b.filters.map((f) => (typeof f.value === "string" && fields.some((x) => x.key === f.field && x.type === "choice") ? { ...f, value: [f.value] } : f)) as ScreenDef["filters"] };
  }) },
});

/**
 * Apps a customer builds by describing them, from any of Selverity's records, features and actions. Someone with Vibe
 * access says what they want, sees it working, and publishes it to the menu for the roles they choose. An app is a
 * definition, never code, and each viewer gets only the parts and records that are already theirs.
 */
export const screenRoutes: FastifyPluginAsync<{ inContext: InContext; gateway?: AiGateway; now: () => Date }> = async (app, { inContext, gateway, now }) => {
  /** Why this person can't build, or null. */
  const blocked = async (db: Db) => (!(await hasVibeAccess(db)) ? NEEDS_VIBE_ACCESS : !(await hasBuilder(db)) ? { error: "Building apps isn't part of your plan" } : null);

  /** The live screens in this person's menu. */
  app.get("/screens", (req) =>
    inContext(req, async (db) => (await db.query<{ id: string; name: string }>(
      "SELECT id, name FROM custom_screens WHERE live_version IS NOT NULL AND (roles = '{}' OR app_user_role()::text = ANY (roles)) ORDER BY created_at")).rows));

  app.get("/screens/build", (req, reply) =>
    inContext(req, async (db) => {
      const no = await blocked(db);
      if (no) return reply.code(403).send(no);
      const screens = (await db.query(
        `SELECT s.id, s.live_version AS "liveVersion", s.name AS "liveName", v.version, v.name, v.roles, v.def, v.created_at AS at, u.name AS by
         FROM custom_screens s JOIN LATERAL (SELECT * FROM custom_screen_versions x WHERE x.screen_id = s.id ORDER BY x.version DESC LIMIT 1) v ON true JOIN users u ON u.id = v.created_by
         ORDER BY v.created_at DESC`)).rows;
      const fieldsOf = await fieldsFor(db);
      return { claude: !!gateway, examples: APP_EXAMPLES, rules: SCREEN_RULES, limits: { ...SCREEN_LIMITS, ...APP_LIMITS }, roles: ROLES.map((r) => ({ key: r.key, label: r.label })),
        sources: RECORD_SOURCES.map(({ key, label, one, columns, sort, group }) => ({ key, label, one, columns, sort, group, fields: fieldsOf(key).map((f) => ({ ...f, group: canGroupBy(f) })) })),
        features: APP_FEATURES.map(({ key, label, about }) => ({ key, label, about })), actions: Object.entries(APP_ACTIONS).map(([key, a]) => ({ key, label: a.label, about: a.about })),
        screens: screens.map((s) => ({ ...s, def: appDef(s.def) })), access: await accessFor(db, !!gateway) };
    }),
  );

  app.get<{ Params: { id: string } }>("/screens/:id/versions", (req, reply) =>
    inContext(req, async (db) => {
      const no = await blocked(db);
      if (no) return reply.code(403).send(no);
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "App not found" });
      return (await db.query("SELECT v.version, v.name, v.roles, v.def, v.created_at AS at, u.name AS by FROM custom_screen_versions v JOIN users u ON u.id = v.created_by WHERE v.screen_id = $1 ORDER BY v.version DESC LIMIT 20", [req.params.id])).rows.map((v) => ({ ...v, def: appDef(v.def) }));
    }),
  );

  /** What was asked for, as a screen. Nothing is saved. */
  app.post("/screens/propose", (req, reply) =>
    inContext(req, async (db) => {
      const no = await blocked(db);
      if (no) return reply.code(403).send(no);
      const b = proposeBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Say what you'd like to build" });
      const fieldsOf = await fieldsFor(db), current = (b.data.working ?? null) as BuiltApp | null;
      // "My proposals" from someone who owns no deals, such as an admin, means the ones they can see. Otherwise the list would be empty.
      const isMine = (x: AppBlock) => x.kind === "records" && isDealLike(x) && x.filters.some((f) => f.field === "mine" && f.value === true);
      const ownsNone = /\bmy\b/i.test(b.data.message) && !current?.def.blocks.some(isMine) && !(await db.query("SELECT 1 FROM deals WHERE owner_id = app_user_id() LIMIT 1")).rowCount;
      const whose = <T extends { reply: string; screen: BuiltApp | null }>(r: T): T => {
        const hit = ownsNone && r.screen?.def.blocks.find(isMine);
        if (!hit || hit.kind !== "records") return r;
        return { ...r, reply: `${r.reply} You don't own any deals yourself, so this shows all the ${hit.of ?? "deals"} you can see.`,
          screen: { ...r.screen!, def: { blocks: r.screen!.def.blocks.map((x) => (isMine(x) && x.kind === "records" ? { ...x, filters: x.filters.filter((f) => f.field !== "mine") } : x)) } } };
      };
      const inWords = (notice: string | null) => {
        const w = appFromWords(b.data.message, current, fieldsOf);
        const problems = w.app ? appProblems(w.app, fieldsOf) : [];
        return problems.length ? { by: "app" as const, notice, reply: `I couldn't build that. ${problems[0]}`, rule: null, screen: null } : whose({ by: "app" as const, notice, reply: w.reply, rule: w.rule ?? null, screen: w.app });
      };
      if (!gateway) return inWords(null);
      const input = {
        request: b.data.message, conversation: b.data.history, app: current && { name: current.name, roles: current.roles, blocks: current.def.blocks },
        sources: RECORD_SOURCES.map((x) => ({ key: x.key, about: x.about, fields: x.key === "proposals" ? [] : fieldsOf(x.key).map((f) => ({ key: f.key, label: f.label, type: f.type, ...(f.options ? { options: f.options } : {}), ops: FILTER_OPS[f.type], group: canGroupBy(f) })) })),
        features: APP_FEATURES.map(({ key, about, subject }) => ({ key, about, ...(subject ? { subject } : {}) })), actions: Object.entries(APP_ACTIONS).map(([key, a]) => ({ key, about: a.about })),
        roles: ROLES.map((r) => ({ key: r.key, label: r.label })), askable: ASKABLE, rules: SCREEN_RULES, today: now().toISOString().slice(0, 10),
      };
      const unavailable = "Claude couldn't answer just now, so Selverity read this from your words alone.";
      try {
        let out = (await gateway.run(db, req.ctx, buildAppV1, input, [])).output;
        let app = out.app && fromClaude(out.app, fieldsOf), problems = app ? appProblems(app, fieldsOf) : [];
        if (app && problems.length) {
          out = (await gateway.run(db, req.ctx, buildAppV1, { ...input, problems, previous: out.app }, [])).output;
          app = out.app && fromClaude(out.app, fieldsOf);
          problems = app ? appProblems(app, fieldsOf) : [];
          if (problems.length) return inWords("Claude's version didn't pass Selverity's checks, so this was read from your words alone.");
        }
        return whose({ by: "claude" as const, notice: null, reply: out.reply, rule: null, screen: app || null });
      } catch (e) { if (e instanceof OutputError || e instanceof Anthropic.APIError) return inWords(unavailable); throw e; }
    }),
  );

  app.post("/screens/preview", (req, reply) =>
    inContext(req, async (db) => {
      const no = await blocked(db);
      if (no) return reply.code(403).send(no);
      const b = screenSchema.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "That isn't something Selverity can read" });
      const s = b.data as BuiltApp, fieldsOf = await fieldsFor(db), problems = appProblems(s, fieldsOf);
      // A missing name doesn't stop the preview, only saving. Everything else has to be right first.
      const stops = appProblems({ ...s, name: "Preview" }, fieldsOf);
      return { problems, results: stops.length ? null : await showAll(db, req.ctx, s.def, fieldsOf, now()) };
    }),
  );

  /** Saves a version, as a draft or live. Checked again here, whatever the browser sent. */
  app.post("/screens", (req, reply) =>
    inContext(req, async (db) => {
      const no = await blocked(db);
      if (no) return reply.code(403).send(no);
      const b = saveBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "That isn't something Selverity can read" });
      const { screenId, baseVersion, publish, ...rest } = b.data, s = rest as BuiltApp;
      const problems = appProblems(s, await fieldsFor(db));
      if (problems.length) return reply.code(422).send({ error: "This app can't be saved yet", problems });
      let id = screenId ?? null, version = 1;
      if (id) {
        const row = (await db.query<{ live_version: number | null }>("SELECT live_version FROM custom_screens WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!row) return reply.code(404).send({ error: "App not found" });
        const last = (await db.query<{ v: number }>("SELECT max(version) AS v FROM custom_screen_versions WHERE screen_id = $1", [id])).rows[0]!.v;
        if (last !== baseVersion) return reply.code(409).send({ error: "Someone else changed this app while you were working. Open it again so you build on their version." });
        version = last + 1;
      }
      if (publish && (await liveCount(db, id)) >= SCREEN_LIMITS.live) return reply.code(422).send({ error: FULL });
      id ??= (await db.query<{ id: string }>("INSERT INTO custom_screens (tenant_id, name, roles, def, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id", [req.ctx.tenantId, s.name, s.roles, JSON.stringify(s.def), req.ctx.userId])).rows[0]!.id;
      await db.query("INSERT INTO custom_screen_versions (screen_id, tenant_id, version, name, roles, def, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)", [id, req.ctx.tenantId, version, s.name, s.roles, JSON.stringify(s.def), req.ctx.userId]);
      if (publish) await db.query("UPDATE custom_screens SET live_version = $2, name = $3, roles = $4, def = $5 WHERE id = $1", [id, version, s.name, s.roles, JSON.stringify(s.def)]);
      await audit(db, req.ctx, { actorType: "user", action: publish ? "screen.publish" : "screen.draft", entityType: "screen", entityId: id, details: { name: s.name, version, roles: s.roles } });
      return reply.code(201).send({ id, version, live: publish });
    }),
  );

  /** Makes a saved version live, an earlier one included, or takes the screen out of everyone's menu (version null). */
  app.post<{ Params: { id: string } }>("/screens/:id/live", (req, reply) =>
    inContext(req, async (db) => {
      const no = await blocked(db);
      if (no) return reply.code(403).send(no);
      const b = z.object({ version: z.number().int().min(1).nullable() }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Say which version" });
      const id = req.params.id;
      if (!uuid.safeParse(id).success || !(await db.query("SELECT 1 FROM custom_screens WHERE id = $1 FOR UPDATE", [id])).rowCount) return reply.code(404).send({ error: "App not found" });
      if (b.data.version === null) {
        await db.query("UPDATE custom_screens SET live_version = NULL WHERE id = $1", [id]);
        await audit(db, req.ctx, { actorType: "user", action: "screen.take_down", entityType: "screen", entityId: id });
        return { live: false };
      }
      const v = (await db.query<{ name: string; roles: string[]; def: AppDef | ScreenDef }>("SELECT name, roles, def FROM custom_screen_versions WHERE screen_id = $1 AND version = $2", [id, b.data.version])).rows[0];
      if (!v) return reply.code(404).send({ error: "Version not found" });
      const problems = appProblems({ ...v, def: appDef(v.def) }, await fieldsFor(db));
      if (problems.length) return reply.code(422).send({ error: "This version can't go live any more", problems });
      if ((await liveCount(db, id)) >= SCREEN_LIMITS.live) return reply.code(422).send({ error: FULL });
      await db.query("UPDATE custom_screens SET live_version = $2, name = $3, roles = $4, def = $5 WHERE id = $1", [id, b.data.version, v.name, v.roles, JSON.stringify(v.def)]);
      await audit(db, req.ctx, { actorType: "user", action: "screen.publish", entityType: "screen", entityId: id, details: { name: v.name, version: b.data.version, roles: v.roles } });
      return { live: true };
    }),
  );

  /** The deals, accounts or meetings a feature can be opened on, soonest or largest first. */
  app.get<{ Params: { kind: string } }>("/screens/choices/:kind", (req, reply) =>
    inContext(req, async (db) => {
      const sql = { deal: "SELECT id, name AS label FROM deals WHERE NOT is_closed ORDER BY amount DESC LIMIT 300", account: "SELECT id, name AS label FROM accounts ORDER BY name LIMIT 500",
        meeting: "SELECT id, coalesce(subject, 'Meeting') || ', ' || to_char(occurred_at, 'FMMon FMDD') AS label FROM activities WHERE kind = 'meeting' AND owner_id = app_user_id() ORDER BY (occurred_at < $1), abs(extract(epoch FROM occurred_at - $1)) LIMIT 100" }[req.params.kind];
      if (!sql) return reply.code(404).send({ error: "There's nothing to choose from" });
      return (await db.query<{ id: string; label: string }>(sql, sql.includes("$1") ? [now()] : [])).rows;
    }),
  );

  /** A live app, as the viewer. */
  app.get<{ Params: { id: string } }>("/screens/:id", (req, reply) =>
    inContext(req, async (db) => {
      const s = uuid.safeParse(req.params.id).success ? (await db.query<{ id: string; name: string; roles: string[]; def: AppDef | ScreenDef }>("SELECT id, name, roles, def FROM custom_screens WHERE id = $1 AND live_version IS NOT NULL", [req.params.id])).rows[0] : undefined;
      if (!s) return reply.code(404).send({ error: "This app isn't available. It may have been taken down." });
      const fieldsOf = await fieldsFor(db), access = await accessFor(db, !!gateway);
      // Each viewer gets the features and buttons that are theirs. Nothing here grants one: the feature's own checks still apply.
      const may = new Set(appActionsFor(access));
      const blocks = appDef(s.def).blocks.flatMap((b): AppBlock[] => {
        if (b.kind === "feature") { const f = appFeature(b.feature); return f && mayOpen(f, access) ? [b] : []; }
        if (b.kind === "action") return may.has(b.action) ? [b] : [];
        if (b.kind === "text") return [b];
        // A column whose field was removed just goes. A missing condition would change which records show, so the app stops and says so.
        const known = new Set(fieldsOf(b.of).map((f) => f.key));
        return [{ ...b, columns: b.columns.filter((c) => known.has(c)), actions: (b.actions ?? []).filter((a) => may.has(a)) }];
      });
      const def = { blocks }, problems = blocks.length ? appProblems({ ...s, def }, fieldsOf) : [];
      return { id: s.id, name: s.name, def, canBuild: !(await blocked(db)), problems, results: problems.length ? null : await showAll(db, req.ctx, def, fieldsOf, now()),
        fields: blocks.map((b) => (b.kind === "records" ? fieldsOf(b.of).filter((f) => b.columns.includes(f.key) || f.key === b.groupBy || b.filters.some((x) => x.field === f.key)) : null)) };
    }),
  );
};

const FULL = `Your company already has ${SCREEN_LIMITS.live} live apps. Take one down first.`;
/** Live screens other than this one. */
const liveCount = async (db: Db, except: string | null) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM custom_screens WHERE live_version IS NOT NULL AND id IS DISTINCT FROM $1", [except])).rows[0]!.n;
