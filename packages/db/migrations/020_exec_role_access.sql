-- The CRO and the Chief Customer Officer see the whole company, like a VP.

CREATE OR REPLACE FUNCTION app_visible_user_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH RECURSIVE me AS (
    SELECT id, role FROM users WHERE id = app_user_id() AND tenant_id = app_tenant_id() AND active
  ), tree AS (
    SELECT id FROM me
    UNION
    SELECT u.id FROM users u JOIN tree t ON u.manager_id = t.id
    WHERE u.tenant_id = app_tenant_id()
  )
  SELECT id FROM tree WHERE NOT EXISTS (SELECT 1 FROM me WHERE role IN ('vp','cro','cco','revops','admin'))
  UNION
  SELECT u.id FROM users u, me WHERE me.role IN ('vp','cro','cco','revops','admin') AND u.tenant_id = app_tenant_id()
$$;

DROP POLICY audit_read ON audit_log;
CREATE POLICY audit_read ON audit_log FOR SELECT USING (
  tenant_id = app_tenant_id() AND (
    app_user_role() IN ('vp','cro','cco','revops','admin')
    OR (app_user_role() = 'manager' AND actor_user_id IN (SELECT app_visible_user_ids()))
  )
);

DROP POLICY submit_own ON forecast_submissions;
CREATE POLICY submit_own ON forecast_submissions FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND user_id = app_user_id()
  AND (scope = 'self' OR app_user_role() IN ('manager', 'vp', 'cro'))
);

DROP POLICY leads_write ON deal_team;
CREATE POLICY leads_write ON deal_team FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() IN ('manager','vp','cro','cco','revops','admin'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('manager','vp','cro','cco','revops','admin'));
DROP POLICY leads_write ON account_team;
CREATE POLICY leads_write ON account_team FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() IN ('manager','vp','cro','cco','revops','admin'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('manager','vp','cro','cco','revops','admin'));

-- A demo company built before these roles has no CRO to sign in as, so it counts as outdated.
CREATE OR REPLACE FUNCTION demo_outdated() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NOT EXISTS (SELECT 1 FROM se_requests WHERE tenant_id = app_tenant_id() AND status = 'done')
      OR NOT EXISTS (SELECT 1 FROM vertical_nodes WHERE tenant_id = app_tenant_id() AND key = 'trucking.coldchain')
      OR NOT EXISTS (SELECT 1 FROM customer_profiles WHERE tenant_id = app_tenant_id() AND sponsor_name IS NOT NULL)
      OR NOT EXISTS (SELECT 1 FROM proposal_library WHERE tenant_id = app_tenant_id())
      OR NOT EXISTS (SELECT 1 FROM users WHERE tenant_id = app_tenant_id() AND role IN ('cro', 'cco'))
$$;
