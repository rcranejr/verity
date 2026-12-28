-- Everyone opens on Ask. A person who prefers menus can choose to open on Today instead, on every device.
ALTER TABLE users ADD COLUMN start_with text NOT NULL DEFAULT 'ask' CHECK (start_with IN ('ask', 'menu'));
CREATE FUNCTION set_start_with(p_value text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE users SET start_with = p_value WHERE id = app_user_id() AND tenant_id = app_tenant_id();
$$;
REVOKE ALL ON FUNCTION set_start_with(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_start_with(text) TO verity_app;
