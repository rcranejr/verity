-- Solutions engineers and customer success: who works on which deal and account,
-- the SE request queue and technical win, demo prep, and the customer view (renewal, promises, expansion).

-- Deal and account teams. SEs and CSMs see the deals and accounts they're on, and nothing else.
CREATE TABLE deal_team (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK (role IN ('se', 'csm', 'other')),
  PRIMARY KEY (deal_id, user_id)
);
CREATE TABLE account_team (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK (role IN ('se', 'csm', 'other')),
  PRIMARY KEY (account_id, user_id)
);
ALTER TABLE deal_team ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_team ENABLE ROW LEVEL SECURITY;
-- Team membership is readable inside the tenant; only managers and admins change it.
CREATE POLICY tenant_read ON deal_team FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY tenant_read ON account_team FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY leads_write ON deal_team FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() IN ('manager','vp','revops','admin'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('manager','vp','revops','admin'));
CREATE POLICY leads_write ON account_team FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() IN ('manager','vp','revops','admin'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('manager','vp','revops','admin'));

-- Extra read access for team members (policies of the same kind add up: owner-visible OR on the team).
CREATE POLICY team_member ON deals FOR SELECT USING (
  tenant_id = app_tenant_id() AND id IN (SELECT deal_id FROM deal_team WHERE user_id = app_user_id())
);
CREATE POLICY team_member ON accounts FOR SELECT USING (
  tenant_id = app_tenant_id() AND (
    id IN (SELECT account_id FROM account_team WHERE user_id = app_user_id())
    OR id IN (SELECT d.account_id FROM deals d JOIN deal_team t ON t.deal_id = d.id WHERE t.user_id = app_user_id())
  )
);

-- SE request queue.
CREATE TABLE se_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('demo', 'security', 'integration', 'poc', 'rfp', 'other')),
  ask text NOT NULL,
  requested_by uuid REFERENCES users(id),
  assigned_to uuid REFERENCES users(id),
  due_date date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'taken', 'done')),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Technical win: the buyer-evidence checklist that sits next to the truth score.
CREATE TABLE tech_win_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  key text NOT NULL,
  label text NOT NULL,
  status text NOT NULL CHECK (status IN ('verified', 'claimed', 'missing')),
  detail text,
  position int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, deal_id, key)
);
-- Demo prep built from discovery calls, and the technical story behind it.
CREATE TABLE demo_preps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  activity_id uuid REFERENCES activities(id) ON DELETE SET NULL,
  title text NOT NULL,
  closing_question text,
  items jsonb NOT NULL DEFAULT '[]',    -- [{kind: show|prove|skip, title, why}]
  story jsonb NOT NULL DEFAULT '[]',    -- [{words, who, capability, proof, moment}]
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Customers: the renewal, the promises made in the sale, and expansion signals.
CREATE TABLE customer_profiles (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  arr numeric(14,2) NOT NULL DEFAULT 0,
  seats int,
  customer_since date,
  renewal_date date,
  csm_id uuid REFERENCES users(id),
  health_source text,                   -- e.g. 'gainsight'; null when no customer success platform is connected
  health_score int,
  health_label text,
  renewal_call numeric(14,2),           -- the CSM's call on the renewal
  expansion_owner text NOT NULL DEFAULT 'ae' CHECK (expansion_owner IN ('ae', 'csm')),
  disagreement text,                    -- why the CSM call, the health score and the evidence disagree
  next_move text
);
CREATE TABLE customer_promises (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  position int NOT NULL DEFAULT 0,
  promise text NOT NULL,
  source text NOT NULL,
  today text,
  status text NOT NULL CHECK (status IN ('proven', 'delivered', 'at_risk', 'open')),
  amount_at_risk numeric(14,2) NOT NULL DEFAULT 0
);
CREATE TABLE expansion_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  title text NOT NULL,
  source text NOT NULL,
  quote text,
  value numeric(14,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handed', 'drafted', 'dismissed')),
  acted_by uuid REFERENCES users(id),
  acted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE se_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE tech_win_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_preps ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_promises ENABLE ROW LEVEL SECURITY;
ALTER TABLE expansion_signals ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible ON se_requests USING (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
CREATE POLICY visible ON tech_win_items USING (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
CREATE POLICY visible ON demo_preps USING (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
CREATE POLICY visible ON customer_profiles USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));
CREATE POLICY visible ON customer_promises USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));
CREATE POLICY visible ON expansion_signals USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));

GRANT SELECT ON deal_team, account_team TO verity_app;
GRANT INSERT, UPDATE, DELETE ON deal_team, account_team TO verity_app;
GRANT SELECT, INSERT, UPDATE ON se_requests, tech_win_items, demo_preps, customer_profiles, customer_promises, expansion_signals TO verity_app;
