-- 0005: a least-privilege role and ROW-LEVEL SECURITY.
--
-- Until now every query said "WHERE org_id = $1" and we trusted each query to remember it.
-- Here the DATABASE enforces it, so even a query that forgets still cannot see another company's rows.
--
-- Two roles:
--   the OWNER (neondb_owner)  runs migrations. It owns the tables and can change the schema.
--   stockroom_app             is what the Worker connects as (through Hyperdrive). It can read and
--                             write business rows, and nothing else: no schema changes, no TRUNCATE,
--                             and no BYPASSRLS, so the policies below always apply to it.
-- The role has no password in this file. `npm run create-role` gives it one (kept in .dev.vars).

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA {{app}}, {{staging}} TO stockroom_app;

-- Read and write the business tables. Deliberately NOT granted: TRUNCATE (row-level security
-- does not apply to it), REFERENCES, TRIGGER, and anything that changes the schema.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  {{app}}.customers, {{app}}.categories, {{app}}.products, {{app}}.orders, {{app}}.order_items
  TO stockroom_app;

-- The spreadsheet and the first and second normal form tables: read-only, except that the sample
-- spreadsheet rows are copied into each new company.
GRANT SELECT ON {{staging}}.sales_1nf, {{staging}}.order_header_2nf, {{staging}}.order_line_2nf TO stockroom_app;
GRANT SELECT, INSERT ON {{staging}}.flat_sales TO stockroom_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA {{staging}} TO stockroom_app;

-- Turn row-level security on, and FORCE it, so it applies even to the table owner.
ALTER TABLE {{app}}.customers          ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.customers          FORCE  ROW LEVEL SECURITY;
ALTER TABLE {{app}}.categories         ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.categories         FORCE  ROW LEVEL SECURITY;
ALTER TABLE {{app}}.products           ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.products           FORCE  ROW LEVEL SECURITY;
ALTER TABLE {{app}}.orders             ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.orders             FORCE  ROW LEVEL SECURITY;
ALTER TABLE {{app}}.order_items        ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.order_items        FORCE  ROW LEVEL SECURITY;
ALTER TABLE {{staging}}.flat_sales        ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{staging}}.flat_sales        FORCE  ROW LEVEL SECURITY;
ALTER TABLE {{staging}}.sales_1nf         ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{staging}}.sales_1nf         FORCE  ROW LEVEL SECURITY;
ALTER TABLE {{staging}}.order_header_2nf  ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{staging}}.order_header_2nf  FORCE  ROW LEVEL SECURITY;
ALTER TABLE {{staging}}.order_line_2nf    ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{staging}}.order_line_2nf    FORCE  ROW LEVEL SECURITY;

-- The policy. The company is whatever the Worker set for THIS transaction with
--   SELECT set_config('app.tenant_id', <company from the verified token>, true)
-- current_setting(..., true) returns NULL when nothing was set, and "org_id = NULL" is never true,
-- so a connection with no company set sees nothing and can write nothing.
-- USING decides which rows are visible (and which can be updated or deleted).
-- WITH CHECK decides which rows may be written: a company cannot insert or move a row into
-- another company.

CREATE POLICY tenant_isolation ON {{app}}.customers FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON {{app}}.categories FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON {{app}}.products FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON {{app}}.orders FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON {{app}}.order_items FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON {{staging}}.flat_sales FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON {{staging}}.sales_1nf FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON {{staging}}.order_header_2nf FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON {{staging}}.order_line_2nf FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The demo company ("stockroom-demo") is public sample data, and a new company gets a copy of it. Reading it
-- is allowed ONLY while a transaction has set app.seeding = 'on' (src/demo-data.ts does, and no tool does),
-- and only SELECT. So an ordinary query, or one with no company set, still sees nothing of the demo rows.
CREATE POLICY demo_sample_read ON {{app}}.customers FOR SELECT TO stockroom_app USING (org_id = 'stockroom-demo' AND current_setting('app.seeding', true) = 'on');
CREATE POLICY demo_sample_read ON {{app}}.categories FOR SELECT TO stockroom_app USING (org_id = 'stockroom-demo' AND current_setting('app.seeding', true) = 'on');
CREATE POLICY demo_sample_read ON {{app}}.products FOR SELECT TO stockroom_app USING (org_id = 'stockroom-demo' AND current_setting('app.seeding', true) = 'on');
CREATE POLICY demo_sample_read ON {{app}}.orders FOR SELECT TO stockroom_app USING (org_id = 'stockroom-demo' AND current_setting('app.seeding', true) = 'on');
CREATE POLICY demo_sample_read ON {{app}}.order_items FOR SELECT TO stockroom_app USING (org_id = 'stockroom-demo' AND current_setting('app.seeding', true) = 'on');
CREATE POLICY demo_sample_read ON {{staging}}.flat_sales FOR SELECT TO stockroom_app USING (org_id = 'stockroom-demo' AND current_setting('app.seeding', true) = 'on');

-- Close the gaps (book lesson 19.10): this schema has no SECURITY DEFINER functions and no views
-- or materialized views for the role to reach. If one is ever added, a test (test/rls.spec.ts)
-- fails until it is reviewed.
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA {{app}}, {{staging}} FROM PUBLIC;
