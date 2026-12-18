-- Verity foundation schema.
-- Every business table carries tenant_id and is protected by row-level security (RLS).
-- The application connects as the non-privileged role "verity_app", which can never bypass RLS.
-- Each request runs inside a transaction that sets app.tenant_id and app.user_id (see packages/db/src/client.ts).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'verity_app') THEN
    -- Password is set by the migration runner from VERITY_APP_PASSWORD, never stored in code.
    CREATE ROLE verity_app LOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;

-- Helpers that read the request context. Missing context means "no access", never "all access".
CREATE OR REPLACE FUNCTION app_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;
CREATE OR REPLACE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

-- Customers (tenants) and their sales setup. Nothing about a customer's process is hard-coded.
CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  data_region text NOT NULL DEFAULT 'us',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenant_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  fiscal_year_start_month int NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  currency text NOT NULL DEFAULT 'USD',
  methodology text NOT NULL DEFAULT 'MEDDPICC',
  -- Sales stages in order, each with a CRM probability and whether it counts toward CRM worst case.
  stages jsonb NOT NULL DEFAULT '[
    {"key":"discovery","label":"Discovery","probability":0.1,"worstCase":false},
    {"key":"qualification","label":"Qualification","probability":0.2,"worstCase":false},
    {"key":"proposal","label":"Proposal","probability":0.5,"worstCase":false},
    {"key":"negotiation","label":"Negotiation","probability":0.8,"worstCase":true},
    {"key":"closed_won","label":"Closed won","probability":1,"worstCase":true}
  ]'::jsonb,
  -- Truth score weights (set in Playbook Studio).
  score_weights jsonb NOT NULL DEFAULT '{"verified":1,"claimed":0.25,"contradicted":-0.5,"halfLifeDays":45,"recencyFloor":0.5}'::jsonb,
  forecast_checkpoints int[] NOT NULL DEFAULT '{1,4,8}',
  commit_gap_note_threshold numeric NOT NULL DEFAULT 50000,
  crm_field_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- People and the reporting hierarchy (mirrors the CRM role hierarchy).
CREATE TYPE user_role AS ENUM ('rep', 'manager', 'vp', 'revops', 'admin');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email text NOT NULL,
  name text NOT NULL,
  role user_role NOT NULL DEFAULT 'rep',
  manager_id uuid REFERENCES users(id),
  sso_subject text,            -- the user's ID at the SSO provider
  active boolean NOT NULL DEFAULT true,  -- turned off by SCIM de-provisioning
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, email)
);
CREATE INDEX ON users (tenant_id, manager_id);

-- Who the current user may see: themselves plus everyone below them.
-- VPs, RevOps and admins see the whole tenant. SECURITY DEFINER so it can read users without recursion into RLS.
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
  SELECT id FROM tree WHERE NOT EXISTS (SELECT 1 FROM me WHERE role IN ('vp','revops','admin'))
  UNION
  SELECT u.id FROM users u, me WHERE me.role IN ('vp','revops','admin') AND u.tenant_id = app_tenant_id()
$$;

CREATE OR REPLACE FUNCTION app_user_role() RETURNS user_role
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role FROM users WHERE id = app_user_id() AND tenant_id = app_tenant_id() AND active
$$;

-- Accounts and deals (synced from the CRM).
CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  crm_id text,
  name text NOT NULL,
  owner_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, crm_id)
);

CREATE TABLE deals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid REFERENCES accounts(id),
  crm_id text,
  name text NOT NULL,
  owner_id uuid NOT NULL REFERENCES users(id),
  amount numeric(14,2) NOT NULL DEFAULT 0,
  stage text NOT NULL,
  close_date date,
  is_closed boolean NOT NULL DEFAULT false,
  is_won boolean NOT NULL DEFAULT false,
  rep_category text CHECK (rep_category IN ('omit','pipeline','best_case','commit','closed')),
  primary_quote_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, crm_id)
);
CREATE INDEX ON deals (tenant_id, owner_id);

-- Evidence: every claim with its provenance. This is what the truth score is built on.
CREATE TYPE evidence_status AS ENUM ('verified', 'claimed', 'contradicted');
CREATE TYPE evidence_source AS ENUM ('call', 'meeting', 'email', 'document', 'crm_field', 'rep_entry', 'buyer_action');

CREATE TABLE evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  question_key text NOT NULL,          -- one of the 8 Deal Truth questions
  status evidence_status NOT NULL,
  source_type evidence_source NOT NULL,
  source_ref text NOT NULL,            -- e.g. call ID + timestamp, email message ID, CRM field
  source_url text,
  speaker text,
  quote text,
  summary text NOT NULL,
  occurred_at timestamptz NOT NULL,
  created_by text NOT NULL CHECK (created_by IN ('ai', 'user', 'sync')),
  ai_call_id uuid,                     -- which AI call produced it, if any
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON evidence (tenant_id, deal_id, question_key);

-- Forecast submissions: locked snapshots. Once written they can never change.
CREATE TABLE forecast_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  scope text NOT NULL CHECK (scope IN ('self', 'team')),
  fiscal_year int NOT NULL,
  fiscal_quarter int NOT NULL CHECK (fiscal_quarter BETWEEN 1 AND 4),
  checkpoint_week int NOT NULL,
  worst_case numeric(14,2) NOT NULL,
  commit_amount numeric(14,2) NOT NULL,
  best_case numeric(14,2) NOT NULL,
  crm_numbers jsonb NOT NULL,          -- {worst, commit, best} computed at submission time
  evidence_numbers jsonb NOT NULL,     -- {worst, commit, best} computed at submission time
  per_rep_commits jsonb,               -- manager team calls: commit set per rep
  note text,
  deal_snapshot jsonb NOT NULL,        -- every deal, amount, category and truth score at that moment
  submitted_at timestamptz NOT NULL DEFAULT now(),
  CHECK (worst_case <= commit_amount AND commit_amount <= best_case),
  UNIQUE (tenant_id, user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week)
);

-- AI calls: every request to Claude is logged with prompt version, sources and cost.
CREATE TABLE ai_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id),
  prompt_id text NOT NULL,
  prompt_version int NOT NULL,
  model text NOT NULL,
  source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  input_tokens int,
  output_tokens int,
  cost_usd numeric(12,6),
  latency_ms int,
  status text NOT NULL CHECK (status IN ('ok', 'error', 'rejected')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- CRM connections and sync state (credentials live in the secrets vault, referenced by name only).
CREATE TABLE crm_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('salesforce', 'hubspot')),
  secret_ref text NOT NULL,
  instance_url text,
  last_synced_at timestamptz,
  sync_cursor text,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, provider)
);

-- Audit trail: append-only record of every change and every AI action.
CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_user_id uuid,
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'ai', 'sync', 'system')),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON audit_log (tenant_id, created_at DESC);

-- Immutability: audit entries and forecast snapshots can never be edited or deleted by the app.
CREATE OR REPLACE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are permanent and cannot be changed', TG_TABLE_NAME;
END $$;
CREATE TRIGGER audit_log_permanent BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER forecast_submissions_permanent BEFORE UPDATE OR DELETE ON forecast_submissions
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Row-level security on every tenant table.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE forecast_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_self ON tenants USING (id = app_tenant_id());
CREATE POLICY tenant_rows ON tenant_settings USING (tenant_id = app_tenant_id());
CREATE POLICY tenant_rows ON users USING (tenant_id = app_tenant_id());
CREATE POLICY tenant_rows ON crm_connections USING (tenant_id = app_tenant_id());
CREATE POLICY tenant_rows ON ai_calls USING (tenant_id = app_tenant_id());

-- Accounts and deals: same tenant AND owned by someone the user may see.
CREATE POLICY visible ON accounts USING (
  tenant_id = app_tenant_id() AND (owner_id IS NULL OR owner_id IN (SELECT app_visible_user_ids()))
);
CREATE POLICY visible ON deals USING (
  tenant_id = app_tenant_id() AND owner_id IN (SELECT app_visible_user_ids())
);
CREATE POLICY visible ON evidence USING (
  tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals)
);
CREATE POLICY visible ON forecast_submissions USING (
  tenant_id = app_tenant_id() AND user_id IN (SELECT app_visible_user_ids())
) WITH CHECK (tenant_id = app_tenant_id() AND user_id = app_user_id());

-- Audit: anyone in the tenant can append. Managers read their team's activity; VPs, RevOps and admins read everything.
CREATE POLICY audit_insert ON audit_log FOR INSERT WITH CHECK (tenant_id = app_tenant_id());
CREATE POLICY audit_read ON audit_log FOR SELECT USING (
  tenant_id = app_tenant_id() AND (
    app_user_role() IN ('vp','revops','admin')
    OR (app_user_role() = 'manager' AND actor_user_id IN (SELECT app_visible_user_ids()))
  )
);

-- Grants for the application role. No UPDATE/DELETE on audit_log or forecast_submissions.
GRANT USAGE ON SCHEMA public TO verity_app;
GRANT SELECT ON tenants TO verity_app;
GRANT SELECT, UPDATE ON tenant_settings TO verity_app;
GRANT SELECT, INSERT, UPDATE ON users, accounts, deals, crm_connections TO verity_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON evidence TO verity_app;
GRANT SELECT, INSERT ON forecast_submissions, ai_calls, audit_log TO verity_app;
GRANT EXECUTE ON FUNCTION app_tenant_id(), app_user_id(), app_visible_user_ids(), app_user_role() TO verity_app;
