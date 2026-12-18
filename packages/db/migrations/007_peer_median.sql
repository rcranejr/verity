-- A rep's Volume compares their open deal count with their peers'. Reps can't see peers' deals,
-- so this returns only the median count: no names, deals or amounts.
CREATE OR REPLACE FUNCTION app_peer_median_open_deals(q_start date, q_end date) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH me AS (
    SELECT manager_id FROM users WHERE id = app_user_id() AND tenant_id = app_tenant_id()
  ), peers AS (
    SELECT u.id FROM users u, me
    WHERE u.tenant_id = app_tenant_id() AND u.active AND NOT u.is_system AND u.role = 'rep'
      AND (u.manager_id = me.manager_id OR u.id = app_user_id())
  ), counts AS (
    SELECT p.id, count(d.id) AS n FROM peers p
    LEFT JOIN deals d ON d.owner_id = p.id AND d.tenant_id = app_tenant_id() AND NOT d.is_closed
      AND d.close_date >= q_start AND d.close_date < q_end
    GROUP BY p.id
  )
  SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY n)::numeric FROM counts
$$;
GRANT EXECUTE ON FUNCTION app_peer_median_open_deals(date, date) TO verity_app;
