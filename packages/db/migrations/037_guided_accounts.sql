-- The guided account plan. A plan is a few bets, one per part of the account: who has the problem, why now, what we'd
-- sell and how we get in. A bet starts as a hunch from public research and moves on only when a buyer speaks.
CREATE TABLE account_bets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  unit text NOT NULL,
  product_id uuid REFERENCES sell_products(id) ON DELETE SET NULL,
  statement text NOT NULL,                       -- the bet in a sentence or two
  why_now jsonb,                                 -- {text, quote, url, title}: a dated reason to write this month
  reasons jsonb NOT NULL DEFAULT '[]',           -- why it could work: [{text, quote, url, title}]
  against jsonb NOT NULL DEFAULT '[]',           -- why it might not: [{text, quote, url, title, blocks}]
  approach jsonb,                                -- {people, opener, why, avoid, followUps}
  origin text NOT NULL DEFAULT 'rep' CHECK (origin IN ('ai', 'rep')),
  deal_id uuid REFERENCES deals(id) ON DELETE SET NULL,   -- where what the buyer says is kept
  dropped_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, account_id, unit)
);
-- One deal proves one bet, so an answer on it can't confirm two.
CREATE UNIQUE INDEX account_bets_one_deal ON account_bets (deal_id) WHERE deal_id IS NOT NULL;

-- What the rep did and what came back: messages sent, people who can introduce us, replies.
CREATE TABLE bet_touches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  bet_id uuid NOT NULL REFERENCES account_bets(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('sent', 'warm', 'replied')),
  outcome text CHECK (outcome IN ('talked', 'referred', 'no')),   -- for a reply
  person_name text,
  referred_to text,                              -- who they pointed us to
  note text,
  reading jsonb,                                 -- what the reply changes: {headline, changes, question, why}
  evidence_saved boolean NOT NULL DEFAULT false, -- a reply is copied to the deal once, as "To confirm"
  created_by uuid REFERENCES users(id),
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON bet_touches (tenant_id, account_id, at);

ALTER TABLE account_plans ADD COLUMN learned jsonb;        -- {found: [{text, quote, url, title}], missing: [text]}
ALTER TABLE account_plans ADD COLUMN chosen_bet_id uuid REFERENCES account_bets(id) ON DELETE SET NULL;
ALTER TABLE account_plans ADD COLUMN parked_at timestamptz;

ALTER TABLE account_bets ENABLE ROW LEVEL SECURITY;
ALTER TABLE bet_touches ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible ON account_bets USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts)) WITH CHECK (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));
CREATE POLICY visible ON bet_touches USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts)) WITH CHECK (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));
GRANT SELECT, INSERT, UPDATE, DELETE ON account_bets, bet_touches TO verity_app;
-- Undoing a message recorded by mistake takes it out of the rep's tally too.
CREATE POLICY own_delete ON build_block_outcomes FOR DELETE USING (tenant_id = app_tenant_id() AND user_id = app_user_id());
GRANT DELETE ON build_block_outcomes TO verity_app;
