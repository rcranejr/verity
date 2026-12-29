-- One thread from the account to the deal: an open square becomes a play in the plan, the play becomes a deal, and winning the deal turns the square into something they own.
ALTER TABLE account_plans ADD COLUMN goal_amount numeric(14,2) CHECK (goal_amount >= 0);  -- null: what they pay now plus every play
ALTER TABLE account_bets
  ADD COLUMN product_name text,                            -- what we'd sell, when it isn't in the profile this plan uses
  ADD COLUMN amount numeric(14,2) CHECK (amount >= 0),     -- the rep's own size; null: taken from the deal, the square or the typical deal
  ADD COLUMN target_date date;                             -- when the rep expects it; null: pencilled in
-- Two products for the same team are two plays.
ALTER TABLE account_bets DROP CONSTRAINT account_bets_tenant_id_account_id_unit_key;
CREATE UNIQUE INDEX account_bets_one_square ON account_bets (tenant_id, account_id, unit, (coalesce(product_id::text, product_name, '')));

-- A dated move on a play is a promise like any other, so it counts in the Monday review.
ALTER TABLE promises ADD COLUMN bet_id uuid REFERENCES account_bets(id) ON DELETE SET NULL;
CREATE INDEX ON promises (bet_id) WHERE bet_id IS NOT NULL;
CREATE INDEX ON white_space (deal_id) WHERE deal_id IS NOT NULL;

-- However a deal closes, here or in the CRM, its squares follow.
CREATE FUNCTION squares_follow_deal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE white_space w SET
    status = CASE WHEN NOT NEW.is_closed THEN 'in_pipeline' WHEN NEW.is_won THEN 'owned' ELSE 'open' END,
    amount = CASE WHEN NEW.is_closed AND NEW.is_won AND (SELECT count(*) FROM white_space x WHERE x.deal_id = NEW.id AND x.tenant_id = NEW.tenant_id) = 1 THEN NEW.amount ELSE w.amount END,
    origin = 'rep'
  WHERE w.deal_id = NEW.id AND w.tenant_id = NEW.tenant_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION squares_follow_deal() FROM PUBLIC;
CREATE TRIGGER squares_follow_deal AFTER UPDATE OF is_closed, is_won ON deals
  FOR EACH ROW WHEN (OLD.is_closed IS DISTINCT FROM NEW.is_closed OR OLD.is_won IS DISTINCT FROM NEW.is_won) EXECUTE FUNCTION squares_follow_deal();
