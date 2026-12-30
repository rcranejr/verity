-- Today, Deals and a deal can be seen from our side (stages, calls, quota) or the buyer's. Each person's last choice follows them.
ALTER TABLE users ADD COLUMN side text NOT NULL DEFAULT 'ours' CHECK (side IN ('ours', 'buyer'));
CREATE FUNCTION set_side(p_value text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE users SET side = p_value WHERE id = app_user_id() AND tenant_id = app_tenant_id();
$$;
REVOKE ALL ON FUNCTION set_side(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_side(text) TO verity_app;
