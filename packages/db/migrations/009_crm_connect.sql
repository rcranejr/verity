-- Connecting a customer's CRM with OAuth: encrypted tokens, one-time sign-in states, sync history and CRM owners.

ALTER TABLE crm_connections
  ALTER COLUMN secret_ref DROP NOT NULL,
  ADD COLUMN encrypted_tokens text,            -- AES-256-GCM, key held outside the database (CRM_TOKEN_KEY, later a cloud key service)
  ADD COLUMN token_expires_at timestamptz,
  ADD COLUMN external_account_id text,         -- HubSpot hub ID or Salesforce org ID
  ADD COLUMN external_account_name text,
  ADD COLUMN scopes text[],
  ADD COLUMN connected_by uuid REFERENCES users(id),
  ADD COLUMN connected_at timestamptz,
  ADD COLUMN last_error text;
ALTER TABLE crm_connections DROP CONSTRAINT IF EXISTS crm_connections_status_check;
UPDATE crm_connections SET status = 'connected' WHERE status = 'active';
ALTER TABLE crm_connections ALTER COLUMN status SET DEFAULT 'connected';
ALTER TABLE crm_connections ADD CONSTRAINT crm_connections_status_check CHECK (status IN ('connected', 'error', 'disconnected'));

-- The random value that ties an OAuth redirect back to the admin who started it. Single use, 10 minutes.
CREATE TABLE oauth_states (
  state text PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  provider text NOT NULL CHECK (provider IN ('salesforce', 'hubspot')),
  code_verifier text,                         -- PKCE (Salesforce)
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Every sync run, for the status panel and for support.
CREATE TABLE crm_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider text NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('schedule', 'manual', 'connect')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'error')),
  summary jsonb NOT NULL DEFAULT '{}',
  error text
);
CREATE INDEX ON crm_sync_runs (tenant_id, provider, started_at DESC);

-- CRM users who own deals. Admins choose which ones become Verity users.
CREATE TABLE crm_owners (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider text NOT NULL,
  crm_owner_id text NOT NULL,
  email text,
  name text,
  active boolean NOT NULL DEFAULT true,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, provider, crm_owner_id)
);

ALTER TABLE oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_owners ENABLE ROW LEVEL SECURITY;

-- Only admins (and the system user that runs sync) change connections.
DROP POLICY IF EXISTS tenant_rows ON crm_connections;
CREATE POLICY tenant_read ON crm_connections FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY admin_write ON crm_connections FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() = 'admin');
CREATE POLICY admin_update ON crm_connections FOR UPDATE USING (tenant_id = app_tenant_id() AND app_user_role() = 'admin');

CREATE POLICY own_states ON oauth_states USING (tenant_id = app_tenant_id() AND user_id = app_user_id());
CREATE POLICY admin_runs ON crm_sync_runs USING (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops'));
CREATE POLICY admin_owners ON crm_owners USING (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops'));

/**
 * The OAuth redirect arrives from HubSpot or Salesforce without a Verity sign-in, so the state is looked up here.
 * It is deleted as it's read (single use) and rejected after 10 minutes.
 */
CREATE OR REPLACE FUNCTION consume_oauth_state(p_state text)
RETURNS TABLE (tenant_id uuid, user_id uuid, provider text, code_verifier text)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM oauth_states s WHERE s.state = p_state AND s.created_at > now() - interval '10 minutes'
  RETURNING s.tenant_id, s.user_id, s.provider, s.code_verifier
$$;
REVOKE ALL ON FUNCTION consume_oauth_state(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consume_oauth_state(text) TO verity_app;

/** For the background scheduler: every connected CRM, across customers, with the user sync runs as. Returns no secrets. */
CREATE OR REPLACE FUNCTION due_crm_connections()
RETURNS TABLE (tenant_id uuid, provider text, system_user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.tenant_id, c.provider, u.id FROM crm_connections c
  JOIN users u ON u.tenant_id = c.tenant_id AND u.is_system AND u.active
  WHERE c.status IN ('connected', 'error') AND c.encrypted_tokens IS NOT NULL
$$;
REVOKE ALL ON FUNCTION due_crm_connections() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_crm_connections() TO verity_app;

GRANT SELECT, INSERT, UPDATE ON crm_connections TO verity_app;
GRANT SELECT, INSERT, DELETE ON oauth_states TO verity_app;
GRANT SELECT, INSERT, UPDATE ON crm_sync_runs, crm_owners TO verity_app;
