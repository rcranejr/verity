-- The ontology as data. Verity staff keep one draft at a time in the Console and publish it as a new version.
-- Published versions are permanent; a rollback publishes an older document again under a new version number.
-- Until the first publish, the app uses the ontology built into the code (1.0.0).

CREATE TABLE ontology_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version text,                         -- null while a draft
  status text NOT NULL CHECK (status IN ('draft', 'published')),
  doc jsonb NOT NULL,
  notes text NOT NULL DEFAULT '',
  changes text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES staff(id),
  published_by uuid REFERENCES staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  CHECK ((status = 'draft') = (version IS NULL))
);
CREATE UNIQUE INDEX ontology_one_draft ON ontology_versions ((true)) WHERE status = 'draft';
CREATE UNIQUE INDEX ontology_version_unique ON ontology_versions (version) WHERE version IS NOT NULL;

CREATE OR REPLACE FUNCTION ontology_published_permanent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'published' THEN RAISE EXCEPTION 'published ontology versions are permanent'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER ontology_published_permanent BEFORE UPDATE OR DELETE ON ontology_versions
  FOR EACH ROW EXECUTE FUNCTION ontology_published_permanent();

REVOKE ALL ON ontology_versions FROM verity_app;

-- A customer can be held on a published version while Verity rolls a new one out. Null = the latest.
ALTER TABLE tenants ADD COLUMN ontology_version text;

-- The ontology the signed-in customer runs on, or null for the built-in one. The app never reads drafts.
CREATE OR REPLACE FUNCTION tenant_ontology() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.doc FROM ontology_versions o
  WHERE o.status = 'published'
    AND (o.version = (SELECT t.ontology_version FROM tenants t WHERE t.id = app_tenant_id())
         OR ((SELECT t.ontology_version FROM tenants t WHERE t.id = app_tenant_id()) IS NULL))
  ORDER BY o.published_at DESC
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION tenant_ontology() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_ontology() TO verity_app;
