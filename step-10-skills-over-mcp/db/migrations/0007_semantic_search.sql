-- 0007: search by meaning (pgvector).
--
-- A passage is a short piece of text (here, one rule of a sales policy). An EMBEDDING is a list of 1,024
-- numbers that a model (bge-m3) makes from a text, so that texts with similar MEANING get similar numbers.
-- To search, we embed the question the same way and ask Postgres for the passages whose numbers are nearest.
--
-- The vectors live in the SAME tables, under the SAME row-level security, as the rest of the business data:
-- there is no separate vector database, so a company's passages can never be searched by another company.

-- The extension goes in its own schema, so its types and operators are not mixed into the app schemas.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO stockroom_app;

CREATE TABLE {{app}}.policy_documents (
  org_id      text NOT NULL,
  document_id text NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One row per rule. The company is part of every key, and of the foreign key to the document.
CREATE TABLE {{app}}.policy_passages (
  org_id      text    NOT NULL,
  document_id text    NOT NULL,
  line        integer NOT NULL CHECK (line > 0),
  content     text    NOT NULL CHECK (length(content) BETWEEN 1 AND 600),
  embedding   extensions.vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES {{app}}.policy_documents (org_id, document_id)
);

-- Products get a description and an embedding of it, so they can be found by meaning too.
ALTER TABLE {{app}}.products ADD COLUMN description text CHECK (description IS NULL OR length(description) <= 600);
ALTER TABLE {{app}}.products ADD COLUMN embedding extensions.vector(1024);

-- Indexes for nearest-neighbour search (HNSW, cosine distance). At a few hundred rows Postgres ignores them and
-- scans, which is fine: the NOTES file shows an EXPLAIN. They start to matter at tens of thousands of passages.
CREATE INDEX policy_passages_embedding_idx ON {{app}}.policy_passages USING hnsw (embedding extensions.vector_cosine_ops);
CREATE INDEX products_embedding_idx ON {{app}}.products USING hnsw (embedding extensions.vector_cosine_ops);

GRANT SELECT, INSERT, UPDATE, DELETE ON {{app}}.policy_documents, {{app}}.policy_passages TO stockroom_app;

ALTER TABLE {{app}}.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.policy_documents FORCE  ROW LEVEL SECURITY;
ALTER TABLE {{app}}.policy_passages  ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.policy_passages  FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON {{app}}.policy_documents FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON {{app}}.policy_passages FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- A new company gets a copy of the demo company's policies (src/demo-data.ts), like the rest of the sample data.
CREATE POLICY demo_sample_read ON {{app}}.policy_documents FOR SELECT TO stockroom_app
  USING (org_id = 'stockroom-demo' AND current_setting('app.seeding', true) = 'on');
CREATE POLICY demo_sample_read ON {{app}}.policy_passages FOR SELECT TO stockroom_app
  USING (org_id = 'stockroom-demo' AND current_setting('app.seeding', true) = 'on');
