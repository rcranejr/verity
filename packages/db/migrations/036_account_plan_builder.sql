-- The rebuilt account plan: what the company sells decides the white space, research is kept so a plan can be
-- checked again without paying for it twice, and every plan has a motion (win a prospect or expand a client).

-- A line of business: who we sell as and what. One is the default for new plans.
CREATE TABLE sell_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  pitch text,                               -- one or two sentences on what we do and for whom
  proof_step text,                          -- how a buyer tries it before buying, e.g. a prototype on their own data
  use_cases text[] NOT NULL DEFAULT '{}',
  template_key text,                        -- the ready-made profile it started from
  is_default boolean NOT NULL DEFAULT false,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE UNIQUE INDEX sell_profiles_one_default ON sell_profiles (tenant_id) WHERE is_default;

CREATE TABLE sell_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  profile_id uuid NOT NULL REFERENCES sell_profiles(id) ON DELETE CASCADE,
  key text NOT NULL,                        -- stable id; the name can change
  name text NOT NULL,
  about text NOT NULL DEFAULT '',
  signals jsonb NOT NULL DEFAULT '[]',      -- what to look for at an account: [{id, text, weight 1-3}]
  misfits text[] NOT NULL DEFAULT '{}',     -- what rules it out
  buyers text[] NOT NULL DEFAULT '{}',      -- job titles that own the problem
  questions text[] NOT NULL DEFAULT '{}',   -- discovery questions
  proof jsonb NOT NULL DEFAULT '[]',        -- customer proof: [{text, url}]
  included_in text[] NOT NULL DEFAULT '{}', -- keys of bundles that already contain it, so it isn't counted twice
  typical_deal numeric(14,2) CHECK (typical_deal >= 0),
  active boolean NOT NULL DEFAULT true,
  position int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, profile_id, key)
);

-- What research found, by topic. 'pasted' is what a person brought in themselves (LinkedIn, Sales Navigator, notes).
CREATE TABLE account_research (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  focus text NOT NULL CHECK (focus IN ('company', 'people', 'signals', 'pasted')),
  notes text NOT NULL,
  sources jsonb NOT NULL DEFAULT '[]',      -- [{n, url, title}]
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, focus)
);

ALTER TABLE accounts ADD COLUMN name_from_website boolean NOT NULL DEFAULT false; -- a stand-in until research finds the real name
ALTER TABLE account_plans ADD COLUMN profile_id uuid REFERENCES sell_profiles(id) ON DELETE SET NULL;
ALTER TABLE account_plans ADD COLUMN motion text CHECK (motion IN ('win', 'expand'));  -- null: worked out from the account
ALTER TABLE account_plans ADD COLUMN playbook jsonb NOT NULL DEFAULT '{}';             -- {marks: {step: date}, tailored: {step: {action, who, say}}}
ALTER TABLE account_plans ADD COLUMN fit_checked_at timestamptz;
ALTER TABLE plan_stakeholders ADD COLUMN source_url text;

ALTER TABLE white_space ADD COLUMN profile_id uuid REFERENCES sell_profiles(id) ON DELETE SET NULL;
ALTER TABLE white_space ADD COLUMN product_id uuid REFERENCES sell_products(id) ON DELETE SET NULL;
ALTER TABLE white_space ADD COLUMN origin text NOT NULL DEFAULT 'rep' CHECK (origin IN ('rep', 'ai'));
ALTER TABLE white_space ADD COLUMN reasons jsonb NOT NULL DEFAULT '[]';                 -- [{signalId, quote, url, title}]
ALTER TABLE white_space ADD COLUMN misfit jsonb;                                        -- {quote, url, title}
ALTER TABLE white_space ADD COLUMN use_case text;
ALTER TABLE white_space ADD COLUMN question text;
ALTER TABLE white_space DROP CONSTRAINT white_space_status_check;
ALTER TABLE white_space ADD CONSTRAINT white_space_status_check CHECK (status IN ('owned', 'in_pipeline', 'open', 'not_fit', 'unknown'));

ALTER TABLE sell_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE sell_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_research ENABLE ROW LEVEL SECURITY;
-- Everyone reads what we sell; admins and RevOps change it.
CREATE POLICY tenant_read ON sell_profiles FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY sell_write ON sell_profiles FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops')) WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops'));
CREATE POLICY tenant_read ON sell_products FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY sell_write ON sell_products FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops')) WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() IN ('admin', 'revops'));
CREATE POLICY visible ON account_research USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts)) WITH CHECK (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));
GRANT SELECT, INSERT, UPDATE, DELETE ON sell_profiles, sell_products, account_research TO verity_app;
