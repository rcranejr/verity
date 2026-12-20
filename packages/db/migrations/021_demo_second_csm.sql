-- The demo now has two CSMs under the Chief Customer Officer; a demo built with one counts as outdated.
CREATE OR REPLACE FUNCTION demo_outdated() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NOT EXISTS (SELECT 1 FROM se_requests WHERE tenant_id = app_tenant_id() AND status = 'done')
      OR NOT EXISTS (SELECT 1 FROM vertical_nodes WHERE tenant_id = app_tenant_id() AND key = 'trucking.coldchain')
      OR NOT EXISTS (SELECT 1 FROM customer_profiles WHERE tenant_id = app_tenant_id() AND sponsor_name IS NOT NULL)
      OR NOT EXISTS (SELECT 1 FROM proposal_library WHERE tenant_id = app_tenant_id())
      OR NOT EXISTS (SELECT 1 FROM users WHERE tenant_id = app_tenant_id() AND role IN ('cro', 'cco'))
      OR (SELECT count(*) FROM users WHERE tenant_id = app_tenant_id() AND role = 'csm') < 2
$$;
