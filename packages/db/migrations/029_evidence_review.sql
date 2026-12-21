-- Weekly evidence review (Manager Hub v1): a manager goes through the deals whose evidence changed or is missing,
-- and records what they decided for each. One review per deal, reviewer and week. The rep sees the note on the deal.
CREATE TABLE evidence_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  reviewer_id uuid NOT NULL REFERENCES users(id),
  week_start date NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('holds', 'coach', 'move_call')),
  note text CHECK (length(note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deal_id, reviewer_id, week_start)
);
CREATE INDEX ON evidence_reviews (tenant_id, week_start);
ALTER TABLE evidence_reviews ENABLE ROW LEVEL SECURITY;
-- Anyone who can see the deal sees its reviews; a leader writes their own.
CREATE POLICY visible ON evidence_reviews FOR SELECT USING (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
CREATE POLICY own_write ON evidence_reviews FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND reviewer_id = app_user_id() AND deal_id IN (SELECT id FROM deals) AND app_user_role() NOT IN ('rep', 'se', 'csm'));
CREATE POLICY own_update ON evidence_reviews FOR UPDATE USING (tenant_id = app_tenant_id() AND reviewer_id = app_user_id());
GRANT SELECT, INSERT, UPDATE (outcome, note, created_at) ON evidence_reviews TO verity_app;
