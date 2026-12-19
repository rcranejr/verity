-- Proposals: drafted by Verity from the account plan, the SE's technical story, the value model and the mutual plan.
-- Each claim is marked as the buyer's words or our estimate. Sent versions are frozen and shared as a link per person.

CREATE TABLE proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users(id),
  title text,                                   -- the rep's headline; null uses the drafted one
  summary_quote_evidence_id uuid REFERENCES evidence(id) ON DELETE SET NULL,
  phased boolean NOT NULL DEFAULT false,        -- "Prove the value, then realize the value": a choice, off by default
  pov_price numeric(14,2) CHECK (pov_price >= 0),
  pov_days int CHECK (pov_days BETWEEN 7 AND 365),
  pov_scope text,
  discount_approved_by uuid REFERENCES users(id),
  discount_approved_pct numeric(5,2),           -- the largest discount the approval covers
  discount_reason text,
  send_approved_by uuid REFERENCES users(id),   -- a manager's OK to send below the truth line
  send_approved_truth int,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, deal_id)
);

CREATE TABLE proposal_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  proposal_id uuid NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  position int NOT NULL DEFAULT 0,
  product text NOT NULL,
  unit text,
  qty numeric(14,2) NOT NULL DEFAULT 1 CHECK (qty >= 0),
  list_price numeric(14,2) NOT NULL CHECK (list_price >= 0),
  discount_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  recurring boolean NOT NULL DEFAULT true
);
CREATE INDEX ON proposal_lines (tenant_id, proposal_id, position);

-- A sent version is frozen: the buyer always sees exactly what was sent.
CREATE TABLE proposal_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  proposal_id uuid NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  version int NOT NULL,
  content jsonb NOT NULL,
  truth int NOT NULL,
  account_name text NOT NULL,
  sent_by uuid NOT NULL REFERENCES users(id),
  sent_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (proposal_id, version)
);

-- One private link per person. A buyer who shares it with a colleague gets the colleague their own link.
CREATE TABLE proposal_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES proposal_versions(id) ON DELETE CASCADE,
  name text NOT NULL,
  email text,
  title text,
  token text NOT NULL UNIQUE DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  shared_by uuid REFERENCES proposal_recipients(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE proposal_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES proposal_versions(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES proposal_recipients(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('open', 'section', 'question', 'share')),
  section text,
  note text CHECK (length(note) <= 2000),
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON proposal_events (tenant_id, version_id, at);

-- Asks the rep sent from a fix, so the fix shows as asked until the buyer answers.
CREATE TABLE proposal_asks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  proposal_id uuid NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  fix_key text NOT NULL,
  follow_up_id uuid REFERENCES follow_ups(id) ON DELETE SET NULL,
  asked_by uuid NOT NULL REFERENCES users(id),
  asked_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (proposal_id, fix_key)
);

ALTER TABLE proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE proposal_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE proposal_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE proposal_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE proposal_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE proposal_asks ENABLE ROW LEVEL SECURITY;
-- Visible with the deal. Changes are checked in the API (deal owner; managers for approvals).
CREATE POLICY visible ON proposals USING (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
CREATE POLICY visible ON proposal_lines USING (tenant_id = app_tenant_id() AND proposal_id IN (SELECT id FROM proposals));
CREATE POLICY visible ON proposal_versions USING (tenant_id = app_tenant_id() AND proposal_id IN (SELECT id FROM proposals));
CREATE POLICY visible ON proposal_recipients USING (tenant_id = app_tenant_id() AND version_id IN (SELECT id FROM proposal_versions));
CREATE POLICY visible ON proposal_events FOR SELECT USING (tenant_id = app_tenant_id() AND version_id IN (SELECT id FROM proposal_versions));
CREATE POLICY visible ON proposal_asks USING (tenant_id = app_tenant_id() AND proposal_id IN (SELECT id FROM proposals));
GRANT SELECT, INSERT, UPDATE ON proposals, proposal_versions, proposal_recipients, proposal_asks TO verity_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON proposal_lines TO verity_app;
GRANT SELECT ON proposal_events TO verity_app;

-- The buyer's link works without signing in, so these two functions are the only way in from outside.
-- They take the private token and return or record only what belongs to that one link.
CREATE FUNCTION proposal_for_token(p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('content', v.content, 'version', v.version, 'accountName', v.account_name, 'sentAt', v.sent_at,
                            'recipient', jsonb_build_object('name', r.name, 'title', r.title))
  FROM proposal_recipients r JOIN proposal_versions v ON v.id = r.version_id
  WHERE r.token = p_token AND length(p_token) = 64;
$$;

CREATE FUNCTION proposal_record_event(p_token text, p_kind text, p_section text, p_note text, p_name text, p_email text, p_title text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r proposal_recipients; new_token text;
BEGIN
  SELECT * INTO r FROM proposal_recipients WHERE token = p_token AND length(p_token) = 64;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_kind NOT IN ('open', 'section', 'question', 'share') THEN RETURN NULL; END IF;
  -- Opens and section reads are counted once a minute per person and section, so a reload doesn't inflate them.
  IF p_kind IN ('open', 'section') AND EXISTS (SELECT 1 FROM proposal_events WHERE recipient_id = r.id AND kind = p_kind
       AND coalesce(section, '') = coalesce(p_section, '') AND at > now() - interval '1 minute') THEN
    RETURN jsonb_build_object('ok', true);
  END IF;
  IF p_kind = 'share' THEN
    IF coalesce(trim(p_name), '') = '' OR (SELECT count(*) FROM proposal_recipients WHERE version_id = r.version_id) >= 25 THEN RETURN NULL; END IF;
    INSERT INTO proposal_recipients (tenant_id, version_id, name, email, title, shared_by)
      VALUES (r.tenant_id, r.version_id, left(trim(p_name), 120), left(p_email, 200), left(p_title, 120), r.id) RETURNING token INTO new_token;
  END IF;
  INSERT INTO proposal_events (tenant_id, version_id, recipient_id, kind, section, note)
    VALUES (r.tenant_id, r.version_id, r.id, p_kind, left(p_section, 40), left(coalesce(p_note, CASE WHEN p_kind = 'share' THEN trim(p_name) END), 2000));
  RETURN jsonb_build_object('ok', true, 'token', new_token);
END $$;
GRANT EXECUTE ON FUNCTION proposal_for_token(text), proposal_record_event(text, text, text, text, text, text, text) TO verity_app;
