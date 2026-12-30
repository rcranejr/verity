-- The customer's admin decides how Selverity and their CRM work together.
ALTER TABLE tenant_settings
  ADD COLUMN deal_start text NOT NULL DEFAULT 'crm' CHECK (deal_start IN ('crm', 'both')),  -- where a deal can start
  ADD COLUMN won_customer boolean NOT NULL DEFAULT true,   -- a won deal creates the customer
  ADD COLUMN won_promises boolean NOT NULL DEFAULT true,   -- and carries over what was promised
  ADD COLUMN won_to_crm boolean NOT NULL DEFAULT true,     -- and the CRM gets it too
  ADD COLUMN people_to_crm boolean NOT NULL DEFAULT false; -- people reps add in Selverity are added to the CRM
UPDATE tenant_settings SET deal_start = 'both' WHERE tenant_id IN (SELECT id FROM tenants WHERE sso_org_id = 'demo');

-- What the buyer confirmed before they signed, word for word, and the deal it came from.
ALTER TABLE customer_profiles
  ADD COLUMN bought_because jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN from_deal uuid REFERENCES deals(id) ON DELETE SET NULL;

-- New records waiting to go to the CRM. It holds only pointers; the details are read when they're sent.
CREATE TABLE crm_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('deal', 'customer', 'person')),
  ref_id uuid NOT NULL,                       -- the deal; for a customer, the deal that was won; for a person, plan_stakeholders.id
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  attempts int NOT NULL DEFAULT 0,
  sent_at timestamptz,
  note text,                                  -- why it hasn't gone, or what the CRM wouldn't take
  UNIQUE (tenant_id, kind, ref_id)
);
CREATE INDEX ON crm_outbox (tenant_id, created_at) WHERE sent_at IS NULL;
ALTER TABLE crm_outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_or_admin ON crm_outbox FOR SELECT USING (tenant_id = app_tenant_id() AND (created_by = app_user_id() OR app_user_role() IN ('admin', 'revops')));
CREATE POLICY queue ON crm_outbox FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND created_by = app_user_id());
CREATE POLICY admin_update ON crm_outbox FOR UPDATE USING (tenant_id = app_tenant_id() AND app_user_role() = 'admin');
GRANT SELECT, INSERT, UPDATE ON crm_outbox TO verity_app;

ALTER TABLE moments DROP CONSTRAINT moments_kind_check;
ALTER TABLE moments ADD CONSTRAINT moments_kind_check CHECK (kind IN ('opened', 'reading_value', 'question', 'forwarded', 'contradiction', 'confirmed', 'corrected', 'evidence_won', 'answered', 'customer'));
