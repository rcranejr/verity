-- Vibe access: a right an admin gives to one person at a time. A change to the journey, stages or fields reaches the
-- whole company, so no role includes it, admins and RevOps among them. Nobody has it until an admin grants it.
-- Only admins can write users (003), so only they can grant or remove it.
ALTER TABLE users ADD COLUMN vibe_access boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION app_vibe_access() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT vibe_access FROM users WHERE id = app_user_id() AND tenant_id = app_tenant_id() AND active), false)
$$;
REVOKE ALL ON FUNCTION app_vibe_access() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_vibe_access() TO verity_app;

-- Making a change live, by hand or through Vibe, needs it.
DROP POLICY admins_write ON tenant_journey_versions;
CREATE POLICY vibe_access_write ON tenant_journey_versions FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_vibe_access());

-- So does everything about a draft: seeing, writing, deciding and taking back.
DROP POLICY leaders_read ON vibe_changes;
DROP POLICY leaders_draft ON vibe_changes;
DROP POLICY publishers_decide ON vibe_changes;
DROP POLICY author_withdraws ON vibe_changes;
CREATE POLICY vibe_access_read ON vibe_changes FOR SELECT USING (tenant_id = app_tenant_id() AND app_vibe_access());
CREATE POLICY vibe_access_draft ON vibe_changes FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id() AND created_by = app_user_id() AND status = 'waiting' AND app_vibe_access());
CREATE POLICY vibe_access_decide ON vibe_changes FOR UPDATE
  USING (tenant_id = app_tenant_id() AND status = 'waiting' AND app_vibe_access())
  WITH CHECK (tenant_id = app_tenant_id() AND app_vibe_access());
