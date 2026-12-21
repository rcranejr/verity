-- Team momentum feed: buyer confirmations and wins across the caller's team, so momentum is visible
-- and contagious. A rep's team is the people who share their manager; a leader's team is everyone they
-- can see. Reps can't read peers' deals, so for a peer's deal only the rep, the question the buyer
-- confirmed and the deal size come back: no deal or account name, no quote.
CREATE OR REPLACE FUNCTION team_momentum(since timestamptz, until timestamptz)
RETURNS TABLE (kind text, user_id uuid, rep_name text, deal_id uuid, deal_name text, account_name text,
               amount numeric, question_key text, at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH me AS (
    SELECT id, role, manager_id FROM users WHERE id = app_user_id() AND tenant_id = app_tenant_id()
  ), team AS (
    SELECT u.id, u.name FROM users u, me
    WHERE u.tenant_id = app_tenant_id() AND u.active AND NOT u.is_system
      AND CASE WHEN me.role IN ('rep', 'se', 'csm')
               THEN u.id = me.id OR (me.manager_id IS NOT NULL AND u.manager_id = me.manager_id AND u.role IN ('rep', 'se', 'csm'))
               ELSE u.id IN (SELECT app_visible_user_ids()) END
  ), visible AS (
    SELECT app_visible_user_ids() AS id
  ), events AS (
    -- A buyer confirmed something in their own words (typed notes don't count, same as the truth streak).
    SELECT 'confirmed'::text AS kind, d.owner_id, d.id AS deal_id, d.amount, e.question_key, e.occurred_at AS at
    FROM evidence e JOIN deals d ON d.id = e.deal_id
    WHERE e.tenant_id = app_tenant_id() AND e.status = 'verified' AND e.created_by <> 'user'
      AND e.occurred_at > since AND e.occurred_at <= until
    UNION ALL
    -- A deal won: when it entered its final stage, or its close date if that is earlier
    -- (deals imported already won keep the day they really closed, not the day they were synced).
    SELECT 'won', d.owner_id, d.id, d.amount, NULL, w.at
    FROM deals d JOIN LATERAL (SELECT max(entered_at) AS at FROM deal_stage_history WHERE deal_id = d.id) h ON true
    CROSS JOIN LATERAL (SELECT LEAST(h.at, (d.close_date + time '12:00') AT TIME ZONE 'UTC') AS at) w
    WHERE d.tenant_id = app_tenant_id() AND d.is_closed AND d.is_won AND w.at > since AND w.at <= until
  )
  SELECT ev.kind, t.id, t.name, CASE WHEN own THEN ev.deal_id END, CASE WHEN own THEN d.name END,
         CASE WHEN own THEN a.name END, ev.amount, ev.question_key, ev.at
  FROM events ev JOIN team t ON t.id = ev.owner_id
  JOIN deals d ON d.id = ev.deal_id LEFT JOIN accounts a ON a.id = d.account_id
  CROSS JOIN LATERAL (SELECT ev.owner_id IN (SELECT id FROM visible) AS own) v
  ORDER BY ev.at DESC
$$;
GRANT EXECUTE ON FUNCTION team_momentum(timestamptz, timestamptz) TO verity_app;
