-- 0009: a request id on orders, so the same request can never create the same order twice.
--
-- submit_draft turns a draft into an order, and a draft has a submission id. If the order was saved but the draft could
-- not be cleared (a crash, a timeout), submitting again must NOT make a second order. So the order remembers the
-- submission id it came from, and the database refuses a second order with the same one (per company).
-- Orders made any other way (create_order) have no request id.

ALTER TABLE {{app}}.orders ADD COLUMN request_id text CHECK (request_id IS NULL OR request_id ~ '^[A-Za-z0-9_-]{8,64}$');

CREATE UNIQUE INDEX orders_org_request_id_idx ON {{app}}.orders (org_id, request_id) WHERE request_id IS NOT NULL;
