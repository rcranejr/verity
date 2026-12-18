-- Account Planning (module 1) and deal stage history (for Velocity).

-- One plan per account. Scalar sections live here; repeating sections have their own tables.
CREATE TABLE account_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- Snapshot: facts about the company, each with its source: [{label, value, source}]
  snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  annual_revenue numeric(16,2),            -- used to sanity-check value claims
  relationship_history text,
  -- Their #1 priority in their words, and where they said it
  priority_text text,
  priority_source text CHECK (priority_source IN ('call', 'meeting', 'email', 'document', 'guess')),
  priority_source_ref text,
  -- Vision: current state, future state (in the buyer's words), and where the future state came from
  current_state text,
  future_state text,
  future_state_source text CHECK (future_state_source IN ('call', 'meeting', 'email', 'document', 'guess')),
  future_state_source_ref text,
  -- Value: time to value
  ttv_days int CHECK (ttv_days > 0),
  ttv_milestone text,
  ttv_buyer_confirmed boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready')),
  ready_at timestamptz,
  drafted_by_ai_call uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, account_id)
);

CREATE TABLE plan_stakeholders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES account_plans(id) ON DELETE CASCADE,
  name text NOT NULL,
  title text,
  source text NOT NULL,                    -- crm, linkedin, call, email, rep
  suggested_role text CHECK (suggested_role IN ('champion', 'economic_buyer', 'influencer', 'blocker', 'unknown')),
  confirmed_role text CHECK (confirmed_role IN ('champion', 'economic_buyer', 'influencer', 'blocker', 'unknown')),
  vision_confirmed boolean NOT NULL DEFAULT false   -- has this person confirmed the future state?
);

-- Value model lines. kind = annual (value engineering) or ongoing (recurring benefits after go-live).
CREATE TABLE plan_value_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES account_plans(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('annual', 'ongoing')),
  label text NOT NULL,
  amount numeric(16,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  calculation text,                        -- how the number was built, e.g. "40 hrs/wk x 52 x $55/hr"
  source_ref text,                         -- evidence or document it came from
  buyer_confirmed boolean NOT NULL DEFAULT false
);

-- Vision: the buyer's required capabilities and how fully we meet each one.
CREATE TABLE plan_capabilities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES account_plans(id) ON DELETE CASCADE,
  capability text NOT NULL,
  coverage text NOT NULL DEFAULT 'unknown' CHECK (coverage IN ('full', 'partial', 'none', 'unknown')),
  source_ref text
);

CREATE TABLE plan_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES account_plans(id) ON DELETE CASCADE,
  position int NOT NULL,
  text text NOT NULL,
  owner_name text,
  due_date date,
  committed boolean NOT NULL DEFAULT false
);

-- Deal stage history, written automatically whenever a deal's stage changes (from CRM sync or anywhere else).
CREATE TABLE deal_stage_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  stage text NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON deal_stage_history (tenant_id, deal_id, entered_at);

CREATE OR REPLACE FUNCTION record_stage_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.stage IS DISTINCT FROM OLD.stage THEN
    INSERT INTO deal_stage_history (tenant_id, deal_id, stage) VALUES (NEW.tenant_id, NEW.id, NEW.stage);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER deals_stage_history AFTER INSERT OR UPDATE OF stage ON deals
  FOR EACH ROW EXECUTE FUNCTION record_stage_change();

-- Benchmark for Velocity: median days won deals spent in each stage, for the current tenant.
-- SECURITY DEFINER so reps get a company-wide benchmark without seeing other reps' deals.
CREATE OR REPLACE FUNCTION stage_benchmarks() RETURNS TABLE (stage text, median_days numeric, sample int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH spans AS (
    SELECT h.deal_id, h.stage,
      EXTRACT(EPOCH FROM (LEAD(h.entered_at) OVER (PARTITION BY h.deal_id ORDER BY h.entered_at) - h.entered_at)) / 86400 AS days
    FROM deal_stage_history h JOIN deals d ON d.id = h.deal_id
    WHERE h.tenant_id = app_tenant_id() AND d.is_closed AND d.is_won
  )
  SELECT stage, percentile_cont(0.5) WITHIN GROUP (ORDER BY days)::numeric, count(*)::int
  FROM spans WHERE days IS NOT NULL GROUP BY stage
$$;

-- Security: plans follow account visibility; child rows follow their plan.
ALTER TABLE account_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_stakeholders ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_value_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE deal_stage_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible ON account_plans USING (tenant_id = app_tenant_id() AND account_id IN (SELECT id FROM accounts));
CREATE POLICY visible ON plan_stakeholders USING (tenant_id = app_tenant_id() AND plan_id IN (SELECT id FROM account_plans));
CREATE POLICY visible ON plan_value_items USING (tenant_id = app_tenant_id() AND plan_id IN (SELECT id FROM account_plans));
CREATE POLICY visible ON plan_capabilities USING (tenant_id = app_tenant_id() AND plan_id IN (SELECT id FROM account_plans));
CREATE POLICY visible ON plan_steps USING (tenant_id = app_tenant_id() AND plan_id IN (SELECT id FROM account_plans));
CREATE POLICY visible ON deal_stage_history USING (tenant_id = app_tenant_id() AND deal_id IN (SELECT id FROM deals));

GRANT SELECT, INSERT, UPDATE ON account_plans TO verity_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON plan_stakeholders, plan_value_items, plan_capabilities, plan_steps TO verity_app;
GRANT SELECT ON deal_stage_history TO verity_app;
GRANT EXECUTE ON FUNCTION stage_benchmarks() TO verity_app;
