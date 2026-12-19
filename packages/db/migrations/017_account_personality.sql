-- Account personality: a taxonomy of verticals, shared vocabularies, the traits each vertical usually has,
-- the plays a customer runs when a trigger fires, how each account is classified, and what is different
-- at a given account. Also the asks a rep sends from the account plan, tracked until the buyer answers.
--
-- Modelled on SKOS (concepts with broader/narrower links, preferred and alternative labels) so it can be
-- exported as RDF later. Stored here in Postgres; nothing in this design depends on a graph database.

ALTER TABLE accounts ADD COLUMN industry text;
ALTER TABLE accounts ADD COLUMN employees int CHECK (employees IS NULL OR employees > 0);
ALTER TABLE accounts ADD COLUMN size_value int CHECK (size_value IS NULL OR size_value >= 0);   -- the vertical's own size measure, e.g. trucks or lawyers
ALTER TABLE plan_stakeholders ADD COLUMN email text;

-- The taxonomy. origin: 'base' came from Verity's library, 'yours' was added or changed by this customer.
CREATE TABLE vertical_nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES vertical_nodes(id) ON DELETE CASCADE,
  key text NOT NULL,                         -- stable id, e.g. "trucking.regional"
  name text NOT NULL,
  level text NOT NULL CHECK (level IN ('sector', 'vertical', 'sub')),
  naics text[] NOT NULL DEFAULT '{}',
  synonyms text[] NOT NULL DEFAULT '{}',
  size_unit text,                            -- e.g. "trucks", "lawyers", "beds"
  norms jsonb NOT NULL DEFAULT '{}',         -- researched benchmarks: {cycleMonths:[4,6], groupSize:[4,6], pilot:"usual", note}
  origin text NOT NULL DEFAULT 'base' CHECK (origin IN ('base', 'yours')),
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published')),
  draft_step int NOT NULL DEFAULT 1 CHECK (draft_step BETWEEN 1 AND 6),
  version int NOT NULL DEFAULT 1,
  published_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key)
);

-- Shared vocabularies: one id, many names, so "CFO" and "Chief Financial Officer" are the same thing.
CREATE TABLE vocab_terms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('role', 'buying', 'step', 'calendar', 'trigger', 'measure', 'proof', 'objection')),
  name text NOT NULL,
  synonyms text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'proposed')),
  UNIQUE (tenant_id, kind, name)
);

-- A trait links a vertical to a vocabulary term, with how often it holds and where we learned it.
-- rule tells the engine how to check it at an account: {match: "regex"} on titles, plan steps or signals,
-- {months: [10,11,12]} for calendars. Traits without a rule are descriptive.
CREATE TABLE vertical_traits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  node_id uuid NOT NULL REFERENCES vertical_nodes(id) ON DELETE CASCADE,
  key text NOT NULL,                         -- same key at a child replaces the parent's trait
  kind text NOT NULL CHECK (kind IN ('role', 'buying', 'step', 'calendar', 'trigger', 'measure', 'proof', 'objection')),
  term_id uuid REFERENCES vocab_terms(id) ON DELETE SET NULL,
  text text NOT NULL,
  strength text NOT NULL DEFAULT 'usual' CHECK (strength IN ('always', 'usual', 'sometimes')),
  min_size int,
  max_size int,
  rule jsonb NOT NULL DEFAULT '{}',
  source text,
  origin text NOT NULL DEFAULT 'base' CHECK (origin IN ('base', 'yours')),
  status text NOT NULL DEFAULT 'accepted' CHECK (status IN ('draft', 'accepted', 'dropped')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, node_id, key)
);

-- Plays: when this trigger fires in this vertical, offer this product with this opener.
CREATE TABLE vertical_plays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  node_id uuid NOT NULL REFERENCES vertical_nodes(id) ON DELETE CASCADE,
  trigger_trait_key text NOT NULL,
  product text NOT NULL,
  opener text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Where each account sits, how sure Verity is, and why. confirmed_by is set once a person decides.
CREATE TABLE account_classifications (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  node_id uuid REFERENCES vertical_nodes(id) ON DELETE SET NULL,
  confidence int NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  clues jsonb NOT NULL DEFAULT '[]',          -- [{src, text}]
  options jsonb NOT NULL DEFAULT '[]',        -- [{nodeId, name, confidence}] when unsure
  confirmed_by uuid REFERENCES users(id),
  classified_at timestamptz NOT NULL DEFAULT now()
);

-- What is different, or confirmed, at one account. A rep's "Not true here" wins over the profile.
CREATE TABLE account_trait_states (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  trait_id uuid NOT NULL REFERENCES vertical_traits(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('different', 'confirmed')),
  note text,
  set_by uuid REFERENCES users(id),
  set_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, trait_id)
);

-- Suggestions the learning loop raised that an admin kept as is (so they aren't raised again).
CREATE TABLE vertical_suggestion_decisions (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  trait_id uuid NOT NULL REFERENCES vertical_traits(id) ON DELETE CASCADE,
  decision text NOT NULL CHECK (decision IN ('accepted', 'kept')),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, trait_id)
);

-- Asks sent from the account plan: who, what, how, and where it stands.
-- move_key: a gap on the account plan (process, why_change, worth, champion, decider) or "trait:<id>".
CREATE TABLE account_asks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  deal_id uuid REFERENCES deals(id) ON DELETE SET NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  move_key text NOT NULL,
  person_name text,
  channel text NOT NULL CHECK (channel IN ('email', 'meeting', 'call', 'task')),
  ask_text text NOT NULL,
  status text NOT NULL DEFAULT 'asked' CHECK (status IN ('asked', 'answered', 'verified', 'reopened')),
  answer_text text,
  answer_from text,
  crm_task_id text,
  asked_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  verified_at timestamptz,
  evidence_id uuid REFERENCES evidence(id) ON DELETE SET NULL
);
CREATE INDEX ON account_asks (tenant_id, account_id, move_key);
CREATE INDEX ON account_asks (tenant_id, user_id, status);

ALTER TABLE vertical_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE vocab_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE vertical_traits ENABLE ROW LEVEL SECURITY;
ALTER TABLE vertical_plays ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_classifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_trait_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE vertical_suggestion_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_asks ENABLE ROW LEVEL SECURITY;

-- Everyone in the company reads the library; admins and RevOps change it.
CREATE POLICY tenant_read ON vertical_nodes FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY studio_write ON vertical_nodes FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops')) WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops'));
CREATE POLICY tenant_read ON vocab_terms FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY studio_write ON vocab_terms FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops')) WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops'));
CREATE POLICY tenant_read ON vertical_traits FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY studio_write ON vertical_traits FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops')) WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops'));
CREATE POLICY tenant_read ON vertical_plays FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY studio_write ON vertical_plays FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops')) WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops'));
CREATE POLICY tenant_read ON vertical_suggestion_decisions FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY studio_write ON vertical_suggestion_decisions FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops')) WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops'));

-- Account-level rows follow the account: whoever can see the account can see and set them.
CREATE POLICY visible ON account_classifications USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));
CREATE POLICY visible ON account_trait_states USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));
CREATE POLICY visible ON account_asks USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));

GRANT SELECT, INSERT, UPDATE, DELETE ON vertical_nodes, vocab_terms, vertical_traits, vertical_plays, vertical_suggestion_decisions TO verity_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON account_classifications, account_trait_states, account_asks TO verity_app;

-- The learning loop counts "Not true here" across every account in the company, including ones the
-- admin can't open. It returns counts only, never which accounts.
CREATE FUNCTION vertical_override_counts() RETURNS TABLE (trait_id uuid, overrides bigint, reps bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.trait_id, count(*), count(DISTINCT s.set_by) FROM account_trait_states s
  WHERE s.tenant_id = app_tenant_id() AND s.state = 'different' GROUP BY s.trait_id
$$;
-- How many accounts sit in each vertical, and how many still need a human call. Counts only.
CREATE FUNCTION vertical_coverage() RETURNS TABLE (node_id uuid, accounts bigint, unsure bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.node_id, count(*), count(*) FILTER (WHERE c.confidence < 70 AND c.confirmed_by IS NULL)
  FROM account_classifications c WHERE c.tenant_id = app_tenant_id() GROUP BY c.node_id
$$;
REVOKE ALL ON FUNCTION vertical_override_counts(), vertical_coverage() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION vertical_override_counts(), vertical_coverage() TO verity_app;
