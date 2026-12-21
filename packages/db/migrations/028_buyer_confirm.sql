-- Buyer Confirm: the rep sends "here's what we heard" to the buyer on a no-login link. The buyer confirms each
-- line or corrects it in their own words, and every answer becomes buyer evidence with its provenance: who said it,
-- on which link, when. A confirmation verifies the rep's version; a correction records the buyer's version instead.

ALTER TABLE evidence DROP CONSTRAINT evidence_created_by_check;
ALTER TABLE evidence ADD CONSTRAINT evidence_created_by_check CHECK (created_by IN ('ai', 'user', 'sync', 'buyer'));

CREATE TABLE confirm_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  buyer_name text NOT NULL CHECK (length(buyer_name) BETWEEN 1 AND 120),
  buyer_title text CHECK (length(buyer_title) <= 120),
  buyer_email text CHECK (length(buyer_email) <= 200),
  intro text CHECK (length(intro) <= 1000),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days',
  opened_at timestamptz,
  completed_at timestamptz,
  buyer_note text CHECK (length(buyer_note) <= 2000)
);
CREATE INDEX ON confirm_requests (tenant_id, deal_id, created_at DESC);

CREATE TABLE confirm_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  request_id uuid NOT NULL REFERENCES confirm_requests(id) ON DELETE CASCADE,
  position int NOT NULL,
  question_key text NOT NULL,
  statement text NOT NULL CHECK (length(statement) BETWEEN 3 AND 500),
  answer text CHECK (answer IN ('confirmed', 'corrected')),
  correction text CHECK (length(correction) <= 1000),
  evidence_id uuid REFERENCES evidence(id) ON DELETE SET NULL,      -- the buyer evidence the answer became
  answered_at timestamptz,
  UNIQUE (request_id, position)
);

ALTER TABLE confirm_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE confirm_items ENABLE ROW LEVEL SECURITY;
-- Whoever can see the deal sees its confirm requests; only the deal's owner sends them.
CREATE POLICY visible ON confirm_requests FOR SELECT USING (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
CREATE POLICY owner_send ON confirm_requests FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND created_by = app_user_id() AND deal_id IN (SELECT id FROM deals WHERE owner_id = app_user_id()));
CREATE POLICY visible ON confirm_items FOR SELECT USING (tenant_id = app_tenant_id() AND request_id IN (SELECT id FROM confirm_requests));
CREATE POLICY owner_send ON confirm_items FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND request_id IN (SELECT id FROM confirm_requests WHERE created_by = app_user_id()));
CREATE POLICY owner_withdraw ON confirm_requests FOR UPDATE USING (tenant_id = app_tenant_id() AND created_by = app_user_id());
GRANT SELECT, INSERT ON confirm_requests, confirm_items TO verity_app;
GRANT UPDATE (expires_at) ON confirm_requests TO verity_app;   -- the rep can withdraw a link

-- The buyer's page. The token is the key and reaches only its own request.
CREATE OR REPLACE FUNCTION confirm_for_token(p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'buyer', jsonb_build_object('name', r.buyer_name, 'title', r.buyer_title),
    'rep', jsonb_build_object('name', u.name),
    'company', coalesce(b.company_name, t.name), 'logo', b.logo, 'color', coalesce(b.main_color, '#0F2A4A'),
    'accountName', a.name, 'intro', r.intro, 'expired', r.expires_at <= now(), 'completedAt', r.completed_at,
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'questionKey', i.question_key, 'statement', i.statement,
                'answer', i.answer, 'correction', i.correction) ORDER BY i.position), '[]'::jsonb) FROM confirm_items i WHERE i.request_id = r.id))
  FROM confirm_requests r JOIN deals d ON d.id = r.deal_id JOIN users u ON u.id = r.created_by JOIN tenants t ON t.id = r.tenant_id
  LEFT JOIN accounts a ON a.id = d.account_id LEFT JOIN tenant_branding b ON b.tenant_id = r.tenant_id
  WHERE r.token = p_token AND length(p_token) = 64;
$$;

CREATE OR REPLACE FUNCTION confirm_opened(p_token text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE confirm_requests SET opened_at = now() WHERE token = p_token AND length(p_token) = 64 AND opened_at IS NULL AND expires_at > now();
$$;

-- The buyer's answers, all at once. Each answer becomes buyer-verified evidence in the buyer's own words, and the
-- rep gets one moment. An item already answered keeps its first answer, so a replayed request changes nothing.
-- p_answers: [{"id": uuid, "answer": "confirmed" | "corrected", "correction": text}]
CREATE OR REPLACE FUNCTION confirm_answer(p_token text, p_answers jsonb, p_note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r confirm_requests; i confirm_items; x jsonb; ev uuid; who text; n_ok int := 0; n_fix int := 0; total int; left_open int;
BEGIN
  SELECT * INTO r FROM confirm_requests WHERE token = p_token AND length(p_token) = 64;
  IF NOT FOUND OR r.expires_at <= now() THEN RETURN NULL; END IF;
  IF jsonb_typeof(p_answers) <> 'array' OR jsonb_array_length(p_answers) > 20 THEN RETURN NULL; END IF;
  who := r.buyer_name || coalesce(' (' || r.buyer_title || ')', '');
  FOR x IN SELECT * FROM jsonb_array_elements(p_answers) LOOP
    SELECT * INTO i FROM confirm_items WHERE id = (x->>'id')::uuid AND request_id = r.id AND answer IS NULL;
    CONTINUE WHEN NOT FOUND;
    IF x->>'answer' = 'confirmed' THEN
      INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
        VALUES (r.tenant_id, r.deal_id, i.question_key, 'verified', 'buyer_action', 'confirm:' || i.id || ':confirmed', who, i.statement,
                'Confirmed by the buyer on a Buyer Confirm link', now(), 'buyer') RETURNING id INTO ev;
      UPDATE confirm_items SET answer = 'confirmed', evidence_id = ev, answered_at = now() WHERE id = i.id;
      n_ok := n_ok + 1;
    ELSIF x->>'answer' = 'corrected' AND length(trim(coalesce(x->>'correction', ''))) >= 2 THEN
      INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
        VALUES (r.tenant_id, r.deal_id, i.question_key, 'verified', 'buyer_action', 'confirm:' || i.id || ':corrected', who,
                left(trim(x->>'correction'), 1000), left('Corrected by the buyer. We had: ' || i.statement, 1000), now(), 'buyer') RETURNING id INTO ev;
      UPDATE confirm_items SET answer = 'corrected', correction = left(trim(x->>'correction'), 1000), evidence_id = ev, answered_at = now() WHERE id = i.id;
      n_fix := n_fix + 1;
    END IF;
  END LOOP;
  IF coalesce(trim(p_note), '') <> '' AND r.buyer_note IS NULL THEN
    UPDATE confirm_requests SET buyer_note = left(trim(p_note), 2000) WHERE id = r.id;
  END IF;
  SELECT count(*), count(*) FILTER (WHERE answer IS NULL) INTO total, left_open FROM confirm_items WHERE request_id = r.id;
  IF left_open = 0 AND r.completed_at IS NULL THEN UPDATE confirm_requests SET completed_at = now() WHERE id = r.id; END IF;
  IF n_ok + n_fix > 0 THEN
    PERFORM raise_moment(r.tenant_id, r.deal_id, CASE WHEN n_fix > 0 THEN 'corrected' ELSE 'confirmed' END,
      CASE WHEN n_fix = 0 THEN who || ' confirmed ' || n_ok || ' of ' || total || ' things you heard'
           ELSE who || ' corrected ' || n_fix || ' and confirmed ' || n_ok || ' of ' || total || ' things you heard' END,
      nullif(trim(coalesce(p_note, '')), ''), '/deals/' || r.deal_id, now());
  END IF;
  RETURN jsonb_build_object('ok', true, 'confirmed', n_ok, 'corrected', n_fix, 'open', left_open);
END $$;
REVOKE ALL ON FUNCTION confirm_for_token(text), confirm_opened(text), confirm_answer(text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION confirm_for_token(text), confirm_opened(text), confirm_answer(text, jsonb, text) TO verity_app;
