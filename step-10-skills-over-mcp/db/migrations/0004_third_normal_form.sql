-- 0004: THIRD NORMAL FORM (3NF), the design the server uses.
--
-- Rule: no column may depend on another column that is not the key (no "transitive"
--       dependency). Each fact is stored once, in the table it describes.
-- Broken by: in order_header_2nf, the customer's name and city depend on the customer's
--            e-mail, not on the order. In order_line_2nf, the product's category and price
--            depend on the product, not on the order line.
-- Fix: a table for each thing: customers, categories, products, orders, order_items.
--
-- Every row carries org_id (the company, from step 4), and org_id is part of every key and every
-- foreign key. So a row can never point at another company's row. Step 6 adds row-level security
-- on top of this.
--
-- A COPY ON PURPOSE: order_items.unit_price repeats the product's price at the time of sale.
-- This breaks 3NF deliberately: when the catalogue price goes up next month, last month's
-- orders must still show the price the customer actually paid.

CREATE TABLE {{app}}.customers (
  org_id      text    NOT NULL,
  customer_id integer NOT NULL,
  name        text    NOT NULL CHECK (length(name) > 0),
  email       text    NOT NULL CHECK (email LIKE '%_@_%'),
  city        text    NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE {{app}}.categories (
  org_id      text    NOT NULL,
  category_id integer NOT NULL,
  name        text    NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE {{app}}.products (
  org_id      text    NOT NULL,
  product_id  integer NOT NULL,
  category_id integer NOT NULL,
  name        text    NOT NULL,
  list_price  numeric(10, 2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES {{app}}.categories (org_id, category_id)
);

CREATE TABLE {{app}}.orders (
  org_id      text    NOT NULL,
  order_id    integer NOT NULL,
  customer_id integer NOT NULL,
  order_date  date    NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES {{app}}.customers (org_id, customer_id)
);
CREATE INDEX orders_org_date_idx ON {{app}}.orders (org_id, order_date);

CREATE TABLE {{app}}.order_items (
  org_id     text    NOT NULL,
  order_id   integer NOT NULL,
  line_no    integer NOT NULL,
  product_id integer NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),  -- the copy kept on purpose
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id)   REFERENCES {{app}}.orders   (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES {{app}}.products (org_id, product_id)
);
CREATE INDEX order_items_product_idx ON {{app}}.order_items (org_id, product_id);

-- Move the data from the 2NF tables. The customer's CURRENT city is the one on their latest
-- order; the product's CURRENT list price is the one on its latest sale.
INSERT INTO {{app}}.customers (org_id, customer_id, name, email, city)
SELECT org_id,
       dense_rank() OVER (PARTITION BY org_id ORDER BY customer_email),
       customer_name, customer_email, customer_city
FROM (
  SELECT DISTINCT ON (org_id, customer_email) org_id, customer_name, customer_email, customer_city
  FROM {{staging}}.order_header_2nf
  ORDER BY org_id, customer_email, order_date DESC, order_id DESC
) latest;

INSERT INTO {{app}}.categories (org_id, category_id, name)
SELECT org_id, dense_rank() OVER (PARTITION BY org_id ORDER BY product_category), product_category
FROM (SELECT DISTINCT org_id, product_category FROM {{staging}}.order_line_2nf) c;

INSERT INTO {{app}}.products (org_id, product_id, category_id, name, list_price)
SELECT p.org_id,
       dense_rank() OVER (PARTITION BY p.org_id ORDER BY p.product_name),
       c.category_id, p.product_name, p.product_price
FROM (
  SELECT DISTINCT ON (l.org_id, l.product_name) l.org_id, l.product_name, l.product_category, l.product_price
  FROM {{staging}}.order_line_2nf l
  JOIN {{staging}}.order_header_2nf h USING (org_id, order_id)
  ORDER BY l.org_id, l.product_name, h.order_date DESC, l.order_id DESC
) p
JOIN {{app}}.categories c ON c.org_id = p.org_id AND c.name = p.product_category;

INSERT INTO {{app}}.orders (org_id, order_id, customer_id, order_date)
SELECT h.org_id, h.order_id, c.customer_id, h.order_date
FROM {{staging}}.order_header_2nf h
JOIN {{app}}.customers c ON c.org_id = h.org_id AND c.email = h.customer_email;

INSERT INTO {{app}}.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT l.org_id, l.order_id, l.line_no, p.product_id, l.quantity, l.product_price
FROM {{staging}}.order_line_2nf l
JOIN {{app}}.products p ON p.org_id = l.org_id AND p.name = l.product_name;
