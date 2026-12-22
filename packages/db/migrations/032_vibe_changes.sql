-- Selverity Vibe: changes to a customer's own layer (journey, stage map, fields) that a leader drafts and an admin or
-- RevOps publishes. A draft is never live. Publishing writes a new tenant_journey_versions row, after the core rules
-- are checked again. base is the layer the draft was made from, so a change made in between is never overwritten.
CREATE TABLE vibe_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  base jsonb NOT NULL,
  layer jsonb NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'published', 'declined', 'withdrawn')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  review_note text NOT NULL DEFAULT '' CHECK (length(review_note) <= 500),
  published_version int
);
CREATE INDEX ON vibe_changes (tenant_id, status, created_at DESC);

ALTER TABLE vibe_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY leaders_read ON vibe_changes FOR SELECT
  USING (tenant_id = app_tenant_id() AND app_user_role() IN ('manager', 'vp', 'cro', 'cco', 'revops', 'admin'));
CREATE POLICY leaders_draft ON vibe_changes FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id() AND created_by = app_user_id() AND status = 'waiting'
    AND app_user_role() IN ('manager', 'vp', 'cro', 'cco', 'revops', 'admin'));
-- Admins and RevOps decide a waiting change. Its author can only take it back.
CREATE POLICY publishers_decide ON vibe_changes FOR UPDATE
  USING (tenant_id = app_tenant_id() AND status = 'waiting' AND app_user_role() IN ('revops', 'admin'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('revops', 'admin'));
CREATE POLICY author_withdraws ON vibe_changes FOR UPDATE
  USING (tenant_id = app_tenant_id() AND status = 'waiting' AND created_by = app_user_id())
  WITH CHECK (tenant_id = app_tenant_id() AND status = 'withdrawn');
-- What was drafted can't be edited afterwards, so what gets published is what was reviewed.
GRANT SELECT, INSERT, UPDATE (status, reviewed_by, reviewed_at, review_note, published_version) ON vibe_changes TO verity_app;
