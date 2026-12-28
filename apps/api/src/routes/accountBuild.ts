import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  accountPath, combineResearch, domainOfWebsite, inferMotion, nameFromDomain, scoreFit, websiteProblem,
  type FitReason, type Misfit, type Motion, type QuestionKey, type ResearchPart,
} from "@verity/core";
import { audit, type Db, type RequestContext } from "@verity/db";
import { assessWhiteSpaceV1, groundCells, tailorPathV1, type AiGateway, type ResearchFocus, type SellingContext } from "@verity/ai";
import type { InContext } from "../app.js";
import { loadPlan, runDraft, type Researcher } from "./accounts.js";
import { canEdit } from "./cockpit.js";
import { ourDomains } from "./confirm.js";
import { loadProfiles, resettle, type StoredProfile } from "./sellProfiles.js";

const uuid = z.string().uuid();
const FOCUS_LABEL: Record<string, string> = { company: "Company", people: "People", signals: "Signals that they need what we sell", pasted: "Notes a person added" };
const STATUS = z.enum(["owned", "in_pipeline", "open", "not_fit", "unknown"]);
const fromUrl = z.object({ website: z.string().trim().min(1).max(300), name: z.string().trim().max(200).nullish(), profileId: uuid.nullish(), motion: z.enum(["win", "expand"]).nullish() });
const settings = z.object({ profileId: uuid, motion: z.enum(["win", "expand"]).nullable(), mark: z.object({ key: z.string().max(40), done: z.boolean() }) }).partial();
const cellBody = z.object({ unit: z.string().trim().min(1).max(80), productId: uuid, status: STATUS, amount: z.number().nonnegative().max(1e10).nullish() });

interface Row { id: string; business_unit: string; unit_note: string | null; product_id: string; status: string; amount: string; origin: string; reasons: FitReason[]; misfit: Misfit | null; use_case: string | null; question: string | null }

async function research(db: Db, accountId: string) {
  const rows = (await db.query<{ focus: string; notes: string; sources: ResearchPart["sources"]; created_at: Date }>(
    "SELECT focus, notes, sources, created_at FROM account_research WHERE account_id = $1 ORDER BY array_position(ARRAY['company','people','signals','pasted'], focus)", [accountId])).rows;
  return { rows, ...combineResearch(rows.map((r) => ({ ...r, focus: FOCUS_LABEL[r.focus]! }))) };
}

/** The profile this plan sells from: the one picked for the plan, otherwise the company's default. */
const profileFor = (profiles: StoredProfile[], id: string | null | undefined) => profiles.find((p) => p.id === id) ?? profiles.find((p) => p.isDefault) ?? profiles[0] ?? null;

const cells = (db: Db, accountId: string, profileId: string) => db.query<Row>(
  "SELECT id, business_unit, unit_note, product_id, status, amount, origin, reasons, misfit, use_case, question FROM white_space WHERE account_id = $1 AND profile_id = $2 AND product_id IS NOT NULL ORDER BY business_unit", [accountId, profileId]).then((r) => r.rows);

const FIT_ORDER = { strong: 0, possible: 1, unknown: 2, weak: 3 };

/** Everything the plan's builder shows: what we sell, what was researched, the white space and the path. */
export async function loadBuild(db: Db, accountId: string) {
  const p = await loadPlan(db, accountId);
  if (!p) return null;
  const plan = p.plan;
  const profiles = await loadProfiles(db);
  const profile = profileFor(profiles, plan?.profile_id);
  const r = await research(db, accountId);
  const products = profile?.products.filter((x) => x.active) ?? [];
  const space = profile ? (await cells(db, accountId, profile.id)).flatMap((c) => {
    const product = products.find((x) => x.id === c.product_id);
    if (!product) return [];
    const bundle = c.origin === "ai" ? product.includedIn.map((k) => profile.products.find((x) => x.key === k)).find((b) => b) : null;
    return [{ c, product, bundle, score: scoreFit(product, c.reasons, c.misfit) }];
  }) : [];
  const view = space.map(({ c, product, bundle, score }) => ({
    unit: c.business_unit, productId: product.id, product: product.name, status: c.status, amount: Number(c.amount), setByHand: c.origin === "rep", ...score,
    signals: product.signals.map((s) => ({ text: s.text, weight: s.weight, found: c.reasons.find((x) => x.signalId === s.id) ?? null })),
    misfit: c.misfit, useCase: c.use_case, question: c.question ?? product.questions[0] ?? null,
    coveredBy: bundle && space.some((x) => x.product.id === bundle.id && x.c.business_unit === c.business_unit && ["open", "in_pipeline", "owned"].includes(x.c.status)) ? bundle.name : null,
  }));
  // Strongest first; a product already inside an open bundle goes after the bundle.
  const plays = view.filter((c) => c.status === "open" && (c.found > 0 || c.setByHand))
    .sort((a, b) => FIT_ORDER[a.fit] - FIT_ORDER[b.fit] || Number(!!a.coveredBy) - Number(!!b.coveredBy) || b.points - a.points || b.amount - a.amount);
  const owned = view.filter((c) => c.status === "owned").map((c) => ({ product: c.product, unit: c.unit }));

  const customer = (await db.query<{ renewal: string | null }>("SELECT renewal_date::text AS renewal FROM customer_profiles WHERE account_id = $1", [accountId])).rows[0];
  const wonDeals = (await db.query("SELECT 1 FROM deals WHERE account_id = $1 AND is_won", [accountId])).rowCount!;
  const guessed = inferMotion({ wonDeals, owned: owned.length, isCustomer: !!customer });
  const motion: Motion = plan?.motion ?? guessed;
  // A buyer who confirmed something and later contradicted it hasn't confirmed it, so the latest word wins.
  const verified = new Set((await db.query<{ question_key: QuestionKey }>(
    `SELECT question_key FROM (SELECT DISTINCT ON (e.question_key) e.question_key, e.status FROM evidence e JOIN deals d ON d.id = e.deal_id
       WHERE d.account_id = $1 AND NOT d.is_closed AND e.status IN ('verified', 'contradicted') ORDER BY e.question_key, e.occurred_at DESC) x WHERE status = 'verified'`, [accountId])).rows.map((x) => x.question_key));
  const top = plays[0] ?? null;
  const topProduct = top ? products.find((x) => x.id === top.productId)! : null;
  const people = p.stakeholders.map((s) => ({ name: s.name as string, title: s.title as string | null, role: (s.confirmed_role ?? null) as string | null, contacted: s.contacted as boolean }));
  const playbook = (plan?.playbook ?? {}) as { marks?: Record<string, string>; tailored?: Partial<Record<Motion, Record<string, { action?: string | null; who?: string | null; say?: string | null }>>> };
  const path = accountPath({
    motion, accountName: p.account.name, proofStep: profile?.proofStep || null, owned, verified, people,
    play: top && topProduct ? { product: top.product, unit: top.unit, useCase: top.useCase, question: top.question, buyers: topProduct.buyers, quote: top.signals.find((s) => s.found)?.found?.quote ?? null } : null,
    hasOpenDeal: p.deals.some((d) => !d.is_closed), buyerConfirmedValue: p.valueItems.some((v) => v.buyer_confirmed), renewalDate: customer?.renewal ?? null,
    marks: playbook.marks ?? {}, tailored: playbook.tailored?.[motion] ?? {},
  });
  return {
    account: { id: p.account.id as string, name: p.account.name as string, website: p.account.website as string | null }, hasPlan: !!plan,
    motion, motionSet: !!plan?.motion,
    profile: profile ? { id: profile.id, name: profile.name, products: products.map((x) => ({ id: x.id, name: x.name, about: x.about, buyers: x.buyers, proof: x.proof })) } : null,
    profiles: profiles.map((x) => ({ id: x.id, name: x.name })),
    research: Object.fromEntries(r.rows.map((x) => [x.focus, { at: x.created_at, sources: x.sources.length }])),
    pasted: r.rows.find((x) => x.focus === "pasted")?.notes ?? "",
    fitCheckedAt: plan?.fit_checked_at ?? null,
    // There's research that hasn't been matched to this profile, or what we sell or the research has changed since.
    fitStale: !!profile && r.rows.length > 0 && (!plan?.fit_checked_at || profile.updatedAt > plan.fit_checked_at || r.rows.some((x) => x.created_at > plan.fit_checked_at)),
    units: [...new Set(space.map((x) => x.c.business_unit))].map((name) => ({ name, note: space.find((x) => x.c.business_unit === name)?.c.unit_note ?? null })),
    cells: view, plays: plays.slice(0, 3).map((x) => ({ unit: x.unit, productId: x.productId })), path,
  };
}

/** Builds an account plan from a website: research in three passes, then the plan, the white space and the path. */
export const accountBuildRoutes: FastifyPluginAsync<{ inContext: InContext; gateway?: AiGateway; research?: Researcher }> = async (app, { inContext, gateway, research: researcher }) => {
  const OFF = { error: "Claude is turned off on this server, so it can't research. You can still fill in the plan and the white space yourself." };
  const MISSING = { error: "Account not found, or it isn't yours" };
  const editable = async (db: Db, id: string) => uuid.safeParse(id).success && (await canEdit(db, id));
  const ensurePlan = (db: Db, ctx: RequestContext, id: string) => db.query("INSERT INTO account_plans (tenant_id, account_id) VALUES ($1, $2) ON CONFLICT (tenant_id, account_id) DO NOTHING", [ctx.tenantId, id]);
  const planProfile = async (db: Db, id: string) =>
    profileFor(await loadProfiles(db), (await db.query<{ profile_id: string | null }>("SELECT profile_id FROM account_plans WHERE account_id = $1", [id])).rows[0]?.profile_id);

  /** Start with a web address. An account that already has that website is opened instead of added twice. */
  app.post("/accounts/from-website", (req, reply) =>
    inContext(req, async (db) => {
      const b = fromUrl.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Enter their website, like ridgeline.com." });
      const problem = websiteProblem(b.data.website, await ourDomains(db));
      if (problem) return reply.code(400).send({ error: problem });
      const website = domainOfWebsite(b.data.website)!;
      const have = (await db.query<{ id: string; website: string }>("SELECT id, website FROM accounts WHERE website IS NOT NULL")).rows.find((a) => domainOfWebsite(a.website) === website);
      if (have) return { id: have.id, existing: true };
      if (b.data.profileId && !(await db.query("SELECT 1 FROM sell_profiles WHERE id = $1", [b.data.profileId])).rowCount) return reply.code(400).send({ error: "Pick what you're selling" });
      const name = b.data.name || nameFromDomain(website);
      const id = (await db.query<{ id: string }>("INSERT INTO accounts (tenant_id, name, owner_id, website, name_from_website) VALUES ($1, $2, app_user_id(), $3, $4) RETURNING id",
        [req.ctx.tenantId, name, website, !b.data.name])).rows[0]!.id;
      await db.query("INSERT INTO account_plans (tenant_id, account_id, profile_id, motion) VALUES ($1, $2, $3, $4)", [req.ctx.tenantId, id, b.data.profileId ?? null, b.data.motion ?? null]);
      await audit(db, req.ctx, { actorType: "user", action: "account.create", entityType: "account", entityId: id, details: { name, website } });
      return reply.code(201).send({ id, existing: false });
    }));

  app.get<{ Params: { id: string } }>("/accounts/:id/build", (req, reply) =>
    inContext(req, async (db) => {
      const v = uuid.safeParse(req.params.id).success ? await loadBuild(db, req.params.id) : null;
      return v ? { ...v, canEdit: await canEdit(db, req.params.id), claude: !!gateway && !!researcher } : reply.code(404).send({ error: "Account not found" });
    }));

  /** What we're selling them, whether it's a win or an expansion, and steps ticked off by hand. */
  app.patch<{ Params: { id: string } }>("/accounts/:id/build", (req, reply) =>
    inContext(req, async (db) => {
      const b = settings.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Check the change" });
      const id = req.params.id;
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      await ensurePlan(db, req.ctx, id);
      const { profileId, motion, mark } = b.data;
      if (profileId) {
        if (!(await db.query("SELECT 1 FROM sell_profiles WHERE id = $1", [profileId])).rowCount) return reply.code(400).send({ error: "Pick what you're selling" });
        // The words were written for the other products, and those products haven't been checked here.
        await db.query("UPDATE account_plans SET profile_id = $2, playbook = playbook - 'tailored', fit_checked_at = NULL WHERE account_id = $1 AND profile_id IS DISTINCT FROM $2", [id, profileId]);
      }
      if (motion !== undefined) await db.query("UPDATE account_plans SET motion = $2 WHERE account_id = $1", [id, motion]);
      if (mark) {
        const step = (await loadBuild(db, id))!.path.find((s) => s.key === mark.key);
        if (!step) return reply.code(400).send({ error: "That step isn't on this plan" });
        if (step.buyerProof) return reply.code(400).send({ error: "Only the buyer's own words can clear this step. Log what they said on the deal, or send them a Buyer Confirm." });
        await db.query(
          mark.done ? "UPDATE account_plans SET playbook = jsonb_set(playbook, '{marks}', coalesce(playbook->'marks', '{}') || jsonb_build_object($2::text, now())) WHERE account_id = $1"
            : "UPDATE account_plans SET playbook = playbook #- ARRAY['marks', $2::text] WHERE account_id = $1", [id, mark.key]);
      }
      await audit(db, req.ctx, { actorType: "user", action: "plan.build_settings", entityType: "account", entityId: id, details: b.data });
      return loadBuild(db, id);
    }));

  /** One research pass. The browser runs all three at once, so one that fails can be tried again alone. */
  app.post<{ Params: { id: string; focus: string } }>("/accounts/:id/build/research/:focus", (req, reply) =>
    inContext(req, async (db) => {
      const { id, focus } = req.params;
      if (!["company", "people", "signals"].includes(focus)) return reply.code(404).send({ error: "Not found" });
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      if (!researcher) return reply.code(503).send(OFF);
      const a = (await db.query<{ name: string; website: string | null }>("SELECT name, website FROM accounts WHERE id = $1", [id])).rows[0]!;
      const profile = await planProfile(db, id);
      const products = profile?.products.filter((p) => p.active) ?? [];
      const selling: SellingContext | null = profile ? {
        profile: `${profile.name} (${products.map((p) => p.name).join(", ")})`, pitch: profile.pitch,
        buyers: [...new Set(products.flatMap((p) => p.buyers))], signals: [...new Set(products.flatMap((p) => [...p.signals.map((s) => s.text), ...p.misfits]))],
      } : null;
      const r = await researcher(db, req.ctx, a, focus as ResearchFocus, selling);
      if (!r.notes.trim()) return reply.code(502).send({ error: "The research came back empty. Try again." });
      await saveResearch(db, req.ctx, id, focus, r.notes, r.sources);
      return { focus, sources: r.sources.length };
    }));

  /** What a person brings in: a LinkedIn profile, a Sales Navigator list, their own notes. Replaces what was pasted before. */
  app.put<{ Params: { id: string } }>("/accounts/:id/build/notes", (req, reply) =>
    inContext(req, async (db) => {
      const b = z.object({ notes: z.string().max(30000) }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "That's too long. Keep it under 30,000 characters." });
      if (!(await editable(db, req.params.id))) return reply.code(404).send(MISSING);
      if (b.data.notes.trim()) await saveResearch(db, req.ctx, req.params.id, "pasted", b.data.notes.trim(), []);
      else await db.query("DELETE FROM account_research WHERE account_id = $1 AND focus = 'pasted'", [req.params.id]);
      return loadBuild(db, req.params.id);
    }));

  async function saveResearch(db: Db, ctx: RequestContext, id: string, focus: string, notes: string, sources: ResearchPart["sources"]) {
    await db.query(
      `INSERT INTO account_research (tenant_id, account_id, focus, notes, sources, created_by) VALUES ($1,$2,$3,$4,$5,app_user_id())
       ON CONFLICT (account_id, focus) DO UPDATE SET notes = EXCLUDED.notes, sources = EXCLUDED.sources, created_by = EXCLUDED.created_by, created_at = clock_timestamp()`,
      [ctx.tenantId, id, focus, notes, JSON.stringify(sources)]);
    await audit(db, ctx, { actorType: focus === "pasted" ? "user" : "ai", action: "plan.research", entityType: "account", entityId: id, details: { focus, sources: sources.length } });
  }

  /** Fills the plan from the research and the buyer's own words. */
  app.post<{ Params: { id: string } }>("/accounts/:id/build/draft", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await editable(db, req.params.id))) return reply.code(404).send(MISSING);
      if (!gateway) return reply.code(503).send(OFF);
      const r = await research(db, req.params.id);
      if (!r.rows.length) return reply.code(409).send({ error: "Research the company first, or paste your own notes" });
      await ensurePlan(db, req.ctx, req.params.id);
      await db.query("UPDATE account_plans SET research_sources = $2, researched_at = now() WHERE account_id = $1", [req.params.id, JSON.stringify(r.sources)]);
      await runDraft(db, req.ctx, gateway, req.params.id, r.notes, r.sources);
      return loadBuild(db, req.params.id);
    }));

  /** Matches what we sell to what was found. Claude points at sentences; the score is worked out from them. */
  app.post<{ Params: { id: string } }>("/accounts/:id/build/fit", (req, reply) =>
    inContext(req, async (db) => {
      const id = req.params.id;
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      if (!gateway) return reply.code(503).send(OFF);
      await ensurePlan(db, req.ctx, id);
      const profile = await planProfile(db, id);
      if (!profile?.products.some((p) => p.active)) return reply.code(409).send({ error: "Add what you sell first, under Admin" });
      const r = await research(db, id);
      const ev = await buyerWords(db, id);
      if (!r.rows.length && !ev.rows.length) return reply.code(409).send({ error: "Research the company first, or paste your own notes" });
      const before = await cells(db, id, profile.id);
      const account = (await db.query<{ name: string }>("SELECT name FROM accounts WHERE id = $1", [id])).rows[0]!;
      const input = { accountName: account.name, profile, notes: r.notes, sources: r.sources, evidence: ev.rows, units: [...new Set(before.filter((c) => c.origin === "rep").map((c) => c.business_unit))] };
      const { output } = await gateway.run(db, req.ctx, assessWhiteSpaceV1, input, ev.deals.map((dealId) => ({ dealId, ref: `account:${id}` })));
      const found = groundCells(input, output);
      // Cells a person set keep their status and size; only the reasons behind them are refreshed.
      await db.query("DELETE FROM white_space WHERE account_id = $1 AND profile_id = $2 AND origin = 'ai'", [id, profile.id]);
      await db.query("UPDATE white_space SET reasons = '[]', misfit = NULL WHERE account_id = $1 AND profile_id = $2", [id, profile.id]);
      const units = found.units.length ? found.units : [{ name: "Company-wide", note: null }];
      for (const u of units) for (const p of profile.products.filter((x) => x.active)) {
        const c = found.cells.find((x) => x.unit === u.name && x.productKey === p.key);
        await db.query(
          `INSERT INTO white_space (tenant_id, account_id, business_unit, unit_note, product, product_id, profile_id, status, origin, reasons, misfit, use_case, question)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'unknown','ai',$8,$9,$10,$11)
           ON CONFLICT (tenant_id, account_id, business_unit, product) DO UPDATE SET product_id = EXCLUDED.product_id, profile_id = EXCLUDED.profile_id, unit_note = coalesce(white_space.unit_note, EXCLUDED.unit_note),
             reasons = EXCLUDED.reasons, misfit = EXCLUDED.misfit, use_case = EXCLUDED.use_case, question = EXCLUDED.question`,
          [req.ctx.tenantId, id, u.name, u.note, p.name, p.id, profile.id, JSON.stringify(c?.reasons ?? []), c?.misfit ? JSON.stringify(c.misfit) : null, c?.useCase ?? null, c?.question ?? null]);
      }
      await resettle(db, profile, id);
      await db.query("UPDATE account_plans SET profile_id = $2, fit_checked_at = now() WHERE account_id = $1", [id, profile.id]);
      await audit(db, req.ctx, { actorType: "ai", action: "plan.white_space", entityType: "account", entityId: id, details: { profile: profile.name, cells: found.cells.length, dropped: output.cells.length - found.cells.length } });
      return loadBuild(db, id);
    }));

  /** Rewrites the path's words for this account. The steps, their order and what clears them don't change. */
  app.post<{ Params: { id: string } }>("/accounts/:id/build/path", (req, reply) =>
    inContext(req, async (db) => {
      const id = req.params.id;
      if (!(await editable(db, id))) return reply.code(404).send(MISSING);
      if (!gateway) return reply.code(503).send(OFF);
      await ensurePlan(db, req.ctx, id);
      // Start from the standard words, not from what Claude wrote last time.
      await db.query("UPDATE account_plans SET playbook = playbook - 'tailored' WHERE account_id = $1", [id]);
      const v = (await loadBuild(db, id))!;
      const profile = await planProfile(db, id);
      const people = (await loadPlan(db, id))!.stakeholders.map((s) => ({ name: s.name as string, title: s.title as string | null, role: s.confirmed_role as string | null, contacted: s.contacted as boolean }));
      const plays = v.plays.map((x) => v.cells.find((c) => c.unit === x.unit && c.productId === x.productId)!);
      const deals = (await db.query<{ id: string }>("SELECT id FROM deals WHERE account_id = $1", [id])).rows;
      const { output } = await gateway.run(db, req.ctx, tailorPathV1, {
        accountName: v.account.name, seller: profile?.name ?? "our products", pitch: profile?.pitch ?? "", motion: v.motion, steps: v.path, people,
        plays: plays.map((c) => ({ product: c.product, unit: c.unit, useCase: c.useCase, quotes: c.signals.flatMap((s) => (s.found ? [s.found.quote] : [])) })),
        proof: v.profile?.products.filter((p) => plays.some((c) => c.productId === p.id)).flatMap((p) => p.proof.map((x) => x.text)) ?? [],
        notes: (await research(db, id)).notes.slice(0, 40000),
      }, deals.map((d) => ({ dealId: d.id, ref: `account:${id}` })));
      const tailored = Object.fromEntries(output.steps.filter((s) => v.path.some((x) => x.key === s.key)).map((s) => [s.key, {
        action: s.action, say: s.say, who: people.find((x) => x.name.toLowerCase() === s.who?.toLowerCase())?.name ?? null }]));
      await db.query("UPDATE account_plans SET playbook = jsonb_set(playbook, '{tailored}', jsonb_build_object($2::text, $3::jsonb)) WHERE account_id = $1", [id, v.motion, JSON.stringify(tailored)]);
      return loadBuild(db, id);
    }));

  /** A person sets a cell: they own it, it's being sold, it's open, or it doesn't fit. A new unit name adds a row. */
  app.put<{ Params: { id: string } }>("/accounts/:id/build/cell", (req, reply) =>
    inContext(req, async (db) => {
      const b = cellBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Check the business unit, product and size" });
      if (!(await editable(db, req.params.id))) return reply.code(404).send(MISSING);
      const p = (await loadProfiles(db)).flatMap((x) => x.products.map((product) => ({ product, profile: x }))).find((x) => x.product.id === b.data.productId);
      if (!p) return reply.code(400).send({ error: "That product isn't in what you sell" });
      const amount = b.data.amount ?? (b.data.status === "open" ? p.product.typicalDeal ?? 0 : 0);
      await ensurePlan(db, req.ctx, req.params.id);
      await db.query(
        `INSERT INTO white_space (tenant_id, account_id, business_unit, product, product_id, profile_id, status, amount, origin) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'rep')
         ON CONFLICT (tenant_id, account_id, business_unit, product) DO UPDATE SET status = EXCLUDED.status, amount = EXCLUDED.amount, product_id = EXCLUDED.product_id, profile_id = EXCLUDED.profile_id, origin = 'rep'`,
        [req.ctx.tenantId, req.params.id, b.data.unit, p.product.name, p.product.id, p.profile.id, b.data.status, amount]);
      await db.query("UPDATE account_plans SET profile_id = coalesce(profile_id, $2) WHERE account_id = $1", [req.params.id, p.profile.id]);
      await resettle(db, p.profile, req.params.id);
      await audit(db, req.ctx, { actorType: "user", action: "white_space.set", entityType: "account", entityId: req.params.id, details: { ...b.data, product: p.product.name } });
      return loadBuild(db, req.params.id);
    }));

  /** Puts a step from the path on the plan of attack, where it gets an owner and a date. */
  app.post<{ Params: { id: string; key: string } }>("/accounts/:id/build/path/:key/commit", (req, reply) =>
    inContext(req, async (db) => {
      if (!(await editable(db, req.params.id))) return reply.code(404).send(MISSING);
      const s = (await loadBuild(db, req.params.id))!.path.find((x) => x.key === req.params.key);
      if (!s) return reply.code(404).send({ error: "That step isn't on this plan" });
      await ensurePlan(db, req.ctx, req.params.id);
      const planId = (await db.query<{ id: string }>("SELECT id FROM account_plans WHERE account_id = $1", [req.params.id])).rows[0]!.id;
      const text = `${s.title}: ${s.action}`.slice(0, 500);
      if (!(await db.query("SELECT 1 FROM plan_steps WHERE plan_id = $1 AND text = $2", [planId, text])).rowCount) {
        await db.query("INSERT INTO plan_steps (tenant_id, plan_id, position, text, owner_name, committed) SELECT $1, $2, coalesce(max(position), -1) + 1, $3, $4, true FROM plan_steps WHERE plan_id = $2", [req.ctx.tenantId, planId, text, s.who]);
        await db.query("UPDATE account_plans SET updated_at = now(), status = 'draft', ready_at = NULL WHERE id = $1", [planId]);
        await audit(db, req.ctx, { actorType: "user", action: "plan.steps", entityType: "account_plan", entityId: planId, details: { added: s.key } });
      }
      return loadPlan(db, req.params.id);
    }));

  async function buyerWords(db: Db, accountId: string) {
    const deals = (await db.query<{ id: string }>("SELECT id FROM deals WHERE account_id = $1", [accountId])).rows.map((d) => d.id);
    const rows = (await db.query<{ id: string; speaker: string | null; text: string }>(
      "SELECT id, speaker, COALESCE(quote, summary) AS text FROM evidence WHERE deal_id = ANY($1::uuid[]) AND source_type <> 'rep_entry' ORDER BY occurred_at DESC LIMIT 60", [deals])).rows;
    return { deals, rows };
  }
};
