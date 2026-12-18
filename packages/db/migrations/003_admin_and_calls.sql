-- Customer setup, admin-only user management, and call transcripts.

-- The system user each customer gets for CRM sync and background jobs. Never signs in.
ALTER TABLE users ADD COLUMN is_system boolean NOT NULL DEFAULT false;

-- Only admins may add or change users. Everyone in the tenant can read the user list.
DROP POLICY tenant_rows ON users;
CREATE POLICY users_read ON users FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY users_insert ON users FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() = 'admin');
CREATE POLICY users_update ON users FOR UPDATE USING (tenant_id = app_tenant_id() AND app_user_role() = 'admin')
  WITH CHECK (tenant_id = app_tenant_id());

-- Calls and their transcripts. Visible to whoever can see the deal.
CREATE TABLE calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('zoom', 'teams', 'meet', 'upload', 'verity_capture')),
  title text NOT NULL,
  occurred_at timestamptz NOT NULL,
  recording_url text,
  uploaded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON calls (tenant_id, deal_id);

CREATE TABLE transcript_lines (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  call_id uuid NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  seq int NOT NULL,
  at_seconds numeric(10,3) NOT NULL,
  at_label text NOT NULL,
  speaker text NOT NULL,
  side text NOT NULL CHECK (side IN ('buyer', 'seller')),
  text text NOT NULL,
  UNIQUE (call_id, seq)
);

ALTER TABLE calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE transcript_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible ON calls USING (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
CREATE POLICY visible ON transcript_lines USING (tenant_id = app_tenant_id() AND call_id IN (SELECT id FROM calls));

GRANT SELECT, INSERT ON calls, transcript_lines TO verity_app;
