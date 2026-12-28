-- Promises: one plain sentence, one owner, one date, kept or not. They run both ways: a rep, a manager or the buyer.
-- The ones about the buyer's side of the work show on the buyer's page, where the buyer can mark their own as done.
CREATE TABLE promises (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid REFERENCES deals(id) ON DELETE CASCADE,
  owner_id uuid REFERENCES users(id) ON DELETE CASCADE,            -- who promised, on our side
  buyer_name text CHECK (length(buyer_name) BETWEEN 1 AND 120),    -- who promised, on theirs
  with_id uuid REFERENCES users(id) ON DELETE SET NULL,            -- who it was promised to, on our side (a manager's promise to a rep)
  text text NOT NULL CHECK (length(text) BETWEEN 3 AND 300),
  due date NOT NULL,
  first_due date NOT NULL,                                         -- the date first promised, so a moved date shows
  on_page boolean NOT NULL DEFAULT false,
  kept_at timestamptz,
  kept_by text CHECK (kept_by IN ('us', 'buyer')),
  dropped_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((owner_id IS NULL) <> (buyer_name IS NULL)),
  CHECK (buyer_name IS NULL OR deal_id IS NOT NULL)
);
CREATE INDEX ON promises (tenant_id, deal_id);
CREATE INDEX ON promises (tenant_id, owner_id, due);
ALTER TABLE promises ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible ON promises FOR SELECT USING (tenant_id = app_tenant_id() AND (
  deal_id IN (SELECT id FROM deals) OR owner_id = app_user_id() OR with_id = app_user_id() OR created_by = app_user_id() OR owner_id IN (SELECT app_visible_user_ids())));
CREATE POLICY own_write ON promises FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND created_by = app_user_id()
  AND (deal_id IS NULL OR deal_id IN (SELECT id FROM deals)) AND (owner_id IS NULL OR owner_id = app_user_id() OR owner_id IN (SELECT app_visible_user_ids())));
-- Changed by whoever made it, whoever wrote it down, or the deal's owner.
CREATE POLICY own_update ON promises FOR UPDATE USING (tenant_id = app_tenant_id() AND (
  owner_id = app_user_id() OR created_by = app_user_id() OR deal_id IN (SELECT id FROM deals WHERE owner_id = app_user_id())));
GRANT SELECT, INSERT, UPDATE (due, on_page, kept_at, kept_by, dropped_at) ON promises TO verity_app;

-- The promises both sides see on the buyer's page: open ones, and what was done in the last two weeks.
CREATE FUNCTION confirm_promises(p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'text', p.text, 'due', p.due, 'who', coalesce(p.buyer_name, u.name), 'kept', p.kept_at IS NOT NULL,
      'side', CASE WHEN p.buyer_name IS NULL THEN 'seller' ELSE 'buyer' END, 'yours', lower(p.buyer_name) = lower(r.buyer_name)) ORDER BY p.due, p.created_at), '[]'::jsonb)
  FROM confirm_requests r JOIN promises p ON p.deal_id = r.deal_id AND p.tenant_id = r.tenant_id LEFT JOIN users u ON u.id = p.owner_id
  WHERE r.token = p_token AND length(p_token) = 64 AND r.expires_at > now() AND p.on_page AND p.dropped_at IS NULL AND (p.kept_at IS NULL OR p.kept_at > now() - interval '14 days');
$$;

-- The buyer marks their own promise done, or gives it a new date. Only from their own mailbox.
CREATE FUNCTION confirm_promise(p_token text, p_key text, p_id uuid, p_due date) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r confirm_requests; p promises;
BEGIN
  SELECT * INTO r FROM confirm_requests WHERE token = p_token AND length(p_token) = 64 AND mail_key = p_key AND buyer_email IS NOT NULL AND expires_at > now();
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE promises SET kept_at = CASE WHEN p_due IS NULL THEN now() END, kept_by = CASE WHEN p_due IS NULL THEN 'buyer' END, due = coalesce(p_due, due)
    WHERE id = p_id AND deal_id = r.deal_id AND tenant_id = r.tenant_id AND on_page AND kept_at IS NULL AND dropped_at IS NULL AND lower(buyer_name) = lower(r.buyer_name) RETURNING * INTO p;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM raise_moment(r.tenant_id, r.deal_id, 'answered', r.buyer_name || CASE WHEN p_due IS NULL THEN ' did what they promised' ELSE ' moved a date' END,
    p.text || CASE WHEN p_due IS NULL THEN '' ELSE '. Now ' || to_char(p_due, 'FMMon FMDD') END, '/deals/' || r.deal_id, now());
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION confirm_promises(text), confirm_promise(text, text, uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION confirm_promises(text), confirm_promise(text, text, uuid, date) TO verity_app;
