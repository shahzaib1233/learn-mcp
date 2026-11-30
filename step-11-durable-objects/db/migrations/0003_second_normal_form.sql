-- 0003: SECOND NORMAL FORM (2NF)
--
-- Rule: in a table whose key has several columns, every other column must depend on the WHOLE
--       key, not on just part of it.
-- Broken by: sales_1nf has the key (org_id, order_id, line_no), but the order date and the
--            customer's details depend only on (org_id, order_id): the same for every line of
--            an order. That repeats them on every line.
-- Fix: split the table in two. Facts about the ORDER go to order_header_2nf. Facts about one
--      LINE of the order stay in order_line_2nf.

CREATE TABLE {{staging}}.order_header_2nf (
  org_id         text    NOT NULL,
  order_id       integer NOT NULL,
  order_date     date    NOT NULL,
  customer_name  text    NOT NULL,
  customer_email text    NOT NULL,
  customer_city  text    NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

INSERT INTO {{staging}}.order_header_2nf
SELECT DISTINCT org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM {{staging}}.sales_1nf;

CREATE TABLE {{staging}}.order_line_2nf (
  org_id           text    NOT NULL,
  order_id         integer NOT NULL,
  line_no          integer NOT NULL,
  product_name     text    NOT NULL,
  product_category text    NOT NULL,
  product_price    numeric(10, 2) NOT NULL CHECK (product_price >= 0),
  quantity         integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES {{staging}}.order_header_2nf (org_id, order_id)
);

INSERT INTO {{staging}}.order_line_2nf
SELECT org_id, order_id, line_no, product_name, product_category, product_price, quantity
FROM {{staging}}.sales_1nf;
