-- Account cockpit: initiatives (what the outside world says, set against what the buyer said),
-- white space, and the mutual plan the buyer works on with us.
-- Also adds the SE and CSM roles. They're used from 012 on: Postgres can't use a new enum value
-- in the same transaction that adds it.
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'se';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'csm';

CREATE TABLE account_initiatives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  title text NOT NULL,
  outside_quote text,                 -- what the outside world says (a post, a filing, a job ad)
  outside_source text,                -- e.g. "Kevin Wu, CIO · LinkedIn"
  signal_id uuid REFERENCES account_signals(id) ON DELETE SET NULL,
  inside_quote text,                  -- what someone at the account said to us
  inside_source text,                 -- e.g. "Dana Ortiz · Dec 9 call"
  evidence_id uuid REFERENCES evidence(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('verified', 'ask', 'risk_cleared', 'risk')),
  asked_at timestamptz,
  asked_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON account_initiatives (tenant_id, account_id);

CREATE TABLE white_space (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  business_unit text NOT NULL,
  unit_note text,                     -- e.g. "1,200 trucks"
  product text NOT NULL,
  status text NOT NULL CHECK (status IN ('in_pipeline', 'open', 'not_fit', 'unknown')),
  amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  deal_id uuid REFERENCES deals(id) ON DELETE SET NULL,
  UNIQUE (tenant_id, account_id, business_unit, product)
);

CREATE TABLE mutual_plan_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  position int NOT NULL DEFAULT 0,
  text text NOT NULL,
  owners text,
  due_date date,
  previous_due_date date,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('done', 'in_progress', 'proposed', 'planned')),
  buyer_agreed boolean NOT NULL DEFAULT false,
  changed_by text,                    -- who changed it last, when the buyer did
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON mutual_plan_steps (tenant_id, account_id, position);

ALTER TABLE account_initiatives ENABLE ROW LEVEL SECURITY;
ALTER TABLE white_space ENABLE ROW LEVEL SECURITY;
ALTER TABLE mutual_plan_steps ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible ON account_initiatives USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));
CREATE POLICY visible ON white_space USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));
CREATE POLICY visible ON mutual_plan_steps USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));
GRANT SELECT, INSERT, UPDATE, DELETE ON account_initiatives, white_space, mutual_plan_steps TO verity_app;
