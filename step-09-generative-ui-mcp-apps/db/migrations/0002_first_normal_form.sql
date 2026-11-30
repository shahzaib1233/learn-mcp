-- 0002: FIRST NORMAL FORM (1NF)
--
-- Rule: every cell holds ONE value, and there are no repeating groups.
-- Broken by: the legacy rows where product_name, product_category, product_price and
--            quantity hold two values each, e.g. 'Tea; Rice' and '1; 2'.
-- Fix: split each such row into one row per product, and make a real key: an order line is
--      identified by (org_id, order_id, line_no). Prices and quantities become numbers.

CREATE TABLE {{staging}}.sales_1nf (
  org_id           text    NOT NULL,
  order_id         integer NOT NULL,
  line_no          integer NOT NULL,
  order_date       date    NOT NULL,
  customer_name    text    NOT NULL,
  customer_email   text    NOT NULL,
  customer_city    text    NOT NULL,
  product_name     text    NOT NULL,
  product_category text    NOT NULL,
  product_price    numeric(10, 2) NOT NULL CHECK (product_price >= 0),
  quantity         integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, line_no)
);

INSERT INTO {{staging}}.sales_1nf
SELECT f.org_id, f.order_id,
       row_number() OVER (PARTITION BY f.org_id, f.order_id ORDER BY f.line_id, t.n),
       f.order_date, f.customer_name, f.customer_email, f.customer_city,
       t.name, t.category, t.price::numeric(10, 2), t.qty::integer
FROM {{staging}}.flat_sales f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name,     '; '),
  string_to_array(f.product_category, '; '),
  string_to_array(f.product_price,    '; '),
  string_to_array(f.quantity,         '; ')
) WITH ORDINALITY AS t(name, category, price, qty, n);
