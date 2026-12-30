-- Plays from signals: a signal becomes a play (who to contact, why now, a first touch and two follow-ups) that the rep
-- edits, sends from their own email, and marks as it goes. Outcomes per play show which plays work.
CREATE TABLE signal_plays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  signal_id uuid REFERENCES account_signals(id) ON DELETE SET NULL,
  play_key text NOT NULL,                    -- the vertical trigger it ran on, or signal:<kind>, for "which plays work"
  play_label text NOT NULL,
  contact_name text CHECK (length(contact_name) <= 120),
  contact_title text CHECK (length(contact_title) <= 120),
  contact_email text CHECK (length(contact_email) <= 200),
  contact_why text,
  why_now jsonb NOT NULL DEFAULT '[]',
  subject text NOT NULL CHECK (length(subject) <= 200),
  body text NOT NULL CHECK (length(body) <= 4000),
  follow_ups jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'replied', 'booked', 'skipped')),
  ai_call_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  outcome_at timestamptz
);
CREATE UNIQUE INDEX signal_plays_one_per_signal ON signal_plays (user_id, signal_id) WHERE signal_id IS NOT NULL;
CREATE INDEX ON signal_plays (tenant_id, play_key);
ALTER TABLE signal_plays ENABLE ROW LEVEL SECURITY;
-- A rep works their own plays; leaders read their team's.
CREATE POLICY visible ON signal_plays FOR SELECT USING (tenant_id = app_tenant_id() AND user_id IN (SELECT app_visible_user_ids()));
CREATE POLICY own_insert ON signal_plays FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND user_id = app_user_id());
CREATE POLICY own_update ON signal_plays FOR UPDATE USING (tenant_id = app_tenant_id() AND user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE ON signal_plays TO verity_app;

-- How each play does across the company, without anyone's deals: counts only.
CREATE OR REPLACE FUNCTION play_results(p_key text)
RETURNS TABLE (sent int, replied int, booked int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*) FILTER (WHERE status IN ('sent', 'replied', 'booked'))::int,
         count(*) FILTER (WHERE status IN ('replied', 'booked'))::int,
         count(*) FILTER (WHERE status = 'booked')::int
  FROM signal_plays WHERE tenant_id = app_tenant_id() AND play_key = p_key
$$;
GRANT EXECUTE ON FUNCTION play_results(text) TO verity_app;
