-- The rest of a customer's own layer, saved with their journey in one version: which gate each sales stage expects,
-- and their own fields on deals and accounts. One version holds all three, so a change made with Claude that touches
-- the journey, the stage map and a field goes live (or back) together.
ALTER TABLE tenant_journey_versions
  ADD COLUMN stage_gates jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN fields jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Values of custom fields. A value counts as verified only while it points to verified buyer evidence on the deal
-- (worked out when read, so deleting the evidence makes it claimed again); anything typed in is claimed.
-- Values of a removed field are kept (hidden), so putting the field back brings them back.
CREATE TABLE custom_field_values (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  concept text NOT NULL CHECK (concept IN ('deal', 'account')),
  record_id uuid NOT NULL,
  field_key text NOT NULL,
  value jsonb NOT NULL,
  evidence_id uuid REFERENCES evidence(id) ON DELETE SET NULL,
  set_by uuid REFERENCES users(id),
  set_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, concept, record_id, field_key)
);

ALTER TABLE custom_field_values ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON custom_field_values USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON custom_field_values TO verity_app;
