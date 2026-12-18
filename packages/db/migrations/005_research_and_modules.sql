-- Company research for account plans, and methodology modules per customer.

ALTER TABLE accounts ADD COLUMN website text;
ALTER TABLE account_plans ADD COLUMN research_sources jsonb NOT NULL DEFAULT '[]'::jsonb;  -- [{url, title}] cited by web research
ALTER TABLE account_plans ADD COLUMN researched_at timestamptz;
ALTER TABLE account_plans ADD COLUMN current_state_source text CHECK (current_state_source IN ('call', 'meeting', 'email', 'document', 'guess'));

-- Reps can add prospect accounts that aren't in the CRM yet (they own them).
CREATE POLICY accounts_insert ON accounts FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND owner_id = app_user_id());

-- Which methodology modules each customer has turned on. Licensed modules need a license reference to be enabled.
CREATE TABLE tenant_modules (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  module_key text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  license_ref text,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, module_key)
);
ALTER TABLE tenant_modules ENABLE ROW LEVEL SECURITY;
CREATE POLICY modules_read ON tenant_modules FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY modules_write ON tenant_modules FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() = 'admin');
CREATE POLICY modules_update ON tenant_modules FOR UPDATE USING (tenant_id = app_tenant_id() AND app_user_role() = 'admin');
GRANT SELECT, INSERT, UPDATE ON tenant_modules TO verity_app;
