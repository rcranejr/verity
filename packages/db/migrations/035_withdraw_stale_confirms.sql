-- When a leader corrects an account's website, open Buyer Confirm links sent to an address that isn't there must stop
-- counting, on every deal of the account, including deals the leader can't see. It can only ever withdraw a link that
-- no longer matches the account's own website.
CREATE FUNCTION withdraw_stale_confirms(p_account uuid) RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  WITH gone AS (
    UPDATE confirm_requests r SET expires_at = now()
    FROM deals d JOIN accounts a ON a.id = d.account_id
    WHERE d.id = r.deal_id AND a.id = p_account AND a.tenant_id = app_tenant_id() AND r.tenant_id = a.tenant_id
      AND app_user_role() IN ('manager', 'vp', 'cro', 'cco', 'revops', 'admin')
      AND coalesce(a.website, '') <> '' AND r.buyer_email IS NOT NULL AND r.completed_at IS NULL AND r.expires_at > now()
      AND lower(split_part(r.buyer_email, '@', 2)) <> a.website
      AND right(lower(split_part(r.buyer_email, '@', 2)), length(a.website) + 1) <> '.' || a.website
    RETURNING 1)
  SELECT count(*)::int FROM gone;
$$;
REVOKE ALL ON FUNCTION withdraw_stale_confirms(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION withdraw_stale_confirms(uuid) TO verity_app;
