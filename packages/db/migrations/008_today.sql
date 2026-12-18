-- Today: next steps on deals, CRM updates Verity proposes from calls, and follow-up drafts.

ALTER TABLE deals ADD COLUMN next_step text;

-- A field Verity filled from a call or email, waiting for the rep to approve before it changes the deal
-- in Verity and is written back to the CRM. Every proposal cites the line it came from.
CREATE TABLE crm_update_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  field text NOT NULL CHECK (field IN ('close_date', 'stage', 'amount', 'next_step')),
  current_value text,
  proposed_value text NOT NULL,
  reason text NOT NULL,
  source_ref text NOT NULL,
  quote text NOT NULL,
  speaker text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  pushed_at timestamptz,          -- written back to the CRM
  push_error text,
  ai_call_id uuid REFERENCES ai_calls(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON crm_update_proposals (tenant_id, deal_id, status);

-- Recap emails drafted after a meeting. The rep edits and sends them; Verity never sends on its own.
CREATE TABLE follow_ups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  call_id uuid REFERENCES calls(id) ON DELETE SET NULL,
  meeting_title text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  next_steps jsonb NOT NULL DEFAULT '[]',   -- [{text, owner, due}]
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'dismissed')),
  ai_call_id uuid REFERENCES ai_calls(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON follow_ups (tenant_id, deal_id, status);

ALTER TABLE crm_update_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE follow_ups ENABLE ROW LEVEL SECURITY;

-- Visible with the deal. Only the deal's owner decides on proposals and edits drafts.
CREATE POLICY visible ON crm_update_proposals FOR SELECT USING (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
CREATE POLICY create_visible ON crm_update_proposals FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
CREATE POLICY owner_decides ON crm_update_proposals FOR UPDATE USING (
  tenant_id = app_tenant_id() AND (
    deal_id IN (SELECT id FROM deals WHERE owner_id = app_user_id())
    OR EXISTS (SELECT 1 FROM users WHERE id = app_user_id() AND is_system)  -- the sync worker records write-back results
  )
);
CREATE POLICY visible ON follow_ups FOR SELECT USING (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
CREATE POLICY create_visible ON follow_ups FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
CREATE POLICY owner_edits ON follow_ups FOR UPDATE USING (
  tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals WHERE owner_id = app_user_id())
);

GRANT SELECT, INSERT, UPDATE ON crm_update_proposals, follow_ups TO verity_app;
