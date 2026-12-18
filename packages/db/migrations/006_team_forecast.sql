-- Team forecast: activities from the CRM (for Volume), quotas, and manager team calls.

-- Calls, emails, meetings and tasks, synced from the CRM. They back up deals and pipeline (the Volume V).
CREATE TABLE activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES users(id),
  deal_id uuid REFERENCES deals(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('call', 'email', 'meeting', 'task')),
  subject text,
  occurred_at timestamptz NOT NULL,
  crm_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, crm_id)
);
CREATE INDEX ON activities (tenant_id, owner_id, occurred_at);
CREATE INDEX ON activities (tenant_id, deal_id, occurred_at);

ALTER TABLE crm_connections ADD COLUMN activities_synced_at timestamptz;

-- Quarterly quota per person. Set by admins and RevOps (or loaded from the CRM later).
CREATE TABLE quotas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  fiscal_year int NOT NULL,
  fiscal_quarter int NOT NULL CHECK (fiscal_quarter BETWEEN 1 AND 4),
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (tenant_id, user_id, fiscal_year, fiscal_quarter)
);

ALTER TABLE activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE quotas ENABLE ROW LEVEL SECURITY;

CREATE POLICY visible ON activities USING (
  tenant_id = app_tenant_id() AND owner_id IN (SELECT app_visible_user_ids())
);
CREATE POLICY visible_read ON quotas FOR SELECT USING (
  tenant_id = app_tenant_id() AND user_id IN (SELECT app_visible_user_ids())
);
CREATE POLICY ops_insert ON quotas FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops')
);
CREATE POLICY ops_update ON quotas FOR UPDATE USING (
  tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops')
);

-- Only managers and VPs submit team calls. Everyone submits only as themselves.
DROP POLICY visible ON forecast_submissions;
CREATE POLICY visible ON forecast_submissions FOR SELECT USING (
  tenant_id = app_tenant_id() AND user_id IN (SELECT app_visible_user_ids())
);
CREATE POLICY submit_own ON forecast_submissions FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND user_id = app_user_id()
  AND (scope = 'self' OR app_user_role() IN ('manager', 'vp'))
);

GRANT SELECT, INSERT, UPDATE ON activities, quotas TO verity_app;
