-- Buyer moments: things that happen on the buyer's side, sent to the rep while they still matter. Each one shows in
-- the app's bell and, if the rep turned it on, goes to Slack, Teams or email within a minute. A morning digest
-- gathers the day's moves and yesterday's moments.

CREATE TABLE moments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,       -- who it's for (the deal owner)
  kind text NOT NULL CHECK (kind IN ('opened', 'reading_value', 'question', 'forwarded', 'contradiction', 'confirmed', 'corrected', 'evidence_won')),
  deal_id uuid REFERENCES deals(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(title) <= 300),
  detail text CHECK (length(detail) <= 1000),
  link text NOT NULL,                                                  -- an in-app path, e.g. /proposals/<id>
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  delivered_at timestamptz                                             -- sent to the person's channels (or skipped)
);
CREATE INDEX ON moments (tenant_id, user_id, created_at DESC);
CREATE INDEX moments_undelivered ON moments (created_at) WHERE delivered_at IS NULL;

ALTER TABLE moments ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON moments USING (tenant_id = app_tenant_id() AND user_id = app_user_id());
GRANT SELECT, UPDATE (read_at) ON moments TO verity_app;

-- Where each person wants moments and the digest. Webhook addresses are only ever shown back masked.
CREATE TABLE notification_prefs (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  live boolean NOT NULL DEFAULT true,              -- buyer moments as they happen
  digest boolean NOT NULL DEFAULT true,            -- the morning digest
  digest_hour int NOT NULL DEFAULT 7 CHECK (digest_hour BETWEEN 0 AND 23),
  time_zone text NOT NULL DEFAULT 'America/New_York',
  email boolean NOT NULL DEFAULT false,
  slack_webhook text CHECK (slack_webhook IS NULL OR slack_webhook LIKE 'https://hooks.slack.com/%'),
  teams_webhook text CHECK (teams_webhook IS NULL OR teams_webhook LIKE 'https://%'),
  last_digest_on date,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE notification_prefs ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON notification_prefs USING (tenant_id = app_tenant_id() AND user_id = app_user_id())
  WITH CHECK (tenant_id = app_tenant_id() AND user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE ON notification_prefs TO verity_app;

-- A moment for the owner of a deal. Used by the triggers below and by the app (as definer, so a buyer's link can
-- raise one without anyone signed in).
CREATE OR REPLACE FUNCTION raise_moment(p_tenant uuid, p_deal uuid, p_kind text, p_title text, p_detail text, p_link text, p_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE owner uuid;
BEGIN
  SELECT owner_id INTO owner FROM deals WHERE id = p_deal AND tenant_id = p_tenant;
  IF owner IS NULL THEN RETURN; END IF;
  INSERT INTO moments (tenant_id, user_id, kind, deal_id, title, detail, link, created_at)
    VALUES (p_tenant, owner, p_kind, p_deal, left(p_title, 300), left(p_detail, 1000), p_link, coalesce(p_at, now()));
END $$;
REVOKE ALL ON FUNCTION raise_moment(uuid, uuid, text, text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION raise_moment(uuid, uuid, text, text, text, text, timestamptz) TO verity_app;

-- What a buyer does on a proposal link, in words. Only what's worth interrupting a rep for: a first open, the value
-- page (at most every six hours per person), a question and a forward.
CREATE OR REPLACE FUNCTION moment_from_proposal_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; p record; who text; via text;
BEGIN
  SELECT rc.name, rc.title, s.name AS shared_by INTO r FROM proposal_recipients rc LEFT JOIN proposal_recipients s ON s.id = rc.shared_by WHERE rc.id = NEW.recipient_id;
  SELECT pr.id, pr.deal_id, v.account_name INTO p FROM proposal_versions v JOIN proposals pr ON pr.id = v.proposal_id WHERE v.id = NEW.version_id;
  IF p.deal_id IS NULL THEN RETURN NEW; END IF;
  who := r.name || coalesce(' (' || r.title || ')', '');
  IF NEW.kind = 'open' THEN
    IF EXISTS (SELECT 1 FROM proposal_events WHERE recipient_id = NEW.recipient_id AND kind = 'open' AND id <> NEW.id) THEN RETURN NEW; END IF;
    via := CASE WHEN r.shared_by IS NOT NULL THEN ', forwarded by ' || r.shared_by ELSE '' END;
    PERFORM raise_moment(NEW.tenant_id, p.deal_id, 'opened', who || ' opened the ' || coalesce(p.account_name, 'proposal') || ' proposal' || via,
      NULL, '/proposals/' || p.id, NEW.at);
  ELSIF NEW.kind = 'section' AND NEW.section = 'value' THEN
    IF EXISTS (SELECT 1 FROM moments m WHERE m.deal_id = p.deal_id AND m.kind = 'reading_value' AND m.title LIKE r.name || '%'
               AND m.created_at > NEW.at - interval '6 hours' AND m.created_at <= NEW.at) THEN RETURN NEW; END IF;
    PERFORM raise_moment(NEW.tenant_id, p.deal_id, 'reading_value', who || ' is reading the value page of the ' || coalesce(p.account_name, '') || ' proposal',
      (SELECT 'Read ' || count(*) || ' time' || CASE WHEN count(*) = 1 THEN '' ELSE 's' END || ' so far.' FROM proposal_events
        WHERE recipient_id = NEW.recipient_id AND kind = 'section' AND section = 'value'), '/proposals/' || p.id, NEW.at);
  ELSIF NEW.kind = 'question' THEN
    PERFORM raise_moment(NEW.tenant_id, p.deal_id, 'question', who || ' asked a question on the ' || coalesce(p.account_name, '') || ' proposal',
      NEW.note, '/proposals/' || p.id, NEW.at);
  ELSIF NEW.kind = 'share' THEN
    PERFORM raise_moment(NEW.tenant_id, p.deal_id, 'forwarded', who || ' forwarded the ' || coalesce(p.account_name, '') || ' proposal to ' || coalesce(NEW.note, 'a colleague'),
      NULL, '/proposals/' || p.id, NEW.at);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER proposal_event_moment AFTER INSERT ON proposal_events FOR EACH ROW EXECUTE FUNCTION moment_from_proposal_event();

-- When the buyer's words contradict what we had, the rep hears about it straight away.
CREATE OR REPLACE FUNCTION moment_from_evidence() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'contradicted' THEN
    PERFORM raise_moment(NEW.tenant_id, NEW.deal_id, 'contradiction',
      'Contradiction on ' || (SELECT name FROM deals WHERE id = NEW.deal_id) || coalesce(': ' || NEW.speaker || ' said otherwise', ''),
      coalesce('"' || NEW.quote || '"', NEW.summary), '/deals/' || NEW.deal_id, NEW.occurred_at);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER evidence_moment AFTER INSERT ON evidence FOR EACH ROW EXECUTE FUNCTION moment_from_evidence();

-- For the background sender, across customers: fresh moments for people with a channel turned on.
CREATE OR REPLACE FUNCTION due_moments(p_since timestamptz)
RETURNS TABLE (id uuid, tenant_id uuid, user_id uuid, kind text, title text, detail text, link text, created_at timestamptz,
               email text, email_on boolean, slack_webhook text, teams_webhook text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.id, m.tenant_id, m.user_id, m.kind, m.title, m.detail, m.link, m.created_at, u.email, n.email, n.slack_webhook, n.teams_webhook
  FROM moments m JOIN users u ON u.id = m.user_id AND u.active JOIN notification_prefs n ON n.user_id = m.user_id
  WHERE m.delivered_at IS NULL AND m.created_at >= p_since AND n.live
    AND (n.email OR n.slack_webhook IS NOT NULL OR n.teams_webhook IS NOT NULL)
  ORDER BY m.created_at LIMIT 200
$$;
-- Marks moments handled: the ones just sent, and any older than the window (so a backlog is never sent late).
CREATE OR REPLACE FUNCTION mark_moments_delivered(p_ids uuid[], p_before timestamptz)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE moments SET delivered_at = now() WHERE delivered_at IS NULL AND (id = ANY(p_ids) OR created_at < p_before)
$$;
-- People whose digest hour has come in their own time zone and who haven't had today's digest.
CREATE OR REPLACE FUNCTION due_digests(p_now timestamptz)
RETURNS TABLE (tenant_id uuid, user_id uuid, local_day date, time_zone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT n.tenant_id, n.user_id, (p_now AT TIME ZONE n.time_zone)::date, n.time_zone
  FROM notification_prefs n JOIN users u ON u.id = n.user_id AND u.active
  WHERE n.digest AND (n.email OR n.slack_webhook IS NOT NULL OR n.teams_webhook IS NOT NULL)
    AND extract(hour FROM p_now AT TIME ZONE n.time_zone) >= n.digest_hour
    AND (n.last_digest_on IS NULL OR n.last_digest_on < (p_now AT TIME ZONE n.time_zone)::date)
$$;
REVOKE ALL ON FUNCTION due_moments(timestamptz), mark_moments_delivered(uuid[], timestamptz), due_digests(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_moments(timestamptz), mark_moments_delivered(uuid[], timestamptz), due_digests(timestamptz) TO verity_app;
