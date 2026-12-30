import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { SELL_TEMPLATES, settle, type FitReason, type Misfit, type SellProduct, type SellProfile } from "@verity/core";
import { audit, type Db } from "@verity/db";
import type { InContext } from "../app.js";

const uuid = z.string().uuid();
const line = z.string().trim().min(1).max(300);
const link = z.string().trim().max(500).regex(/^https?:\/\//i, "Links start with https://").nullable();
const productBody = z.object({
  name: z.string().trim().min(1).max(100), about: z.string().trim().max(1000).default(""),
  signals: z.array(z.object({ id: z.string().max(80).nullish(), text: line, weight: z.number().int().min(1).max(3) })).max(12),
  misfits: z.array(line).max(8), buyers: z.array(line).max(12), questions: z.array(line).max(8),
  proof: z.array(z.object({ text: line, url: link })).max(8), includedIn: z.array(z.string().max(80)).max(10).default([]),
  typicalDeal: z.number().nonnegative().max(1e10).nullable(), active: z.boolean(),
});
const profileBody = z.object({
  name: z.string().trim().min(1).max(100), pitch: z.string().trim().max(1000), proofStep: z.string().trim().max(1000), useCases: z.array(line).max(12),
});

export type StoredProduct = SellProduct & { id: string };
export type StoredProfile = Omit<SellProfile, "products"> & { id: string; isDefault: boolean; updatedAt: Date; products: StoredProduct[] };

export async function loadProfiles(db: Db): Promise<StoredProfile[]> {
  const profiles = (await db.query("SELECT * FROM sell_profiles ORDER BY is_default DESC, name")).rows;
  const products = (await db.query("SELECT * FROM sell_products ORDER BY position, name")).rows;
  return profiles.map((p) => ({
    id: p.id, name: p.name, pitch: p.pitch ?? "", proofStep: p.proof_step ?? "", useCases: p.use_cases, isDefault: p.is_default, updatedAt: p.updated_at,
    products: products.filter((x) => x.profile_id === p.id).map((x) => ({
      id: x.id, key: x.key, name: x.name, about: x.about, signals: x.signals, misfits: x.misfits, buyers: x.buyers, questions: x.questions,
      proof: x.proof, includedIn: x.included_in, typicalDeal: x.typical_deal === null ? null : Number(x.typical_deal), active: x.active,
    })),
  }));
}

/** Recomputes the cells nobody set by hand, for one account or every account the person can see. */
export async function resettle(db: Db, profile: StoredProfile, accountId: string | null = null): Promise<void> {
  const rows = (await db.query<{ id: string; account_id: string; business_unit: string; product_id: string; reasons: FitReason[]; misfit: Misfit | null; status: string; amount: string; origin: string }>(
    "SELECT id, account_id, business_unit, product_id, reasons, misfit, status, amount, origin FROM white_space WHERE profile_id = $1 AND product_id IS NOT NULL AND ($2::uuid IS NULL OR account_id = $2)", [profile.id, accountId])).rows;
  const byId = new Map(profile.products.map((p) => [p.id, p]));
  const at = (r: { account_id: string; business_unit: string }, key: string) => rows.find((x) => x.account_id === r.account_id && x.business_unit === r.business_unit && byId.get(x.product_id)?.key === key);
  // Bundles first, so a product inside a bundle knows whether the bundle is already open, being sold or owned.
  const order = [...rows].sort((a, b) => (byId.get(a.product_id)?.includedIn.length ?? 0) - (byId.get(b.product_id)?.includedIn.length ?? 0));
  for (const r of order) {
    const p = byId.get(r.product_id);
    if (!p || r.origin !== "ai") continue;
    const covered = p.includedIn.some((k) => ["open", "in_pipeline", "owned"].includes(at(r, k)?.status ?? ""));
    const s = settle(p, r.reasons, r.misfit, covered);
    if (s.status === r.status && s.amount === Number(r.amount)) continue;
    r.status = s.status;
    await db.query("UPDATE white_space SET status = $2, amount = $3 WHERE id = $1", [r.id, s.status, s.amount]);
  }
}

type Q = Pick<Db, "query">;

/** Adds a ready-made profile. The first profile a company has is its default. */
export async function installSellTemplate(db: Q, tenantId: string, key: string): Promise<string> {
  const t = SELL_TEMPLATES[key]!;
  const id = await insertProfile(db, tenantId, t.name, t, key);
  for (const [i, p] of t.products.entries()) await insertProduct(db, tenantId, id, p.key, p, i);
  return id;
}

async function insertProfile(db: Q, tenantId: string, name: string, t: SellProfile | null, key: string | null): Promise<string> {
  return (await db.query<{ id: string }>(
    `INSERT INTO sell_profiles (tenant_id, name, pitch, proof_step, use_cases, template_key, is_default)
     VALUES ($1,$2,$3,$4,$5,$6, NOT EXISTS (SELECT 1 FROM sell_profiles WHERE tenant_id = $1 AND is_default)) RETURNING id`,
    [tenantId, name, t?.pitch ?? null, t?.proofStep ?? null, t?.useCases ?? [], key])).rows[0]!.id;
}

async function insertProduct(db: Q, tenantId: string, profileId: string, key: string, p: Omit<SellProduct, "key">, position: number) {
  return (await db.query<{ id: string }>(
    `INSERT INTO sell_products (tenant_id, profile_id, key, name, about, signals, misfits, buyers, questions, proof, included_in, typical_deal, active, position)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [tenantId, profileId, key, p.name, p.about, JSON.stringify(p.signals), p.misfits, p.buyers, p.questions, JSON.stringify(p.proof), p.includedIn, p.typicalDeal, p.active, position])).rows[0]!.id;
}

/** What we sell: the products, and the signals that make an account a fit. Everyone reads it; admins and RevOps change it. */
export const sellProfileRoutes: FastifyPluginAsync<{ inContext: InContext }> = async (app, { inContext }) => {
  const canEdit = async (db: Db) => (await db.query<{ ok: boolean }>("SELECT app_user_role() IN ('admin', 'revops') AS ok")).rows[0]!.ok;
  const NO = { error: "Only admins and RevOps can change what you sell" };
  const touch = (db: Db, id: string) => db.query("UPDATE sell_profiles SET updated_at = now(), updated_by = app_user_id() WHERE id = $1", [id]);
  const view = async (db: Db) => {
    const profiles = await loadProfiles(db);
    return { canEdit: await canEdit(db), profiles, templates: Object.entries(SELL_TEMPLATES).filter(([, t]) => !profiles.some((p) => p.name === t.name)).map(([key, t]) => ({ key, name: t.name, products: t.products.length })) };
  };
  const nameTaken = async (db: Db, name: string, not: string | null) => (await db.query("SELECT 1 FROM sell_profiles WHERE lower(name) = lower($1) AND id IS DISTINCT FROM $2::uuid", [name, not])).rowCount! > 0;

  app.get("/sell-profiles", (req) => inContext(req, view));

  /** Start from a ready-made profile, or an empty one. */
  app.post("/sell-profiles", (req, reply) =>
    inContext(req, async (db) => {
      const b = z.union([z.object({ template: z.string() }), z.object({ name: z.string().trim().min(1).max(100) })]).safeParse(req.body);
      const template = b.success && "template" in b.data && Object.hasOwn(SELL_TEMPLATES, b.data.template) ? { key: b.data.template, ...SELL_TEMPLATES[b.data.template]! } : null;
      if (!b.success || ("template" in b.data && !template)) return reply.code(400).send({ error: "Name what you sell, or pick a ready-made profile" });
      if (!(await canEdit(db))) return reply.code(403).send(NO);
      const name = template?.name ?? (b.data as { name: string }).name;
      if (await nameTaken(db, name, null)) return reply.code(409).send({ error: `You already have a profile called ${name}` });
      const id = template ? await installSellTemplate(db, req.ctx.tenantId, template.key) : await insertProfile(db, req.ctx.tenantId, name, null, null);
      await audit(db, req.ctx, { actorType: "user", action: "sell_profile.create", entityType: "sell_profile", entityId: id, details: { name, template: template?.key ?? null } });
      return reply.code(201).send({ id, ...(await view(db)) });
    }));

  app.patch<{ Params: { id: string } }>("/sell-profiles/:id", (req, reply) =>
    inContext(req, async (db) => {
      const b = profileBody.partial().extend({ isDefault: z.literal(true).optional() }).safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Check the profile", details: b.error?.issues });
      if (!(await canEdit(db))) return reply.code(403).send(NO);
      if (b.data.name && (await nameTaken(db, b.data.name, req.params.id))) return reply.code(409).send({ error: `You already have a profile called ${b.data.name}` });
      if (!(await db.query("SELECT 1 FROM sell_profiles WHERE id = $1", [req.params.id])).rowCount) return reply.code(404).send({ error: "Profile not found" });
      if (b.data.isDefault) await db.query("UPDATE sell_profiles SET is_default = false WHERE is_default AND id <> $1", [req.params.id]);
      const d = b.data;
      await db.query(
        `UPDATE sell_profiles SET name = coalesce($2, name), pitch = coalesce($3, pitch), proof_step = coalesce($4, proof_step), use_cases = coalesce($5, use_cases), is_default = is_default OR $6 WHERE id = $1`,
        [req.params.id, d.name ?? null, d.pitch ?? null, d.proofStep ?? null, d.useCases ?? null, !!d.isDefault]);
      // Making a profile the default doesn't change what was checked against it.
      if (Object.keys(d).some((k) => k !== "isDefault")) await touch(db, req.params.id);
      await audit(db, req.ctx, { actorType: "user", action: "sell_profile.update", entityType: "sell_profile", entityId: req.params.id, details: { fields: Object.keys(d) } });
      return view(db);
    }));

  /** Add a product (no id) or change one. White space that nobody set by hand follows the change at once. */
  const saveProduct = async (db: Db, ctx: { tenantId: string }, profileId: string, productId: string | null, d: z.infer<typeof productBody>) => {
    const signals = d.signals.map((s) => ({ id: s.id || randomUUID(), text: s.text, weight: s.weight }));
    if (!productId) {
      const n = (await db.query<{ n: number }>("SELECT coalesce(max(position), -1)::int + 1 AS n FROM sell_products WHERE profile_id = $1", [profileId])).rows[0]!.n;
      return insertProduct(db, ctx.tenantId, profileId, `p-${randomUUID().slice(0, 8)}`, { ...d, signals }, n);
    }
    const ok = (await db.query(
      `UPDATE sell_products SET name=$3, about=$4, signals=$5, misfits=$6, buyers=$7, questions=$8, proof=$9, included_in=$10, typical_deal=$11, active=$12 WHERE id = $1 AND profile_id = $2`,
      [productId, profileId, d.name, d.about, JSON.stringify(signals), d.misfits, d.buyers, d.questions, JSON.stringify(d.proof), d.includedIn, d.typicalDeal, d.active])).rowCount;
    if (ok) await db.query(
      "UPDATE white_space w SET product = $2 WHERE product_id = $1 AND product <> $2 AND NOT EXISTS (SELECT 1 FROM white_space x WHERE x.account_id = w.account_id AND x.business_unit = w.business_unit AND x.product = $2)", [productId, d.name]);
    return ok ? productId : null;
  };
  const productRoute = (withId: boolean) => async (db: Db, req: { body: unknown; params: unknown; ctx: Parameters<typeof audit>[1] }, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
    const { id, pid } = req.params as { id: string; pid?: string };
    const b = productBody.safeParse(req.body);
    if (!b.success || !uuid.safeParse(id).success || (withId && !uuid.safeParse(pid).success)) return reply.code(400).send({ error: b.error?.issues[0]?.message ?? "Check the product", details: b.error?.issues });
    if (!(await canEdit(db))) return reply.code(403).send(NO);
    if (!(await db.query("SELECT 1 FROM sell_profiles WHERE id = $1", [id])).rowCount) return reply.code(404).send({ error: "Profile not found" });
    if ((await db.query("SELECT 1 FROM sell_products WHERE profile_id = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3::uuid", [id, b.data.name, pid ?? null])).rowCount) return reply.code(409).send({ error: `You already have a product called ${b.data.name}` });
    const saved = await saveProduct(db, req.ctx, id, pid ?? null, b.data);
    if (!saved) return reply.code(404).send({ error: "Product not found" });
    await touch(db, id);
    await resettle(db, (await loadProfiles(db)).find((p) => p.id === id)!);
    await audit(db, req.ctx, { actorType: "user", action: withId ? "sell_product.update" : "sell_product.create", entityType: "sell_product", entityId: saved, details: { name: b.data.name, active: b.data.active } });
    return view(db);
  };
  app.post("/sell-profiles/:id/products", (req, reply) => inContext(req, (db) => productRoute(false)(db, req, reply)));
  app.put("/sell-profiles/:id/products/:pid", (req, reply) => inContext(req, (db) => productRoute(true)(db, req, reply)));
};
