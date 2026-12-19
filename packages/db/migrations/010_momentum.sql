-- Today v2 and pipeline momentum: what reps did with each move, meeting debriefs,
-- outside-in signals about accounts, and build block outcomes.

-- A rep's one-tap outcome on a Today move ("They answered", "Not yet", "New risk").
CREATE TABLE move_outcomes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  deal_id uuid REFERENCES deals(id) ON DELETE CASCADE,
  action_kind text NOT NULL,
  question_key text,
  outcome text NOT NULL CHECK (outcome IN ('answered', 'not_yet', 'new_risk')),
  worth numeric(14,2) NOT NULL DEFAULT 0,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON move_outcomes (tenant_id, user_id, created_at);

-- The 3-tap debrief after a meeting. One per meeting.
CREATE TABLE meeting_debriefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  activity_id uuid NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  question_key text,
  outcome text NOT NULL CHECK (outcome IN ('yes', 'not_yet', 'new_risk')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, activity_id)
);

-- What the outside world says about an account: LinkedIn (through Sales Navigator's CRM sync), news, job postings, filings.
CREATE TABLE account_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('linkedin', 'news', 'jobs', 'filing', 'web', 'call', 'email')),
  kind text NOT NULL CHECK (kind IN ('trigger', 'initiative', 'risk', 'person_move')),
  headline text NOT NULL,
  detail text,
  person_name text,
  person_title text,
  url text,
  suggested_opener text,
  occurred_at timestamptz NOT NULL,
  dismissed_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON account_signals (tenant_id, account_id, occurred_at DESC);

-- What happened to each account in a 30-minute build block.
CREATE TABLE build_block_outcomes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  signal_id uuid REFERENCES account_signals(id) ON DELETE SET NULL,
  outcome text NOT NULL CHECK (outcome IN ('booked', 'sent', 'skip')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON build_block_outcomes (tenant_id, user_id, created_at);

-- Share of first meetings that become a qualified deal. Used until the tenant has enough history of its own.
ALTER TABLE tenant_settings ADD COLUMN meeting_to_deal_rate numeric(4,3) NOT NULL DEFAULT 0.333
  CHECK (meeting_to_deal_rate > 0 AND meeting_to_deal_rate <= 1);

-- Typical days from first meeting to signature. Decides which quarter today's first meetings are building.
ALTER TABLE tenant_settings ADD COLUMN sales_cycle_days int NOT NULL DEFAULT 75 CHECK (sales_cycle_days BETWEEN 7 AND 730);

ALTER TABLE move_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_debriefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE build_block_outcomes ENABLE ROW LEVEL SECURITY;

-- Outcomes and debriefs: readable by anyone who can see the person; written only as yourself.
CREATE POLICY visible ON move_outcomes FOR SELECT USING (tenant_id = app_tenant_id() AND user_id IN (SELECT app_visible_user_ids()));
CREATE POLICY own_insert ON move_outcomes FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND user_id = app_user_id());
CREATE POLICY visible ON meeting_debriefs FOR SELECT USING (tenant_id = app_tenant_id() AND user_id IN (SELECT app_visible_user_ids()));
CREATE POLICY own_insert ON meeting_debriefs FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND user_id = app_user_id()
  AND activity_id IN (SELECT id FROM activities WHERE owner_id = app_user_id())
);
CREATE POLICY visible ON build_block_outcomes FOR SELECT USING (tenant_id = app_tenant_id() AND user_id IN (SELECT app_visible_user_ids()));
CREATE POLICY own_insert ON build_block_outcomes FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND user_id = app_user_id() AND account_id IN (SELECT id FROM accounts)
);
-- Signals follow the account. Anyone who can see the account can add one or dismiss it.
CREATE POLICY visible ON account_signals USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));

GRANT SELECT, INSERT ON move_outcomes, meeting_debriefs, build_block_outcomes TO verity_app;
GRANT SELECT, INSERT, UPDATE ON account_signals TO verity_app;
