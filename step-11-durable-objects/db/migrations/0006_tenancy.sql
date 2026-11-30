-- 0006: tenancy tables.
--
--   tenants           which tier each company is on, and (for an enterprise company) which database
--                     binding holds its data. Only an operator changes it (the app role may only READ its
--                     own row), because moving a company to another database is a data migration, not a setting.
--   company_settings  per-company settings that admins can change (the update_company_settings tool).
--
-- This migration runs on EVERY tenant database (npm run migrate:all), so the shared database and each
-- dedicated database always have the same tables. Only the shared database's `tenants` table is read.

CREATE TABLE {{app}}.tenants (
  org_id           text PRIMARY KEY,
  tier             text NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  -- The name of a Hyperdrive binding in wrangler.jsonc. The router only accepts names it knows.
  database_binding text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((tier = 'shared' AND database_binding IS NULL) OR (tier = 'enterprise' AND database_binding IS NOT NULL))
);

CREATE TABLE {{app}}.company_settings (
  org_id                  text PRIMARY KEY,
  currency                text NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month integer NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(12, 2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  updated_by              text
);

GRANT SELECT ON {{app}}.tenants TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON {{app}}.company_settings TO stockroom_app;

ALTER TABLE {{app}}.tenants          ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.tenants          FORCE  ROW LEVEL SECURITY;
ALTER TABLE {{app}}.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.company_settings FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON {{app}}.tenants FOR SELECT TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON {{app}}.company_settings FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
