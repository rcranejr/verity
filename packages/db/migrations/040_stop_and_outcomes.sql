-- When to stop on a deal, and what was true when each deal closed.

-- Which side wrote an email, and which buyer it was with. Null when the source doesn't say (CRM records).
ALTER TABLE activities ADD COLUMN from_buyer boolean;
ALTER TABLE activities ADD COLUMN buyer text;

-- A clean stop: the rep let the deal go for now. The CRM still owns whether it's closed.
ALTER TABLE deals ADD COLUMN let_go_at timestamptz;
ALTER TABLE deals ADD COLUMN keep_until date;       -- asked "let this go?" and chose to keep trying until then

-- One row per deal Selverity watched close. What the buyer had confirmed by then is read from the evidence, so the
-- only thing that has to be kept is when it closed and how. Deals that arrive already closed say nothing useful.
CREATE TABLE deal_outcomes (
  deal_id uuid PRIMARY KEY REFERENCES deals(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  won boolean NOT NULL,
  amount numeric(14,2) NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON deal_outcomes (tenant_id, closed_at);
ALTER TABLE deal_outcomes ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible ON deal_outcomes FOR SELECT USING (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));
GRANT SELECT ON deal_outcomes TO verity_app;

CREATE FUNCTION record_deal_outcome() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT NEW.is_closed THEN
    IF OLD.is_closed THEN DELETE FROM deal_outcomes WHERE deal_id = NEW.id; END IF;   -- reopened
  ELSIF NOT OLD.is_closed THEN
    INSERT INTO deal_outcomes (deal_id, tenant_id, won, amount) VALUES (NEW.id, NEW.tenant_id, NEW.is_won, NEW.amount)
      ON CONFLICT (deal_id) DO UPDATE SET won = EXCLUDED.won, amount = EXCLUDED.amount, closed_at = now();
  ELSIF NEW.is_won IS DISTINCT FROM OLD.is_won OR NEW.amount IS DISTINCT FROM OLD.amount THEN
    UPDATE deal_outcomes SET won = NEW.is_won, amount = NEW.amount WHERE deal_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER deals_outcome AFTER UPDATE OF is_closed, is_won, amount ON deals FOR EACH ROW EXECUTE FUNCTION record_deal_outcome();
