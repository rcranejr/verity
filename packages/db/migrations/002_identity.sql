-- Links each customer to its organization at the SSO provider, and resolves a signed-in identity to a Verity user.
ALTER TABLE tenants ADD COLUMN sso_org_id text UNIQUE;

-- Runs before any tenant context exists, so it is SECURITY DEFINER and returns only the two IDs.
CREATE OR REPLACE FUNCTION resolve_identity(p_org text, p_subject text)
RETURNS TABLE (tenant_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, u.id FROM tenants t JOIN users u ON u.tenant_id = t.id
  WHERE t.sso_org_id = p_org AND u.sso_subject = p_subject AND u.active
$$;
REVOKE ALL ON FUNCTION resolve_identity(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_identity(text, text) TO verity_app;
