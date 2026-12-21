-- Each customer's own buyer journey: their gates, names, definitions and order, built from a Verity template and
-- checked against the core rules before it is saved. Every save is a new version; the newest one is live.
-- Versions are permanent, so a customer can always see and return to an earlier journey.

CREATE TABLE tenant_journey_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  version int NOT NULL,
  gates jsonb NOT NULL,
  based_on text NOT NULL,                -- the template it started from: 'default' or a template key
  note text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, version)
);

ALTER TABLE tenant_journey_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON tenant_journey_versions FOR SELECT USING (tenant_id = app_tenant_id());
-- Only admins and RevOps change the journey; everyone in the company reads it.
CREATE POLICY admins_write ON tenant_journey_versions FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('revops', 'admin'));
GRANT SELECT, INSERT ON tenant_journey_versions TO verity_app;

CREATE OR REPLACE FUNCTION tenant_journey_permanent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'journey versions are permanent'; END $$;
-- Deleting a customer still removes its journeys (the app role has no DELETE).
CREATE TRIGGER tenant_journey_permanent BEFORE UPDATE ON tenant_journey_versions
  FOR EACH ROW EXECUTE FUNCTION tenant_journey_permanent();
