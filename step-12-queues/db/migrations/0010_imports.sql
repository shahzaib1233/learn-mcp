-- 0010: bulk order imports.
--
--   imports      one row per import: who started it, how big it is, and its state. The Worker writes it when
--                bulk_import_orders is called, BEFORE the work goes on the queue.
--   import_rows  one row per CSV row that has been dealt with: done (with the order it made) or failed (with why).
--
-- import_rows is what makes a retried queue message safe. A queue delivers a message AT LEAST once, so the same batch
-- can arrive twice. The consumer first looks up which of the batch's rows are already in import_rows (keyed by
-- company, import id and row number) and skips them, and each order is also made with a request id built from the
-- import id and the row number, which the database refuses to use twice (migration 0009). So running a batch twice
-- gives exactly the same orders as running it once.
--
-- "How many are done" is COUNTED from import_rows, never added up in a counter, so a retry cannot count a row twice.

CREATE TABLE {{app}}.imports (
  org_id         text    NOT NULL,
  import_id      text    NOT NULL CHECK (import_id ~ '^[a-f0-9]{32}$'),
  user_id        text    NOT NULL,
  -- processing: on the queue or being worked on. refused: stopped (for example the person lost their rights).
  -- queue_failed: the batches could not be put on the queue.
  status         text    NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'refused', 'queue_failed')),
  total_rows     integer NOT NULL CHECK (total_rows BETWEEN 1 AND 500),
  batch_count    integer NOT NULL CHECK (batch_count BETWEEN 1 AND 500),
  -- A fingerprint of the CSV text: importing the very same file twice finds the first import instead of making new orders.
  content_hash   text    NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  refused_reason text    CHECK (refused_reason IS NULL OR length(refused_reason) <= 300),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id),
  UNIQUE (org_id, content_hash)
);

CREATE TABLE {{app}}.import_rows (
  org_id     text    NOT NULL,
  import_id  text    NOT NULL,
  row_number integer NOT NULL CHECK (row_number BETWEEN 1 AND 500),
  outcome    text    NOT NULL CHECK (outcome IN ('done', 'failed')),
  order_id   integer,
  reason     text    CHECK (reason IS NULL OR length(reason) <= 300),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES {{app}}.imports (org_id, import_id),
  CHECK ((outcome = 'done' AND order_id IS NOT NULL) OR (outcome = 'failed' AND reason IS NOT NULL))
);

GRANT SELECT, INSERT, UPDATE ON {{app}}.imports TO stockroom_app;
GRANT SELECT, INSERT ON {{app}}.import_rows TO stockroom_app;

ALTER TABLE {{app}}.imports     ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.imports     FORCE  ROW LEVEL SECURITY;
ALTER TABLE {{app}}.import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{app}}.import_rows FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON {{app}}.imports FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON {{app}}.import_rows FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
