-- What counts as the buyer's own words. A Buyer Confirm answer is "Confirmed" only when it came from the buyer's
-- mailbox: they opened the link Selverity emailed them, or typed the code sent there. Without that, whoever holds
-- the link could answer as the buyer, so the answer is saved "To confirm" like anything a rep types.

ALTER TABLE confirm_requests
  ADD COLUMN mail_key text NOT NULL DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  ADD COLUMN emailed_at timestamptz,        -- when Selverity emailed the link to the buyer
  ADD COLUMN checked_at timestamptz,        -- when an answer first came from the buyer's mailbox
  ADD COLUMN code_hash text,
  ADD COLUMN code_sent_at timestamptz,
  ADD COLUMN code_sends int NOT NULL DEFAULT 0,
  ADD COLUMN code_tries int NOT NULL DEFAULT 0;
GRANT UPDATE (emailed_at) ON confirm_requests TO verity_app;

-- An item can come from something the rep asked and typed the reply to. A question about the account
-- (a trait, something seen in public) has no buyer question on the deal.
ALTER TABLE confirm_items ADD COLUMN ask_id uuid REFERENCES account_asks(id) ON DELETE SET NULL;
ALTER TABLE confirm_items ALTER COLUMN question_key DROP NOT NULL;
ALTER TABLE confirm_items ADD CONSTRAINT confirm_items_about CHECK (question_key IS NOT NULL OR ask_id IS NOT NULL) NOT VALID;

ALTER TABLE moments DROP CONSTRAINT moments_kind_check;
ALTER TABLE moments ADD CONSTRAINT moments_kind_check
  CHECK (kind IN ('opened', 'reading_value', 'question', 'forwarded', 'contradiction', 'confirmed', 'corrected', 'evidence_won', 'answered'));

CREATE FUNCTION mask_email(p_email text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT left(p_email, 1) || '***@' || split_part(p_email, '@', 2) WHERE coalesce(p_email, '') <> '';
$$;

CREATE OR REPLACE FUNCTION confirm_for_token(p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'buyer', jsonb_build_object('name', r.buyer_name, 'title', r.buyer_title),
    'rep', jsonb_build_object('name', u.name),
    'company', coalesce(b.company_name, t.name), 'logo', b.logo, 'color', coalesce(b.main_color, '#0F2A4A'),
    'accountName', a.name, 'intro', r.intro, 'expired', r.expires_at <= now(), 'completedAt', r.completed_at,
    'sentTo', mask_email(r.buyer_email),
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'questionKey', i.question_key, 'statement', i.statement,
                'answer', i.answer, 'correction', i.correction) ORDER BY i.position), '[]'::jsonb) FROM confirm_items i WHERE i.request_id = r.id))
  FROM confirm_requests r JOIN deals d ON d.id = r.deal_id JOIN users u ON u.id = r.created_by JOIN tenants t ON t.id = r.tenant_id
  LEFT JOIN accounts a ON a.id = d.account_id LEFT JOIN tenant_branding b ON b.tenant_id = r.tenant_id
  WHERE r.token = p_token AND length(p_token) = 64;
$$;

-- A new code for the buyer's mailbox. At most five per link, one a minute; each works for 15 minutes and five tries.
-- Returns the address to send it to, or why not. The code itself is only ever kept as a hash.
CREATE FUNCTION confirm_code_new(p_token text, p_code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r confirm_requests; company text;
BEGIN
  SELECT * INTO r FROM confirm_requests WHERE token = p_token AND length(p_token) = 64 FOR UPDATE;
  IF NOT FOUND OR r.expires_at <= now() THEN RETURN NULL; END IF;
  IF r.buyer_email IS NULL THEN RETURN jsonb_build_object('problem', 'no_email'); END IF;
  IF r.code_sent_at > now() - interval '1 minute' THEN RETURN jsonb_build_object('problem', 'wait'); END IF;
  IF r.code_sends >= 5 THEN RETURN jsonb_build_object('problem', 'too_many'); END IF;
  UPDATE confirm_requests SET code_hash = encode(sha256(convert_to(p_token || p_code, 'UTF8')), 'hex'),
    code_sent_at = now(), code_sends = code_sends + 1, code_tries = 0 WHERE id = r.id;
  SELECT coalesce(b.company_name, t.name) INTO company FROM tenants t LEFT JOIN tenant_branding b ON b.tenant_id = t.id WHERE t.id = r.tenant_id;
  RETURN jsonb_build_object('email', r.buyer_email, 'company', company);
END $$;

-- The right code returns the same key the emailed link carries.
CREATE FUNCTION confirm_code_check(p_token text, p_code text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r confirm_requests;
BEGIN
  SELECT * INTO r FROM confirm_requests WHERE token = p_token AND length(p_token) = 64 FOR UPDATE;
  IF NOT FOUND OR r.expires_at <= now() OR r.code_hash IS NULL OR r.code_tries >= 5 OR r.code_sent_at < now() - interval '15 minutes' THEN RETURN NULL; END IF;
  IF r.code_hash <> encode(sha256(convert_to(p_token || p_code, 'UTF8')), 'hex') THEN
    UPDATE confirm_requests SET code_tries = code_tries + 1 WHERE id = r.id;
    RETURN NULL;
  END IF;
  UPDATE confirm_requests SET code_hash = NULL WHERE id = r.id;
  RETURN r.mail_key;
END $$;

DROP FUNCTION confirm_answer(text, jsonb, text);
-- As before, with p_key: the proof the answer came from the buyer's mailbox. With it, each answer is the buyer's own
-- words. Without it, the answer is kept as something still to confirm and never adds proof.
CREATE FUNCTION confirm_answer(p_token text, p_answers jsonb, p_note text, p_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r confirm_requests; i confirm_items; k account_asks; x jsonb; ev uuid; who text; words text; fixed boolean; checked boolean;
  n_ok int := 0; n_fix int := 0; total int; left_open int;
BEGIN
  SELECT * INTO r FROM confirm_requests WHERE token = p_token AND length(p_token) = 64 FOR UPDATE;
  IF NOT FOUND OR r.expires_at <= now() THEN RETURN NULL; END IF;
  IF jsonb_typeof(p_answers) <> 'array' OR jsonb_array_length(p_answers) > 20 THEN RETURN NULL; END IF;
  checked := r.buyer_email IS NOT NULL AND p_key IS NOT NULL AND p_key = r.mail_key;
  who := r.buyer_name || coalesce(' (' || r.buyer_title || ')', '');
  FOR x IN SELECT * FROM jsonb_array_elements(p_answers) LOOP
    SELECT * INTO i FROM confirm_items WHERE id = (x->>'id')::uuid AND request_id = r.id AND answer IS NULL;
    CONTINUE WHEN NOT FOUND;
    fixed := x->>'answer' = 'corrected';
    IF fixed THEN words := left(trim(coalesce(x->>'correction', '')), 1000); CONTINUE WHEN length(words) < 2;
    ELSIF x->>'answer' = 'confirmed' THEN words := i.statement;
    ELSE CONTINUE;
    END IF;
    ev := NULL;
    IF i.question_key IS NOT NULL AND checked THEN
      INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
        VALUES (r.tenant_id, r.deal_id, i.question_key, 'verified', 'buyer_action', 'confirm:' || i.id || CASE WHEN fixed THEN ':corrected' ELSE ':confirmed' END,
                who, words, CASE WHEN fixed THEN left('Corrected by the buyer. We had: ' || i.statement, 1000) ELSE 'Confirmed by the buyer on a Buyer Confirm link' END,
                now(), 'buyer') RETURNING id INTO ev;
    ELSIF i.question_key IS NOT NULL THEN
      INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, summary, occurred_at, created_by)
        VALUES (r.tenant_id, r.deal_id, i.question_key, 'claimed', 'rep_entry', 'confirm:' || i.id || ':unchecked', words, now(), 'user') RETURNING id INTO ev;
    END IF;
    UPDATE confirm_items SET answer = CASE WHEN fixed THEN 'corrected' ELSE 'confirmed' END, correction = CASE WHEN fixed THEN words END,
      evidence_id = ev, answered_at = now() WHERE id = i.id;
    IF fixed THEN n_fix := n_fix + 1; ELSE n_ok := n_ok + 1; END IF;
    -- The reply the rep typed is now the buyer's own.
    IF checked AND i.ask_id IS NOT NULL THEN
      UPDATE account_asks SET status = 'verified', verified_at = now(), answer_text = words, answer_from = r.buyer_name, evidence_id = coalesce(ev, evidence_id)
        WHERE id = i.ask_id AND tenant_id = r.tenant_id AND status <> 'verified' RETURNING * INTO k;
      IF k.move_key LIKE 'init:%' THEN
        UPDATE account_initiatives SET inside_quote = left(words, 500), inside_source = r.buyer_name || ' · ' || to_char(now(), 'Mon FMDD'),
          status = CASE WHEN status = 'risk' THEN 'risk_cleared' ELSE 'verified' END WHERE id::text = substr(k.move_key, 6) AND account_id = k.account_id;
      ELSIF k.move_key LIKE 'trait:%' THEN
        INSERT INTO account_trait_states (tenant_id, account_id, trait_id, state, note, set_by, set_at)
          SELECT r.tenant_id, k.account_id, t.id, 'confirmed', r.buyer_name || ': “' || left(words, 160) || '”', r.created_by, now()
          FROM vertical_traits t WHERE t.id::text = substr(k.move_key, 7) AND t.tenant_id = r.tenant_id
          ON CONFLICT (account_id, trait_id) DO UPDATE SET state = 'confirmed', note = EXCLUDED.note, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at;
      END IF;
    END IF;
  END LOOP;
  IF coalesce(trim(p_note), '') <> '' AND r.buyer_note IS NULL THEN
    UPDATE confirm_requests SET buyer_note = left(trim(p_note), 2000) WHERE id = r.id;
  END IF;
  IF checked AND n_ok + n_fix > 0 THEN UPDATE confirm_requests SET checked_at = coalesce(checked_at, now()) WHERE id = r.id; END IF;
  SELECT count(*), count(*) FILTER (WHERE answer IS NULL) INTO total, left_open FROM confirm_items WHERE request_id = r.id;
  IF left_open = 0 AND r.completed_at IS NULL THEN UPDATE confirm_requests SET completed_at = now() WHERE id = r.id; END IF;
  IF n_ok + n_fix > 0 THEN
    PERFORM raise_moment(r.tenant_id, r.deal_id, CASE WHEN NOT checked THEN 'answered' WHEN n_fix > 0 THEN 'corrected' ELSE 'confirmed' END,
      CASE WHEN NOT checked THEN n_ok + n_fix || ' of ' || total || ' things answered on the link for ' || who || ', still to confirm'
           WHEN n_fix = 0 THEN who || ' confirmed ' || n_ok || ' of ' || total || ' things you heard'
           ELSE who || ' corrected ' || n_fix || ' and confirmed ' || n_ok || ' of ' || total || ' things you heard' END,
      nullif(trim(coalesce(p_note, '')), ''), '/deals/' || r.deal_id, now());
  END IF;
  RETURN jsonb_build_object('ok', true, 'confirmed', n_ok, 'corrected', n_fix, 'open', left_open, 'checked', checked);
END $$;
REVOKE ALL ON FUNCTION confirm_code_new(text, text), confirm_code_check(text, text), confirm_answer(text, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION confirm_code_new(text, text), confirm_code_check(text, text), confirm_answer(text, jsonb, text, text) TO verity_app;

-- The demo company's website didn't match its people's addresses, which are now checked against it.
UPDATE accounts SET website = 'ridgeline.example' WHERE website = 'ridgeline-logistics.example';
