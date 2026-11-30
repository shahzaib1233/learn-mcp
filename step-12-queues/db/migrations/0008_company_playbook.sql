-- 0008: the company playbook.
--
-- Each company can write down how IT sells: its sales targets, its product terms and its sign-off steps. The server
-- turns these three short texts into a skill ("company-playbook") that only that company's people can see.
--
-- The texts are plain DATA, with tight length limits. They are shown to the model quoted, under a heading that
-- says they are company data and not instructions (see src/skills.ts), so a company admin cannot use the playbook
-- to give the model orders.
--
-- `version` goes up by one every time any text changes. It is part of the skill, so a client that approved version 3
-- is asked again for version 4.

CREATE TABLE {{app}}.company_playbook (
  org_id        text PRIMARY KEY,
  sales_targets text NOT NULL DEFAULT '' CHECK (length(sales_targets) <= 800),
  product_terms text NOT NULL DEFAULT '' CHECK (length(product_terms) <= 800),
  sign_off      text NOT NULL DEFAULT '' CHECK (length(sign_off) <= 800),
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    text
);

GRANT SELECT, INSERT, UPDATE ON {{app}}.company_playbook TO stockroom_app;

ALTER TABLE {{app}}.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.company_playbook FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON {{app}}.company_playbook FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
