-- The buyer's page becomes "What we agreed": what they already agreed to, what's waiting on them, and a question or two
-- they can answer in their own words. They can pass it to a colleague, who answers for themselves from their own mailbox.

ALTER TABLE confirm_items
  ADD COLUMN kind text NOT NULL DEFAULT 'claim' CHECK (kind IN ('claim', 'agreed', 'question')),
  ADD COLUMN agreed_by text CHECK (length(agreed_by) <= 120);       -- who had already agreed, when a colleague passed it on
ALTER TABLE confirm_requests
  ADD COLUMN passed_by uuid REFERENCES confirm_requests(id) ON DELETE CASCADE,
  ADD COLUMN opens int NOT NULL DEFAULT 0,                          -- visits from the buyer's own mailbox, not whoever holds the link
  ADD COLUMN last_seen_at timestamptz;
CREATE INDEX ON confirm_requests (passed_by) WHERE passed_by IS NOT NULL;

CREATE OR REPLACE FUNCTION confirm_for_token(p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'buyer', jsonb_build_object('name', r.buyer_name, 'title', r.buyer_title),
    'rep', jsonb_build_object('name', u.name),
    'company', coalesce(b.company_name, t.name), 'logo', b.logo, 'color', coalesce(b.main_color, '#0F2A4A'),
    'accountName', a.name, 'intro', r.intro, 'expired', r.expires_at <= now(), 'completedAt', r.completed_at,
    'sentTo', mask_email(r.buyer_email),
    'passedBy', (SELECT p.buyer_name FROM confirm_requests p WHERE p.id = r.passed_by),
    'passedTo', (SELECT coalesce(jsonb_agg(c.buyer_name ORDER BY c.created_at), '[]'::jsonb) FROM confirm_requests c WHERE c.passed_by = r.id AND c.emailed_at IS NOT NULL),
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'questionKey', i.question_key, 'statement', i.statement, 'kind', i.kind, 'agreedBy', i.agreed_by,
                'answer', i.answer, 'correction', i.correction) ORDER BY i.position), '[]'::jsonb) FROM confirm_items i WHERE i.request_id = r.id))
  FROM confirm_requests r JOIN deals d ON d.id = r.deal_id JOIN users u ON u.id = r.created_by JOIN tenants t ON t.id = r.tenant_id
  LEFT JOIN accounts a ON a.id = d.account_id LEFT JOIN tenant_branding b ON b.tenant_id = r.tenant_id
  WHERE r.token = p_token AND length(p_token) = 64;
$$;

-- A visit that came from the buyer's mailbox. One visit is counted at most every half hour.
CREATE FUNCTION confirm_seen(p_token text, p_key text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE confirm_requests SET opens = opens + 1, last_seen_at = now()
  WHERE token = p_token AND length(p_token) = 64 AND mail_key = p_key AND expires_at > now()
    AND (last_seen_at IS NULL OR last_seen_at < now() - interval '30 minutes');
$$;

-- The buyer passes the page to a colleague at the same company. Only from their own mailbox, and at most five times.
-- What the first person said goes along as already agreed by them; the colleague confirms or corrects it for themselves.
CREATE FUNCTION confirm_pass(p_token text, p_key text, p_name text, p_title text, p_email text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r confirm_requests; n confirm_requests; site text; dom text; company text; rep users;
BEGIN
  SELECT * INTO r FROM confirm_requests WHERE token = p_token AND length(p_token) = 64 FOR UPDATE;
  IF NOT FOUND OR r.expires_at <= now() THEN RETURN NULL; END IF;
  IF r.buyer_email IS NULL OR p_key IS NULL OR p_key <> r.mail_key THEN RETURN jsonb_build_object('problem', 'not_checked'); END IF;
  dom := lower(split_part(p_email, '@', 2));
  SELECT lower(a.website) INTO site FROM deals d JOIN accounts a ON a.id = d.account_id WHERE d.id = r.deal_id;
  IF dom <> lower(split_part(r.buyer_email, '@', 2)) AND NOT (coalesce(site, '') <> '' AND (dom = site OR right(dom, length(site) + 1) = '.' || site))
    THEN RETURN jsonb_build_object('problem', 'other_company'); END IF;
  IF lower(p_email) = lower(r.buyer_email) THEN RETURN jsonb_build_object('problem', 'same_person'); END IF;
  IF EXISTS (SELECT 1 FROM confirm_requests c WHERE c.passed_by = r.id AND lower(c.buyer_email) = lower(p_email) AND c.emailed_at IS NOT NULL)
    THEN RETURN jsonb_build_object('problem', 'already_sent'); END IF;
  IF (SELECT count(*) FROM confirm_requests c WHERE c.passed_by = r.id) >= 5 THEN RETURN jsonb_build_object('problem', 'too_many'); END IF;
  INSERT INTO confirm_requests (tenant_id, deal_id, buyer_name, buyer_title, buyer_email, created_by, passed_by)
    VALUES (r.tenant_id, r.deal_id, left(p_name, 120), nullif(left(p_title, 120), ''), p_email, r.created_by, r.id) RETURNING * INTO n;
  INSERT INTO confirm_items (tenant_id, request_id, position, question_key, statement, ask_id, kind, agreed_by)
    SELECT i.tenant_id, n.id, i.position, i.question_key, left(CASE WHEN i.answer = 'corrected' THEN i.correction ELSE i.statement END, 500), i.ask_id,
      CASE WHEN i.kind = 'question' AND i.answer IS NULL THEN 'question' ELSE 'claim' END,
      CASE WHEN i.answer IS NOT NULL THEN r.buyer_name ELSE i.agreed_by END
    FROM confirm_items i WHERE i.request_id = r.id AND length(CASE WHEN i.answer = 'corrected' THEN i.correction ELSE i.statement END) >= 3;
  SELECT coalesce(b.company_name, t.name) INTO company FROM tenants t LEFT JOIN tenant_branding b ON b.tenant_id = t.id WHERE t.id = r.tenant_id;
  SELECT * INTO rep FROM users WHERE id = r.created_by;
  RETURN jsonb_build_object('token', n.token, 'key', n.mail_key, 'from', r.buyer_name, 'company', company, 'rep', rep.name, 'repEmail', rep.email);
END $$;

-- Whether the colleague's email went out. If it didn't, nothing was passed on.
CREATE FUNCTION confirm_passed(p_token text, p_key text, p_sent boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n confirm_requests; r confirm_requests;
BEGIN
  SELECT * INTO n FROM confirm_requests WHERE token = p_token AND mail_key = p_key AND passed_by IS NOT NULL AND emailed_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT p_sent THEN DELETE FROM confirm_requests WHERE id = n.id; RETURN; END IF;
  UPDATE confirm_requests SET emailed_at = now() WHERE id = n.id;
  SELECT * INTO r FROM confirm_requests WHERE id = n.passed_by;
  PERFORM raise_moment(n.tenant_id, n.deal_id, 'forwarded', r.buyer_name || ' passed what you agreed to ' || n.buyer_name || coalesce(' (' || n.buyer_title || ')', ''),
    'They will answer for themselves.', '/deals/' || n.deal_id, now());
END $$;

-- As in 034, with the two new kinds of line. A question is answered in the buyer's own words, and a line they had
-- already agreed to doesn't hold the page open.
CREATE OR REPLACE FUNCTION confirm_answer(p_token text, p_answers jsonb, p_note text, p_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r confirm_requests; i confirm_items; k account_asks; x jsonb; ev uuid; who text; words text; fixed boolean; checked boolean; said text;
  n_ok int := 0; n_fix int := 0; n_new int := 0; total int; left_open int;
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
    CONTINUE WHEN i.kind = 'question' AND NOT fixed;      -- a question has nothing to say yes to
    IF fixed THEN words := left(trim(coalesce(x->>'correction', '')), 1000); CONTINUE WHEN length(words) < 2;
    ELSIF x->>'answer' = 'confirmed' THEN words := i.statement;
    ELSE CONTINUE;
    END IF;
    said := CASE WHEN i.kind = 'question' THEN left('Answered by the buyer. We asked: ' || i.statement, 1000)
                 WHEN fixed THEN left('Corrected by the buyer. We had: ' || i.statement, 1000) ELSE 'Confirmed by the buyer through Buyer Confirm' END;
    ev := NULL;
    IF i.question_key IS NOT NULL AND checked THEN
      INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
        VALUES (r.tenant_id, r.deal_id, i.question_key, 'verified', 'buyer_action',
                'confirm:' || i.id || CASE WHEN i.kind = 'question' THEN ':answered' WHEN fixed THEN ':corrected' ELSE ':confirmed' END,
                who, words, said, now(), 'buyer') RETURNING id INTO ev;
    ELSIF i.question_key IS NOT NULL THEN
      INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, summary, occurred_at, created_by)
        VALUES (r.tenant_id, r.deal_id, i.question_key, 'claimed', 'rep_entry', 'confirm:' || i.id || ':unchecked', words, now(), 'user') RETURNING id INTO ev;
    END IF;
    UPDATE confirm_items SET answer = CASE WHEN fixed THEN 'corrected' ELSE 'confirmed' END, correction = CASE WHEN fixed THEN words END,
      evidence_id = ev, answered_at = now() WHERE id = i.id;
    IF i.kind = 'question' THEN n_new := n_new + 1; ELSIF fixed THEN n_fix := n_fix + 1; ELSE n_ok := n_ok + 1; END IF;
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
  IF checked AND n_ok + n_fix + n_new > 0 THEN UPDATE confirm_requests SET checked_at = coalesce(checked_at, now()) WHERE id = r.id; END IF;
  SELECT count(*), count(*) FILTER (WHERE answer IS NULL) INTO total, left_open FROM confirm_items WHERE request_id = r.id AND (kind <> 'agreed' OR answer IS NOT NULL);
  IF left_open = 0 AND r.completed_at IS NULL THEN UPDATE confirm_requests SET completed_at = now() WHERE id = r.id; END IF;
  IF n_ok + n_fix + n_new > 0 THEN
    PERFORM raise_moment(r.tenant_id, r.deal_id, CASE WHEN NOT checked THEN 'answered' WHEN n_fix > 0 THEN 'corrected' ELSE 'confirmed' END,
      CASE WHEN NOT checked THEN n_ok + n_fix + n_new || ' of ' || total || ' things answered on the link for ' || who || ', still to confirm'
           WHEN n_ok + n_fix = 0 THEN who || ' answered ' || n_new || CASE WHEN n_new = 1 THEN ' question' ELSE ' questions' END
           WHEN n_fix = 0 THEN who || ' confirmed ' || n_ok || ' of ' || total || ' things you heard'
           ELSE who || ' corrected ' || n_fix || ' and confirmed ' || n_ok || ' of ' || total || ' things you heard' END,
      nullif(trim(coalesce(p_note, '')), ''), '/deals/' || r.deal_id, now());
  END IF;
  RETURN jsonb_build_object('ok', true, 'confirmed', n_ok, 'corrected', n_fix, 'answered', n_new, 'open', left_open, 'checked', checked);
END $$;
REVOKE ALL ON FUNCTION confirm_seen(text, text), confirm_pass(text, text, text, text, text), confirm_passed(text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION confirm_seen(text, text), confirm_pass(text, text, text, text, text), confirm_passed(text, text, boolean) TO verity_app;
