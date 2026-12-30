-- Screens a customer builds by describing them. A screen is data: which deals, what to show, how to lay them out.
-- The deals themselves still come through each viewer's own row-level security, so a screen never widens what
-- anyone can see. Every save is a version; a draft is a version that isn't live.
CREATE TABLE custom_screens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  live_version int,                      -- null until published, and again once taken down
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  roles text[] NOT NULL DEFAULT '{}',    -- who has it in their menu; empty means everyone
  def jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);
CREATE INDEX ON custom_screens (tenant_id);
CREATE TABLE custom_screen_versions (
  screen_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  version int NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  roles text[] NOT NULL DEFAULT '{}',
  def jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (screen_id, version),
  FOREIGN KEY (screen_id, tenant_id) REFERENCES custom_screens(id, tenant_id) ON DELETE CASCADE
);

ALTER TABLE custom_screens ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_screen_versions ENABLE ROW LEVEL SECURITY;
-- People see the live screens meant for their role. Building them, drafts included, needs Vibe access.
CREATE POLICY live_read ON custom_screens FOR SELECT
  USING (tenant_id = app_tenant_id() AND (app_vibe_access() OR (live_version IS NOT NULL AND (roles = '{}' OR app_user_role()::text = ANY (roles)))));
CREATE POLICY vibe_insert ON custom_screens FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND created_by = app_user_id() AND app_vibe_access());
CREATE POLICY vibe_update ON custom_screens FOR UPDATE USING (tenant_id = app_tenant_id() AND app_vibe_access()) WITH CHECK (tenant_id = app_tenant_id() AND app_vibe_access());
CREATE POLICY vibe_read ON custom_screen_versions FOR SELECT USING (tenant_id = app_tenant_id() AND app_vibe_access());
CREATE POLICY vibe_insert ON custom_screen_versions FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND created_by = app_user_id() AND app_vibe_access());
-- A saved version can't be edited, so what goes live is what was saved.
GRANT SELECT, INSERT, UPDATE (live_version, name, roles, def) ON custom_screens TO verity_app;
GRANT SELECT, INSERT ON custom_screen_versions TO verity_app;
