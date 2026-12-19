-- Each customer's brand on their proposals, their approved section library, the rep's section edits per format,
-- and which number the forecast uses: the one-pager's initial number, or the full proposal's priced actual.

CREATE TABLE tenant_branding (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  company_name text CHECK (length(company_name) <= 120),
  logo text CHECK (logo IS NULL OR (length(logo) <= 400000 AND logo ~ '^data:image/(png|jpeg|webp|svg\+xml);base64,')),
  main_color text NOT NULL DEFAULT '#3442B8' CHECK (main_color ~ '^#[0-9A-Fa-f]{6}$'),
  heading_font text NOT NULL DEFAULT 'space_grotesk' CHECK (heading_font IN ('space_grotesk', 'fraunces', 'plex')),
  cover_style text NOT NULL DEFAULT 'dark' CHECK (cover_style IN ('dark', 'brand', 'light')),
  footer text CHECK (length(footer) <= 200),
  discount_limit numeric(5,2) NOT NULL DEFAULT 15 CHECK (discount_limit BETWEEN 0 AND 100),
  send_line int NOT NULL DEFAULT 60 CHECK (send_line BETWEEN 0 AND 100),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE proposal_library (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('story', 'security', 'team', 'terms', 'custom')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  body text NOT NULL CHECK (length(body) <= 3000),
  stat text CHECK (length(stat) <= 24),           -- a big number for a customer story, e.g. "−14%"
  required boolean NOT NULL DEFAULT false,         -- always in the full proposal
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON proposal_library (tenant_id, kind);

ALTER TABLE proposals
  ADD COLUMN layout jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN initial_amount numeric(14,2) CHECK (initial_amount >= 0),
  ADD COLUMN forecast_basis text CHECK (forecast_basis IN ('initial', 'actual'));
ALTER TABLE proposal_versions ADD COLUMN format text NOT NULL DEFAULT 'full' CHECK (format IN ('one', 'full'));

ALTER TABLE tenant_branding ENABLE ROW LEVEL SECURITY;
ALTER TABLE proposal_library ENABLE ROW LEVEL SECURITY;
-- Everyone in the company reads them; only admins change them.
CREATE POLICY tenant_read ON tenant_branding FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY admin_write ON tenant_branding FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() = 'admin') WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() = 'admin');
CREATE POLICY tenant_read ON proposal_library FOR SELECT USING (tenant_id = app_tenant_id());
CREATE POLICY admin_write ON proposal_library FOR ALL USING (tenant_id = app_tenant_id() AND app_user_role() = 'admin') WITH CHECK (tenant_id = app_tenant_id() AND app_user_role() = 'admin');
GRANT SELECT, INSERT, UPDATE ON tenant_branding TO verity_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON proposal_library TO verity_app;

-- The buyer's link also needs the format.
CREATE OR REPLACE FUNCTION proposal_for_token(p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('content', v.content, 'version', v.version, 'format', v.format, 'accountName', v.account_name, 'sentAt', v.sent_at,
                            'recipient', jsonb_build_object('name', r.name, 'title', r.title))
  FROM proposal_recipients r JOIN proposal_versions v ON v.id = r.version_id
  WHERE r.token = p_token AND length(p_token) = 64;
$$;
