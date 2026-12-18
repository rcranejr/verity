import pg from "pg";
import { ADMIN_URL } from "./env.js";

export interface Seed {
  tenantA: string;
  tenantB: string;
  users: Record<"admin" | "vp" | "mgr1" | "rep1" | "rep2" | "mgr2" | "rep3" | "otherRep", string>;
  deals: Record<"rep1" | "rep2" | "rep3" | "otherRep", string>;
}

/**
 * Two customers. Customer A: a VP, two managers, three reps. Customer B: one rep.
 * Seeding uses the admin connection, the way tenant provisioning will work.
 */
export async function seed(): Promise<Seed> {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  await db.connect();
  const one = async (sql: string, params: unknown[]) => (await db.query<{ id: string }>(sql, params)).rows[0]!.id;
  const suffix = Math.random().toString(36).slice(2, 8);
  const tenantA = await one("INSERT INTO tenants (name) VALUES ($1) RETURNING id", [`Acme ${suffix}`]);
  const tenantB = await one("INSERT INTO tenants (name) VALUES ($1) RETURNING id", [`Globex ${suffix}`]);
  await db.query("INSERT INTO tenant_settings (tenant_id) VALUES ($1), ($2)", [tenantA, tenantB]);
  const user = (t: string, name: string, role: string, manager: string | null) =>
    one("INSERT INTO users (tenant_id, email, name, role, manager_id) VALUES ($1,$2,$3,$4,$5) RETURNING id", [
      t, `${name}-${suffix}@example.com`, name, role, manager,
    ]);
  const admin = await user(tenantA, "admin", "admin", null);
  const vp = await user(tenantA, "vp", "vp", null);
  const mgr1 = await user(tenantA, "mgr1", "manager", vp);
  const mgr2 = await user(tenantA, "mgr2", "manager", vp);
  const rep1 = await user(tenantA, "rep1", "rep", mgr1);
  const rep2 = await user(tenantA, "rep2", "rep", mgr1);
  const rep3 = await user(tenantA, "rep3", "rep", mgr2);
  const otherRep = await user(tenantB, "other", "rep", null);
  const deal = (t: string, owner: string, name: string) =>
    one("INSERT INTO deals (tenant_id, owner_id, name, amount, stage) VALUES ($1,$2,$3,100000,'proposal') RETURNING id", [
      t, owner, name,
    ]);
  const deals = {
    rep1: await deal(tenantA, rep1, "Rep1 deal"),
    rep2: await deal(tenantA, rep2, "Rep2 deal"),
    rep3: await deal(tenantA, rep3, "Rep3 deal"),
    otherRep: await deal(tenantB, otherRep, "Other customer deal"),
  };
  await db.end();
  return { tenantA, tenantB, users: { admin, vp, mgr1, rep1, rep2, mgr2, rep3, otherRep }, deals };
}
