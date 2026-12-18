import { provisionTenant } from "./provision.js";

// Usage: pnpm --filter @verity/db provision "Acme Inc" org_123 admin@acme.com "Ada Admin"
const [name, ssoOrgId, email, adminName] = process.argv.slice(2);
const url = process.env.DATABASE_ADMIN_URL;
if (!url || !name || !ssoOrgId || !email || !adminName) {
  console.error('Usage: DATABASE_ADMIN_URL=... provision "<company>" <sso-org-id> <admin-email> "<admin name>"');
  process.exit(1);
}
const r = await provisionTenant(url, { name, ssoOrgId, admin: { email, name: adminName } });
console.log(`Created ${name}: tenant ${r.tenantId}, admin ${r.adminUserId}`);
