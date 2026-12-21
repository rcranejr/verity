-- Capture: each person connects their own calendar and email (Google or Microsoft) and Zoom recordings, so meetings,
-- buyer emails and call transcripts arrive without anyone typing them in. Plus a recorder webhook per customer for
-- tools that can post a transcript (Fireflies, Gong, Otter, a Zapier step).

CREATE TABLE capture_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('google', 'microsoft', 'zoom')),
  encrypted_tokens text,                    -- AES-GCM, key outside the database (CRM_TOKEN_KEY)
  token_expires_at timestamptz,
  account_email text,
  scopes text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'error', 'disconnected')),
  last_error text,
  connected_at timestamptz NOT NULL DEFAULT now(),
  last_synced_at timestamptz,
  stats jsonb NOT NULL DEFAULT '{}',        -- what the last sync brought in: meetings, emails, recordings, evidence
  UNIQUE (user_id, provider)
);
ALTER TABLE capture_connections ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON capture_connections USING (tenant_id = app_tenant_id() AND user_id = app_user_id())
  WITH CHECK (tenant_id = app_tenant_id() AND user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE ON capture_connections TO verity_app;

ALTER TABLE oauth_states DROP CONSTRAINT oauth_states_provider_check;
ALTER TABLE oauth_states ADD CONSTRAINT oauth_states_provider_check CHECK (provider IN ('salesforce', 'hubspot', 'google', 'microsoft', 'zoom'));

-- Recordings and webhook transcripts land as calls; the source id keeps a recording from being imported twice.
ALTER TABLE calls DROP CONSTRAINT calls_source_check;
ALTER TABLE calls ADD CONSTRAINT calls_source_check CHECK (source IN ('zoom', 'teams', 'meet', 'upload', 'verity_capture', 'recorder'));
ALTER TABLE calls ADD COLUMN external_ref text;
CREATE UNIQUE INDEX calls_external_ref ON calls (tenant_id, external_ref) WHERE external_ref IS NOT NULL;

-- A buyer email is read for evidence once.
ALTER TABLE activities ADD COLUMN evidence_read boolean NOT NULL DEFAULT false;

CREATE TABLE recorder_hooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
ALTER TABLE recorder_hooks ENABLE ROW LEVEL SECURITY;
CREATE POLICY admins ON recorder_hooks USING (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops'));
GRANT SELECT, INSERT, UPDATE (revoked_at, last_used_at) ON recorder_hooks TO verity_app;

-- For the background job, across customers: connections to sync.
CREATE OR REPLACE FUNCTION due_capture_connections(p_before timestamptz)
RETURNS TABLE (tenant_id uuid, user_id uuid, provider text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.tenant_id, c.user_id, c.provider FROM capture_connections c JOIN users u ON u.id = c.user_id AND u.active
  WHERE c.status IN ('connected', 'error') AND c.encrypted_tokens IS NOT NULL AND (c.last_synced_at IS NULL OR c.last_synced_at < p_before)
  ORDER BY c.last_synced_at NULLS FIRST LIMIT 50
$$;
-- A webhook call has no sign-in: its token names the customer, and the work runs as that customer's system user.
CREATE OR REPLACE FUNCTION recorder_hook_for_token(p_token text)
RETURNS TABLE (tenant_id uuid, system_user_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE recorder_hooks h SET last_used_at = now() FROM users u
  WHERE h.token = p_token AND length(p_token) = 64 AND h.revoked_at IS NULL AND u.tenant_id = h.tenant_id AND u.is_system AND u.active
  RETURNING h.tenant_id, u.id
$$;
REVOKE ALL ON FUNCTION due_capture_connections(timestamptz), recorder_hook_for_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_capture_connections(timestamptz), recorder_hook_for_token(text) TO verity_app;
