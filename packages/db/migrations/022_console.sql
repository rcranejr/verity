-- Verity Console: Verity's own staff, each customer's plan and status, per-customer feature switches,
-- and a permanent log of everything staff do. Staff tables are never readable by the customer app role.

CREATE TABLE staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner', 'support', 'viewer')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id uuid REFERENCES staff(id),
  tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON staff_audit (created_at DESC);
CREATE INDEX ON staff_audit (tenant_id, created_at DESC);
CREATE TRIGGER staff_audit_permanent BEFORE UPDATE OR DELETE ON staff_audit
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

REVOKE ALL ON staff, staff_audit FROM verity_app;

-- Existing customers (the demo and sandbox) keep everything they have today.
ALTER TABLE tenants
  ADD COLUMN plan text NOT NULL DEFAULT 'enterprise',
  ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('trial', 'active', 'paused'));

CREATE TABLE tenant_feature_overrides (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  feature text NOT NULL,
  enabled boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, feature)
);
ALTER TABLE tenant_feature_overrides ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_feature_overrides USING (tenant_id = app_tenant_id());
GRANT SELECT ON tenant_feature_overrides TO verity_app;
