-- Customer pulse: the inputs a CSM's book is run on. In production these come from usage and support
-- integrations (or a customer success platform) and from call capture; until then a CSM can set them.
ALTER TABLE customer_profiles ADD COLUMN sponsor_name text;
ALTER TABLE customer_profiles ADD COLUMN sponsor_status text NOT NULL DEFAULT 'engaged' CHECK (sponsor_status IN ('engaged', 'quiet', 'left', 'none'));
ALTER TABLE customer_profiles ADD COLUMN sponsor_touch_at timestamptz;
ALTER TABLE customer_profiles ADD COLUMN usage_trend int;                 -- % change in weekly active users over 30 days; null = no usage data
ALTER TABLE customer_profiles ADD COLUMN sentiment text CHECK (sentiment IN ('positive', 'neutral', 'negative'));
ALTER TABLE customer_profiles ADD COLUMN sentiment_quote text;
ALTER TABLE customer_profiles ADD COLUMN sentiment_source text;
ALTER TABLE customer_profiles ADD COLUMN open_tickets int NOT NULL DEFAULT 0 CHECK (open_tickets >= 0);
ALTER TABLE customer_profiles ADD COLUMN severe_tickets int NOT NULL DEFAULT 0 CHECK (severe_tickets >= 0);
ALTER TABLE customer_profiles ADD COLUMN renewal_stage text NOT NULL DEFAULT 'not_started'
  CHECK (renewal_stage IN ('not_started', 'discussed', 'terms_agreed', 'sent', 'signed'));

-- Whether the demo company is missing data from newer features. It looks across the whole tenant,
-- so a CSM or SE (who can't see every row) gets the same answer as an admin. Returns a yes/no only.
CREATE FUNCTION demo_outdated() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NOT EXISTS (SELECT 1 FROM se_requests WHERE tenant_id = app_tenant_id() AND status = 'done')
      OR NOT EXISTS (SELECT 1 FROM vertical_nodes WHERE tenant_id = app_tenant_id() AND key = 'trucking.coldchain')
      OR NOT EXISTS (SELECT 1 FROM customer_profiles WHERE tenant_id = app_tenant_id() AND sponsor_name IS NOT NULL)
      OR NOT EXISTS (SELECT 1 FROM proposal_library WHERE tenant_id = app_tenant_id())
$$;
REVOKE ALL ON FUNCTION demo_outdated() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION demo_outdated() TO verity_app;
