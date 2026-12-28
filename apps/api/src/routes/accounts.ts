import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { buildProposalContent, combineResearch, computeValue, computeVision, domainOfWebsite, LEADER_ROLES, planReadiness, websiteProblem, type PlanInput, type ResearchPart } from "@verity/core";
import { audit, type Db } from "@verity/db";
import { draftAccountPlanV1, keepOnlyRealSources, type AiGateway, type CompanyResearch, type ResearchFocus, type SellingContext } from "@verity/ai";
import type { RequestContext } from "@verity/db";
import type { InContext } from "../app.js";
import { ourDomains } from "./confirm.js";

const SOURCE = z.enum(["call", "meeting", "email", "document", "guess"]);
const ROLE = z.enum(["champion", "economic_buyer", "influencer", "blocker", "unknown"]);
const uuid = z.string().uuid();

const scalars = z.object({
  relationshipHistory: z.string().max(4000).nullable(),
  annualRevenue: z.number().nonnegative().nullable(),
  priorityText: z.string().max(2000).nullable(), prioritySource: SOURCE.nullable(), prioritySourceRef: z.string().max(500).nullable(),
  currentState: z.string().max(4000).nullable(), currentStateSource: SOURCE.nullable(), futureState: z.string().max(4000).nullable(),
  futureStateSource: SOURCE.nullable(), futureStateSourceRef: z.string().max(500).nullable(),
  ttvDays: z.number().int().positive().nullable(), ttvMilestone: z.string().max(500).nullable(), ttvBuyerConfirmed: z.boolean(),
}).partial();

const COLUMNS: Record<string, string> = {
  relationshipHistory: "relationship_history", annualRevenue: "annual_revenue", priorityText: "priority_text", prioritySource: "priority_source",
  prioritySourceRef: "priority_source_ref", currentState: "current_state", futureState: "future_state", futureStateSource: "future_state_source",
  futureStateSourceRef: "future_state_source_ref", currentStateSource: "current_state_source", ttvDays: "ttv_days", ttvMilestone: "ttv_milestone", ttvBuyerConfirmed: "ttv_buyer_confirmed",
};

const lists = {
  stakeholders: z.array(z.object({ name: z.string().min(1).max(200), title: z.string().max(200).nullable().optional(), source: z.string().max(40).default("rep"),
    suggestedRole: ROLE.nullable().optional(), confirmedRole: ROLE.nullable().optional(), visionConfirmed: z.boolean().default(false) })).max(50),
  valueItems: z.array(z.object({ kind: z.enum(["annual", "ongoing"]), label: z.string().min(1).max(300), amount: z.number().nonnegative(),
    calculation: z.string().max(1000).nullable().optional(), sourceRef: z.string().max(500).nullable().optional(), buyerConfirmed: z.boolean().default(false) })).max(50),
  capabilities: z.array(z.object({ capability: z.string().min(1).max(500), coverage: z.enum(["full", "partial", "none", "unknown"]).default("unknown"),
    sourceRef: z.string().max(500).nullable().optional() })).max(50),
  steps: z.array(z.object({ text: z.string().min(1).max(500), ownerName: z.string().max(200).nullable().optional(),
    dueDate: z.string().date().nullable().optional(), committed: z.boolean().default(false) })).max(30),
};

/** A leader who doesn't own an open deal on the account: nobody picks whose email counts on their own deal. */
export async function canSetWebsite(db: Db, accountId: string): Promise<boolean> {
  const r = (await db.query<{ role: string; owns: boolean }>(
    "SELECT role, EXISTS (SELECT 1 FROM deals WHERE account_id = $1 AND owner_id = app_user_id() AND NOT is_closed) AS owns FROM users WHERE id = app_user_id()", [accountId])).rows[0]!;
  return (LEADER_ROLES as string[]).includes(r.role) && !r.owns;
}

/** Everything about one account's plan, plus live Value and Vision scores and the readiness gate. */
export async function loadPlan(db: Db, accountId: string) {
  const account = (await db.query("SELECT id, name, owner_id, website FROM accounts WHERE id = $1", [accountId])).rows[0];
  if (!account) return null;
  const plan = (await db.query("SELECT * FROM account_plans WHERE account_id = $1", [accountId])).rows[0];
  const deals = (await db.query("SELECT id, name, amount, stage, close_date, is_closed FROM deals WHERE account_id = $1 ORDER BY amount DESC", [accountId])).rows
    .map((d) => ({ ...d, amount: Number(d.amount) }));
  if (!plan) return { account, plan: null, deals, stakeholders: [], valueItems: [], capabilities: [], steps: [], value: null, vision: null, readiness: null };

  const [stakeholders, valueItems, capabilities, steps] = (await Promise.all([
    db.query("SELECT * FROM plan_stakeholders WHERE plan_id = $1 ORDER BY name", [plan.id]),
    db.query("SELECT * FROM plan_value_items WHERE plan_id = $1 ORDER BY kind, amount DESC", [plan.id]),
    db.query("SELECT * FROM plan_capabilities WHERE plan_id = $1 ORDER BY capability", [plan.id]),
    db.query("SELECT * FROM plan_steps WHERE plan_id = $1 ORDER BY position", [plan.id]),
  ]).then((rs) => rs.map((r) => r.rows))) as [any[], any[], any[], any[]];
  // Someone counts as "contacted" if they spoke on a call or appear in evidence on any of this account's deals.
  const spoke = new Set((await db.query<{ n: string }>(
    `SELECT lower(speaker) AS n FROM evidence WHERE deal_id IN (SELECT id FROM deals WHERE account_id = $1) AND speaker IS NOT NULL AND source_type <> 'rep_entry'
     UNION SELECT lower(t.speaker) FROM transcript_lines t JOIN calls c ON c.id = t.call_id WHERE c.deal_id IN (SELECT id FROM deals WHERE account_id = $1) AND t.side = 'buyer'`,
    [accountId],
  )).rows.map((r) => r.n));

  const people = stakeholders.map((s) => ({ ...s, contacted: spoke.has(String(s.name).toLowerCase()) }));
  const input: PlanInput = {
    annualRevenue: plan.annual_revenue === null ? null : Number(plan.annual_revenue),
    relationshipHistory: plan.relationship_history, priorityText: plan.priority_text, prioritySource: plan.priority_source,
    currentState: plan.current_state, futureState: plan.future_state, futureStateSource: plan.future_state_source,
    ttvDays: plan.ttv_days, ttvMilestone: plan.ttv_milestone, ttvBuyerConfirmed: plan.ttv_buyer_confirmed,
    stakeholders: people.map((s) => ({ name: s.name, confirmedRole: s.confirmed_role, visionConfirmed: s.vision_confirmed, contacted: s.contacted })),
    valueItems: valueItems.map((v) => ({ kind: v.kind, amount: Number(v.amount), buyerConfirmed: v.buyer_confirmed })),
    capabilities: capabilities.map((c) => ({ coverage: c.coverage })),
    steps: steps.map((s) => ({ committed: s.committed })),
  };
  return {
    account, deals, plan,
    stakeholders: people, valueItems: valueItems.map((v) => ({ ...v, amount: Number(v.amount) })), capabilities, steps,
    value: computeValue(input), vision: computeVision(input), readiness: planReadiness(input),
  };
}

async function planId(db: Db, accountId: string): Promise<string | null> {
  return (await db.query<{ id: string }>("SELECT id FROM account_plans WHERE account_id = $1", [accountId])).rows[0]?.id ?? null;
}

/** Any edit to a ready plan sends it back to draft, so "ready" always means "checked as it stands". */
const touch = (db: Db, id: string) => db.query("UPDATE account_plans SET updated_at = now(), status = 'draft', ready_at = NULL WHERE id = $1", [id]);

export type Researcher = (db: Db, ctx: RequestContext, company: { name: string; website: string | null }, focus: ResearchFocus, selling: SellingContext | null) => Promise<CompanyResearch>;

const newAccount = z.object({ name: z.string().min(2).max(200), website: z.string().max(300).nullable().optional() });

export const accountRoutes: FastifyPluginAsync<{ inContext: InContext; gateway?: AiGateway }> = async (app, { inContext, gateway }) => {
  /** A rep adds a prospect account (not yet in the CRM) by company name and website. */
  app.post("/accounts", (req, reply) =>
    inContext(req, async (db) => {
      const b = newAccount.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Company name is required", details: b.error.issues });
      const website = b.data.website?.trim().replace(/^https?:\/\//, "").replace(/\/$/, "") || null;
      const id = (await db.query<{ id: string }>("INSERT INTO accounts (tenant_id, name, owner_id, website) VALUES ($1, $2, app_user_id(), $3) RETURNING id",
        [req.ctx.tenantId, b.data.name.trim(), website])).rows[0]!.id;
      await db.query("INSERT INTO account_plans (tenant_id, account_id) VALUES ($1, $2)", [req.ctx.tenantId, id]);
      await audit(db, req.ctx, { actorType: "user", action: "account.create", entityType: "account", entityId: id, details: { name: b.data.name, website } });
      return reply.code(201).send({ id });
    }),
  );

  /**
   * An account's website decides whose email counts as the buyer's own words, so a rep can't change it, and neither can
   * a leader on a deal of their own.
   */
  app.put<{ Params: { id: string } }>("/accounts/:id/website", (req, reply) =>
    inContext(req, async (db) => {
      const b = z.object({ website: z.string().trim().min(1).max(300) }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Enter a website, like ridgeline.com." });
      const acct = (await db.query<{ id: string; name: string; website: string | null }>("SELECT id, name, website FROM accounts WHERE id::text = $1 FOR UPDATE", [req.params.id])).rows[0];
      if (!acct) return reply.code(404).send({ error: "Account not found" });
      const role = (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role;
      if (!(LEADER_ROLES as string[]).includes(role)) return reply.code(403).send({ error: "Only managers and leaders can change an account's website" });
      if (!(await canSetWebsite(db, acct.id)))
        return reply.code(403).send({ error: "You own an open deal on this account, so another manager or admin has to change its website" });
      const problem = websiteProblem(b.data.website, await ourDomains(db));
      if (problem) return reply.code(400).send({ error: problem });
      const website = domainOfWebsite(b.data.website)!;
      await db.query("UPDATE accounts SET website = $2 WHERE id = $1", [acct.id, website]);
      // A link already sent to an address that no longer matches would still count as the buyer's own words.
      const withdrawn = (await db.query<{ n: number }>("SELECT withdraw_stale_confirms($1) AS n", [acct.id])).rows[0]!.n;
      await audit(db, req.ctx, { actorType: "user", action: "account.website", entityType: "account", entityId: acct.id, details: { name: acct.name, from: acct.website, to: website, withdrawn } });
      return { website, withdrawn };
    }),
  );

  app.get("/accounts", (req) =>
    inContext(req, async (db) => {
      const accounts = (await db.query(
        `SELECT a.id, a.name, u.name AS owner_name, p.status AS plan_status, p.updated_at AS plan_updated_at,
           COALESCE(SUM(d.amount) FILTER (WHERE NOT d.is_closed), 0) AS open_amount, COUNT(d.id) FILTER (WHERE NOT d.is_closed) AS open_deals
         FROM accounts a LEFT JOIN users u ON u.id = a.owner_id LEFT JOIN account_plans p ON p.account_id = a.id LEFT JOIN deals d ON d.account_id = a.id
         GROUP BY a.id, u.name, p.status, p.updated_at ORDER BY open_amount DESC, a.name`,
      )).rows;
      const out = [];
      for (const a of accounts) {
        const full = a.plan_status ? await loadPlan(db, a.id) : null;
        out.push({
          id: a.id, name: a.name, ownerName: a.owner_name, openAmount: Number(a.open_amount), openDeals: Number(a.open_deals),
          planStatus: a.plan_status ?? "none",
          value: full?.value?.score ?? null, vision: full?.vision?.score ?? null, readiness: full?.readiness?.pct ?? null,
        });
      }
      return out;
    }),
  );

  app.get<{ Params: { id: string } }>("/accounts/:id/plan", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Invalid account ID" });
      const p = await loadPlan(db, req.params.id);
      return p ?? reply.code(404).send({ error: "Account not found" });
    }),
  );

  app.post<{ Params: { id: string } }>("/accounts/:id/plan", (req, reply) =>
    inContext(req, async (db) => {
      const acct = (await db.query("SELECT id FROM accounts WHERE id = $1", [req.params.id])).rows[0];
      if (!acct) return reply.code(404).send({ error: "Account not found" });
      await db.query("INSERT INTO account_plans (tenant_id, account_id) VALUES ($1, $2) ON CONFLICT (tenant_id, account_id) DO NOTHING", [req.ctx.tenantId, acct.id]);
      await audit(db, req.ctx, { actorType: "user", action: "plan.create", entityType: "account", entityId: acct.id });
      return reply.code(201).send(await loadPlan(db, acct.id));
    }),
  );

  app.patch<{ Params: { id: string } }>("/accounts/:id/plan", (req, reply) =>
    inContext(req, async (db) => {
      const b = scalars.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid plan update", details: b.error.issues });
      const id = await planId(db, req.params.id);
      if (!id) return reply.code(404).send({ error: "Plan not found" });
      const entries = Object.entries(b.data);
      if (entries.length) {
        const sets = entries.map(([k], i) => `${COLUMNS[k]} = $${i + 1}`);
        await db.query(`UPDATE account_plans SET ${sets.join(", ")} WHERE id = $${entries.length + 1}`, [...entries.map(([, v]) => v), id]);
        await touch(db, id);
        await audit(db, req.ctx, { actorType: "user", action: "plan.update", entityType: "account_plan", entityId: id, details: { fields: entries.map(([k]) => k) } });
      }
      return loadPlan(db, req.params.id);
    }),
  );

  // Replace-a-list endpoints: the screen sends the whole list each time.
  const listRoute = <K extends keyof typeof lists>(path: string, key: K, table: string, insert: (row: z.infer<(typeof lists)[K]>[number], i: number) => [string[], unknown[]]) =>
    app.put<{ Params: { id: string } }>(`/accounts/:id/plan/${path}`, (req, reply) =>
      inContext(req, async (db) => {
        const b = lists[key].safeParse(req.body);
        if (!b.success) return reply.code(400).send({ error: "Invalid list", details: b.error.issues });
        const id = await planId(db, req.params.id);
        if (!id) return reply.code(404).send({ error: "Plan not found" });
        // The screen doesn't send a person's email or where they were found, so carry both over by name.
        const known = key === "stakeholders" ? (await db.query<{ name: string; email: string | null; source_url: string | null }>("SELECT name, email, source_url FROM plan_stakeholders WHERE plan_id = $1", [id])).rows : [];
        await db.query(`DELETE FROM ${table} WHERE plan_id = $1`, [id]);
        for (const [i, row] of (b.data as z.infer<(typeof lists)[K]>).entries()) {
          const [cols, vals] = insert(row as z.infer<(typeof lists)[K]>[number], i);
          await db.query(
            `INSERT INTO ${table} (tenant_id, plan_id, ${cols.join(", ")}) VALUES ($1, $2, ${cols.map((_, j) => `$${j + 3}`).join(", ")})`,
            [req.ctx.tenantId, id, ...vals],
          );
        }
        for (const k of known) if (k.email || k.source_url) await db.query("UPDATE plan_stakeholders SET email = $3, source_url = $4 WHERE plan_id = $1 AND lower(name) = lower($2)", [id, k.name, k.email, k.source_url]);
        await touch(db, id);
        await audit(db, req.ctx, { actorType: "user", action: `plan.${path}`, entityType: "account_plan", entityId: id, details: { count: b.data.length } });
        return loadPlan(db, req.params.id);
      }),
    );
  listRoute("stakeholders", "stakeholders", "plan_stakeholders", (s) => [
    ["name", "title", "source", "suggested_role", "confirmed_role", "vision_confirmed"], [s.name, s.title ?? null, s.source, s.suggestedRole ?? null, s.confirmedRole ?? null, s.visionConfirmed]]);
  listRoute("value-items", "valueItems", "plan_value_items", (v) => [
    ["kind", "label", "amount", "calculation", "source_ref", "buyer_confirmed"], [v.kind, v.label, v.amount, v.calculation ?? null, v.sourceRef ?? null, v.buyerConfirmed]]);
  listRoute("capabilities", "capabilities", "plan_capabilities", (c) => [["capability", "coverage", "source_ref"], [c.capability, c.coverage, c.sourceRef ?? null]]);
  listRoute("steps", "steps", "plan_steps", (s, i) => [["position", "text", "owner_name", "due_date", "committed"], [i, s.text, s.ownerName ?? null, s.dueDate ?? null, s.committed]]);

  /**
   * Proposal content built from the account plan. The proposal builder reads this, so proposals always use the plan's
   * current state, future state, value model, capabilities, time to value and action plan, with sourcing shown per section.
   * Price is the largest open deal's amount until quoting (module 6) sets a primary quote.
   */
  app.get<{ Params: { id: string } }>("/accounts/:id/proposal-content", (req, reply) =>
    inContext(req, async (db) => {
      const p = await loadPlan(db, req.params.id);
      if (!p) return reply.code(404).send({ error: "Account not found" });
      if (!p.plan) return reply.code(409).send({ error: "Build the account plan first. Proposals are drafted from it." });
      const open = p.deals.filter((d) => !d.is_closed);
      const content = buildProposalContent({
        accountName: p.account.name, priorityText: p.plan.priority_text, prioritySource: p.plan.priority_source,
        currentState: p.plan.current_state, currentStateSource: p.plan.current_state_source, futureState: p.plan.future_state, futureStateSource: p.plan.future_state_source,
        ttvDays: p.plan.ttv_days, ttvMilestone: p.plan.ttv_milestone, ttvBuyerConfirmed: p.plan.ttv_buyer_confirmed,
        stakeholders: p.stakeholders.map((s) => ({ name: s.name, title: s.title, confirmedRole: s.confirmed_role })),
        valueItems: p.valueItems.map((v) => ({ kind: v.kind, label: v.label, amount: v.amount, calculation: v.calculation, buyerConfirmed: v.buyer_confirmed })),
        capabilities: p.capabilities.map((c) => ({ capability: c.capability, coverage: c.coverage })),
        steps: p.steps.map((s) => ({ text: s.text, ownerName: s.owner_name, dueDate: s.due_date, committed: s.committed })),
        price: open.length ? Math.max(...open.map((d) => d.amount)) : null,
      });
      return { planStatus: p.plan.status, readiness: p.readiness, researchSources: p.plan.research_sources, ...content };
    }),
  );

  /** The readiness gate: a plan can only be marked ready when every gap is closed. */
  app.post<{ Params: { id: string } }>("/accounts/:id/plan/ready", (req, reply) =>
    inContext(req, async (db) => {
      const p = await loadPlan(db, req.params.id);
      if (!p || !p.plan || !p.readiness || !p.value || !p.vision) return reply.code(404).send({ error: "Plan not found" });
      if (p.readiness.gaps.length) return reply.code(422).send({ error: "Plan has gaps", problems: p.readiness.gaps });
      await db.query("UPDATE account_plans SET status = 'ready', ready_at = now() WHERE id = $1", [p.plan.id]);
      await audit(db, req.ctx, { actorType: "user", action: "plan.ready", entityType: "account_plan", entityId: p.plan.id, details: { value: p.value.score, vision: p.vision.score } });
      return loadPlan(db, req.params.id);
    }),
  );

  /**
   * Claude drafts the plan from this account's deal evidence and any research notes. It only fills empty sections,
   * never overwrites what the rep entered, never marks anything as buyer-confirmed, and only keeps sources that exist.
   */
  app.post<{ Params: { id: string }; Body: { researchNotes?: string } }>("/accounts/:id/plan/draft", (req, reply) =>
    inContext(req, async (db) => {
      if (!gateway) return reply.code(503).send({ error: "AI drafting is turned off on this server" });
      const acct = (await db.query("SELECT id FROM accounts WHERE id = $1", [req.params.id])).rows[0];
      if (!acct) return reply.code(404).send({ error: "Account not found" });
      const saved = combineResearch((await db.query<ResearchPart>("SELECT focus, notes, sources FROM account_research WHERE account_id = $1 ORDER BY focus", [req.params.id])).rows);
      const notes = [saved.notes, (req.body?.researchNotes ?? "").slice(0, 30000)].filter(Boolean).join("\n\n");
      return runDraft(db, req.ctx, gateway, req.params.id, notes, saved.sources);
    }),
  );
};

/**
 * Claude drafts the plan from this account's deal evidence and research notes. It only fills empty sections,
 * never overwrites what the rep entered, never marks anything as buyer-confirmed, and only keeps sources that exist.
 */
export async function runDraft(db: Db, ctx: RequestContext, gateway: AiGateway, accountId: string, researchNotes: string, researchSources: CompanyResearch["sources"]) {
  if (!(await planId(db, accountId))) await db.query("INSERT INTO account_plans (tenant_id, account_id) VALUES ($1, $2)", [ctx.tenantId, accountId]);
  const plan = (await loadPlan(db, accountId))!;
  if (!plan.plan) throw new Error("plan missing");
  const evidence = (await db.query(
    `SELECT id, question_key, speaker, COALESCE(quote, summary) AS text FROM evidence
     WHERE deal_id IN (SELECT id FROM deals WHERE account_id = $1) AND source_type <> 'rep_entry' ORDER BY occurred_at DESC LIMIT 80`, [accountId],
  )).rows;
  const input = {
    accountName: plan.account.name, deals: plan.deals.map((d) => ({ name: d.name, amount: d.amount, stage: d.stage })),
    evidence: evidence.map((e) => ({ id: e.id, question: e.question_key, speaker: e.speaker, text: e.text })), researchNotes,
  };
  const dealIds = plan.deals.map((d) => d.id);
  const { output, aiCallId } = await gateway.run(db, ctx, draftAccountPlanV1, input, dealIds.map((id) => ({ dealId: id, ref: `account:${accountId}` })));
  const d = keepOnlyRealSources(input, output);
  const urlFor = (n: number | null | undefined) => researchSources.find((s) => s.n === n)?.url ?? null;
  const snapshot = d.snapshot.map((f) => ({ label: f.label, value: f.value, source: f.source, url: f.source === "research_notes" ? urlFor(f.sourceN) : null }));
  const pl = plan.plan;
  const ref = (id: string | null) => (id ? `evidence:${id}` : null);
  const src = (id: string | null) => (id ? "call" : "guess");
  await db.query(
    `UPDATE account_plans SET
       -- Nobody edits the facts by hand, so new research replaces them.
       snapshot = CASE WHEN jsonb_array_length($1::jsonb) > 0 THEN $1::jsonb ELSE snapshot END,
       annual_revenue = COALESCE(annual_revenue, $2),
       priority_text = COALESCE(priority_text, $3), priority_source = COALESCE(priority_source, $4), priority_source_ref = COALESCE(priority_source_ref, $5),
       current_state = COALESCE(current_state, $6),
       future_state = COALESCE(future_state, $7), future_state_source = COALESCE(future_state_source, $8), future_state_source_ref = COALESCE(future_state_source_ref, $9),
       drafted_by_ai_call = $10, updated_at = now(), status = 'draft', ready_at = NULL
     WHERE id = $11`,
    [JSON.stringify(snapshot), d.annualRevenue, d.priority?.text ?? null, d.priority ? src(d.priority.evidenceId) : null, ref(d.priority?.evidenceId ?? null),
     d.currentState?.text ?? null, d.futureState?.text ?? null, d.futureState ? src(d.futureState.evidenceId) : null, ref(d.futureState?.evidenceId ?? null), aiCallId, pl.id],
  );
  const empty = async (table: string) => Number((await db.query(`SELECT count(*) FROM ${table} WHERE plan_id = $1`, [pl.id])).rows[0].count) === 0;
  const ins = (table: string, cols: string[], vals: unknown[]) =>
    db.query(`INSERT INTO ${table} (tenant_id, plan_id, ${cols.join(", ")}) VALUES ($1, $2, ${cols.map((_, j) => `$${j + 3}`).join(", ")})`, [ctx.tenantId, pl.id, ...vals]);
  // People are added, never replaced: someone the rep already has stays as they are.
  const have = new Set(plan.stakeholders.map((s) => String(s.name).toLowerCase()));
  for (const s of d.stakeholders) {
    if (have.has(s.name.toLowerCase())) continue;
    have.add(s.name.toLowerCase());
    await ins("plan_stakeholders", ["name", "title", "source", "suggested_role", "source_url"], [s.name, s.title, s.source, s.suggestedRole, s.source === "research_notes" ? urlFor(s.sourceN) : null]);
  }
  if (d.companyName) await db.query("UPDATE accounts SET name = $2, name_from_website = false WHERE id = $1 AND name_from_website", [accountId, d.companyName.slice(0, 200)]);
  if (await empty("plan_capabilities")) for (const c of d.capabilities) await ins("plan_capabilities", ["capability", "source_ref"], [c.text, ref(c.evidenceId)]);
  if (await empty("plan_value_items")) for (const v of d.valueItems) await ins("plan_value_items", ["kind", "label", "amount", "calculation", "source_ref"], [v.kind, v.label, v.amount, v.calculation, ref(v.evidenceId)]);
  if (await empty("plan_steps")) for (const [i, s] of d.steps.entries()) await ins("plan_steps", ["position", "text", "owner_name"], [i, s.text, s.ownerName]);
  await audit(db, ctx, { actorType: "ai", action: "plan.draft", entityType: "account_plan", entityId: pl.id, details: { aiCallId, researched: researchSources.length > 0 } });
  return loadPlan(db, accountId);
}
