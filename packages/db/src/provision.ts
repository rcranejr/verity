import pg from "pg";
import { installVerticalLibrary } from "./verticalLibrary.js";

export interface ProvisionInput {
  name: string;
  ssoOrgId: string;            // the customer's organization ID at the SSO provider
  admin: { email: string; name: string; ssoSubject?: string };
  fiscalYearStartMonth?: number;
  currency?: string;
}

export interface ProvisionResult {
  tenantId: string;
  adminUserId: string;
  systemUserId: string;
}

/**
 * Sets up a new customer: the tenant, its default sales settings, a system user for CRM sync
 * and background jobs, and the first admin. Uses the admin connection, in one transaction.
 */
export async function provisionTenant(adminUrl: string, input: ProvisionInput): Promise<ProvisionResult> {
  const db = new pg.Client({ connectionString: adminUrl });
  await db.connect();
  try {
    await db.query("BEGIN");
    const tenantId = (await db.query<{ id: string }>(
      "INSERT INTO tenants (name, sso_org_id) VALUES ($1, $2) RETURNING id", [input.name, input.ssoOrgId],
    )).rows[0]!.id;
    await db.query(
      "INSERT INTO tenant_settings (tenant_id, fiscal_year_start_month, currency) VALUES ($1, $2, $3)",
      [tenantId, input.fiscalYearStartMonth ?? 1, input.currency ?? "USD"],
    );
    await installVerticalLibrary(db, tenantId);
    const systemUserId = (await db.query<{ id: string }>(
      `INSERT INTO users (tenant_id, email, name, role, is_system) VALUES ($1, $2, 'Selverity system', 'admin', true) RETURNING id`,
      [tenantId, `system+${tenantId}@verity.internal`],
    )).rows[0]!.id;
    const adminUserId = (await db.query<{ id: string }>(
      "INSERT INTO users (tenant_id, email, name, role, sso_subject) VALUES ($1, lower($2), $3, 'admin', $4) RETURNING id",
      [tenantId, input.admin.email, input.admin.name, input.admin.ssoSubject ?? null],
    )).rows[0]!.id;
    await db.query(
      `INSERT INTO audit_log (tenant_id, actor_type, action, entity_type, entity_id, details)
       VALUES ($1::uuid, 'system', 'tenant.provision', 'tenant', $1::text, $2)`,
      [tenantId, JSON.stringify({ name: input.name, adminEmail: input.admin.email.toLowerCase() })],
    );
    await db.query("COMMIT");
    return { tenantId, adminUserId, systemUserId };
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  } finally {
    await db.end();
  }
}
