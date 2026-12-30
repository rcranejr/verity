import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { mapHeadline } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";
import { freeSquare, loadSquares, placeDeal, productName, withNamed } from "../accountMap.js";
import { ensurePlan, profileFor } from "./accountBuild.js";
import { loadPlan } from "./accounts.js";
import { canEdit } from "./cockpit.js";
import { loadProfiles } from "./sellProfiles.js";

const uuid = z.string().uuid();
const square = z.object({
  unit: z.string().trim().min(1).max(80), productId: uuid.nullable(), product: z.string().trim().min(1).max(120).nullable(),
  status: z.enum(["owned", "in_pipeline", "open", "not_fit", "unknown"]), amount: z.number().min(0).max(1e10).nullable(), dealId: uuid.nullish(),
}).refine((s) => s.productId || s.product).refine((s) => !s.dealId || s.status === "in_pipeline");

/** One account, by the teams there and what we sell: what they own, what's in a deal, what's still open. */
async function map(db: Db, id: string, at: Date) {
  const a = (await db.query<{ id: string; name: string }>("SELECT id, name FROM accounts WHERE id = $1", [id])).rows[0];
  if (!a) return null;
  const plan = (await db.query<{ id: string; profile_id: string | null }>("SELECT id, profile_id FROM account_plans WHERE account_id = $1", [id])).rows[0];
  const profile = profileFor(await loadProfiles(db), plan?.profile_id), products = (profile?.products ?? []).filter((p) => p.active);
  const cells = await loadSquares(db, id, profile?.id ?? null);
  const bets = (await db.query<{ id: string; unit: string; product_id: string | null; product_name: string | null; approach: { people?: { name: string }[] } | null }>(
    "SELECT id, unit, product_id, product_name, approach FROM account_bets WHERE account_id = $1 AND dropped_at IS NULL", [id])).rows;
  const talked = (await db.query<{ unit: string; person: string }>("SELECT DISTINCT b.unit, t.person_name AS person FROM bet_touches t JOIN account_bets b ON b.id = t.bet_id WHERE t.account_id = $1 AND t.person_name IS NOT NULL AND b.dropped_at IS NULL", [id])).rows;
  const deals = (await db.query<{ id: string; name: string; amount: string }>("SELECT id, name, amount FROM deals WHERE account_id = $1 AND NOT is_closed ORDER BY amount DESC", [id])).rows.map((d) => ({ ...d, amount: Number(d.amount) }));
  const arr = (await db.query<{ arr: string | null }>("SELECT arr FROM customer_profiles WHERE account_id = $1", [id])).rows[0]?.arr;
  const signals = (await db.query<{ headline: string; source: string; occurred_at: Date; person_name: string | null; person_title: string | null }>(
    "SELECT headline, source, occurred_at, person_name, person_title FROM account_signals WHERE account_id = $1 AND dismissed_by IS NULL AND occurred_at <= $2 ORDER BY occurred_at DESC LIMIT 4", [id, at])).rows;
  const people = withNamed(((await loadPlan(db, id))?.stakeholders ?? []).map((p) => ({ name: p.name as string, title: p.title as string | null, role: (p.confirmed_role ?? p.suggested_role) as string | null, contacted: !!p.contacted })),
    signals, (s) => ({ name: s.person_name!, title: s.person_title, role: null, contacted: false }));
  const sum = (s: string) => cells.filter((c) => c.status === s).reduce((x, c) => x + c.amount, 0);
  const owned = sum("owned");
  const columns = [...new Map(cells.map((c) => [c.product, { id: c.productId, name: c.product }])).values()];
  return {
    account: a, headline: mapHeadline(a.name, cells),
    teams: [...new Map(cells.map((c) => [c.unit, c.note])).entries()].map(([name]) => ({ name, note: cells.find((c) => c.unit === name && c.note)?.note ?? null,
      people: [...new Set([...talked.filter((t) => t.unit === name).map((t) => t.person), ...bets.filter((b) => b.unit === name).flatMap((b) => b.approach?.people?.map((p) => p.name) ?? [])])].slice(0, 3) })),
    products: columns, others: products.filter((p) => !columns.some((c) => c.id === p.id)).map((p) => ({ id: p.id, name: p.name })),
    cells: cells.map(({ note: _note, typical, ...c }) => ({ ...c, typical, playId: bets.find((b) => b.unit === c.unit && (c.productId ? b.product_id === c.productId : b.product_name === c.product))?.id ?? (c.deal ? bets.find((b) => b.unit === c.unit && !b.product_id && !b.product_name)?.id ?? null : null) })),
    // What they pay is the customer record's to say. Deals count in full, even one nobody has put on a square yet.
    totals: { owned: arr ? Math.max(Number(arr), 0) : owned, deals: deals.reduce((x, d) => x + d.amount, 0), dealCount: deals.length, open: sum("open"), notPlaced: Math.max(0, (arr ? Number(arr) : 0) - owned) },
    deals, unplaced: deals.filter((d) => !cells.some((c) => c.deal?.id === d.id)), people, signals, seller: profile?.name ?? null,
  };
}

export const accountMapRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  const view = async (db: Db, id: string) => { const m = uuid.safeParse(id).success ? await map(db, id, now()) : null; return m && { ...m, canEdit: await canEdit(db, id) }; };
  app.get<{ Params: { id: string } }>("/accounts/:id/map", (req, reply) => inContext(req, async (db) => (await view(db, req.params.id)) ?? reply.code(404).send({ error: "Account not found" })));

  /** The rep knows better than the research: set one square, or say which deal it is. */
  app.put<{ Params: { id: string } }>("/accounts/:id/map/square", (req, reply) =>
    inContext(req, async (db) => {
      const v = square.safeParse(req.body), id = req.params.id;
      if (!v.success) return reply.code(400).send({ error: "Pick a team, a product and where it stands" });
      if (!uuid.safeParse(id).success || !(await canEdit(db, id))) return reply.code(404).send({ error: "Account not found, or it isn't yours" });
      const s = v.data, p = await productName(db, s);
      if (!p) return reply.code(400).send({ error: "That product isn't in what you sell" });
      if (s.dealId && !(await db.query("SELECT 1 FROM deals WHERE id = $1 AND account_id = $2 AND NOT is_closed", [s.dealId, id])).rowCount) return reply.code(400).send({ error: "That isn't an open deal on this account" });
      await ensurePlan(db, req.ctx, id);
      // Something outside the profile still belongs on this grid, next to what the plan mapped.
      const mapped = profileFor(await loadProfiles(db), (await db.query<{ profile_id: string | null }>("SELECT profile_id FROM account_plans WHERE account_id = $1", [id])).rows[0]?.profile_id)?.id ?? null;
      const at = { unit: s.unit, productId: s.productId, product: p.name };
      const had = (await db.query<{ deal_id: string | null }>("SELECT deal_id FROM white_space WHERE account_id = $1 AND business_unit = $2 AND product = $3", [id, s.unit, p.name])).rows[0]?.deal_id;
      if (had && had !== s.dealId) await freeSquare(db, id, had, at);
      if (s.dealId) await db.query("UPDATE white_space SET status = 'open' WHERE account_id = $1 AND business_unit = $2 AND product = $3 AND status = 'owned'", [id, s.unit, p.name]);
      if (s.dealId) await placeDeal(db, req.ctx.tenantId, id, s.dealId, at);
      else await db.query(
        `INSERT INTO white_space (tenant_id, account_id, business_unit, product, product_id, profile_id, status, amount, origin) VALUES ($1,$2,$3,$4,$5,coalesce($6::uuid, (SELECT profile_id FROM white_space WHERE account_id = $2 AND profile_id = $9 LIMIT 1)),$7,$8,'rep')
         ON CONFLICT (tenant_id, account_id, business_unit, product) DO UPDATE SET status = EXCLUDED.status, amount = EXCLUDED.amount, origin = 'rep', deal_id = NULL, profile_id = coalesce(white_space.profile_id, EXCLUDED.profile_id)`,
        [req.ctx.tenantId, id, s.unit, p.name, s.productId, p.profileId, s.status, s.status === "not_fit" || s.status === "unknown" ? 0 : s.amount ?? 0, mapped]);
      if (s.dealId && s.amount !== null) await db.query("UPDATE white_space SET amount = $4 WHERE account_id = $1 AND business_unit = $2 AND product = $3", [id, s.unit, p.name, s.amount]);
      await audit(db, req.ctx, { actorType: "user", action: "white_space.set", entityType: "account", entityId: id, details: { ...s, product: p.name } });
      return view(db, id);
    }));
};
