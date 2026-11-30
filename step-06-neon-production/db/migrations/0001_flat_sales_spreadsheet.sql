-- 0001: the messy spreadsheet.
--
-- Stockroom's customers send their sales history as ONE flat spreadsheet: one row per
-- order line, repeating the customer's details and the product's details on every row.
-- We load it as-is into a "staging" schema. Every column is plain text or a date, the way
-- a spreadsheet import arrives. The next migrations clean it up, one normal form at a time.
--
-- {{app}} and {{staging}} are replaced by the migration runner (scripts/migrate.ts) with this
-- step's schema names, so each step has its own copy and never breaks an earlier step.

CREATE SCHEMA IF NOT EXISTS {{app}};
CREATE SCHEMA IF NOT EXISTS {{staging}};

CREATE TABLE {{staging}}.flat_sales (
  line_id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id           text NOT NULL,   -- the company that owns this row (the tenant)
  order_id         integer NOT NULL,
  order_date       date NOT NULL,
  customer_name    text NOT NULL,
  customer_email   text NOT NULL,
  customer_city    text NOT NULL,
  product_name     text NOT NULL,   -- a few legacy rows hold SEVERAL values here, e.g. 'Tea; Rice'
  product_category text NOT NULL,
  product_price    text NOT NULL,
  quantity         text NOT NULL
);
CREATE INDEX flat_sales_org_idx ON {{staging}}.flat_sales (org_id);

-- A year of made-up sales for a demo company called 'stockroom-demo'. The numbers are made by a
-- fixed formula (hashtext), so every database gets exactly the same rows.
--
-- The data has the problems real spreadsheets have, on purpose:
--   * three customers moved city part-way through the year, so they appear with two cities;
--   * every fourth product went up 10% in June, so it appears with two prices;
--   * about six legacy orders squeeze two products into one cell ('Tea; Rice' and '1; 2').
WITH cust(i, name, email, city, new_city) AS (VALUES
  (1,  'Karachi Foods',          'orders@karachifoods.example',   'Karachi',    NULL),
  (2,  'Lahore Traders',         'buy@lahoretraders.example',     'Lahore',     NULL),
  (3,  'Indus Mart',             'hello@indusmart.example',       'Hyderabad',  'Karachi'),
  (4,  'Punjab Wholesale',       'sales@punjabwholesale.example', 'Faisalabad', NULL),
  (5,  'Sialkot Supplies',       'info@sialkotsupplies.example',  'Sialkot',    NULL),
  (6,  'Peshawar Provisions',    'stock@peshawarprov.example',    'Peshawar',   NULL),
  (7,  'Quetta General Store',   'shop@quettageneral.example',    'Quetta',     'Karachi'),
  (8,  'Multan Retail',          'team@multanretail.example',     'Multan',     NULL),
  (9,  'Gujrat Grocers',         'buy@gujratgrocers.example',     'Gujrat',     NULL),
  (10, 'Rawalpindi Depot',       'depot@rawalpindi.example',      'Rawalpindi', NULL),
  (11, 'Bahawalpur Bazaar',      'bazaar@bahawalpur.example',     'Bahawalpur', 'Multan'),
  (12, 'Islamabad Essentials',   'hi@isbessentials.example',      'Islamabad',  NULL),
  (13, 'Sukkur Stores',          'stores@sukkur.example',         'Sukkur',     NULL),
  (14, 'Larkana Lane',           'lane@larkana.example',          'Larkana',    NULL),
  (15, 'Abbottabad Traders',     'trade@abbottabad.example',      'Abbottabad', NULL),
  (16, 'Mardan Mart',            'mart@mardan.example',           'Mardan',     NULL),
  (17, 'Sargodha Super Store',   'super@sargodha.example',        'Sargodha',   NULL),
  (18, 'Kasur Kitchen Supplies', 'kitchen@kasur.example',         'Kasur',      NULL),
  (19, 'Okara Outlet',           'outlet@okara.example',          'Okara',      NULL),
  (20, 'Jhelum Junction',        'junction@jhelum.example',       'Jhelum',     NULL),
  (21, 'Gwadar Goods',           'goods@gwadar.example',          'Gwadar',     NULL),
  (22, 'Murree Mini Market',     'mini@murree.example',           'Murree',     NULL),
  (23, 'Chakwal Choice',         'choice@chakwal.example',        'Chakwal',    NULL),
  (24, 'Dera Daily Needs',       'daily@dera.example',            'Dera Ghazi Khan', NULL),
  (25, 'Swat Stockists',         'stock@swat.example',            'Mingora',    NULL)
),
prod(i, name, category, price) AS (VALUES
  (1,  'Black Tea 450g',        'Beverages',     5.20),
  (2,  'Green Tea 100 bags',    'Beverages',     4.10),
  (3,  'Mango Juice 1L',        'Beverages',     1.80),
  (4,  'Mineral Water 12-pack', 'Beverages',     3.60),
  (5,  'Salted Chips 12-pack',  'Snacks',        6.40),
  (6,  'Masala Biscuits 24-pack','Snacks',       7.10),
  (7,  'Roasted Peanuts 1kg',   'Snacks',        8.30),
  (8,  'Chocolate Wafers',      'Snacks',        2.20),
  (9,  'Dish Soap 750ml',       'Household',     2.90),
  (10, 'Laundry Powder 2kg',    'Household',     7.80),
  (11, 'Floor Cleaner 1L',      'Household',     3.40),
  (12, 'Trash Bags 30-pack',    'Household',     2.60),
  (13, 'Notebook A4 (5-pack)',  'Stationery',    4.50),
  (14, 'Ballpoint Pens (20)',   'Stationery',    3.10),
  (15, 'Marker Set',            'Stationery',    5.70),
  (16, 'Printer Paper 500 sheets','Stationery',  6.90),
  (17, 'Shampoo 400ml',         'Personal Care', 4.80),
  (18, 'Hand Wash 500ml',       'Personal Care', 2.40),
  (19, 'Toothpaste 150g',       'Personal Care', 1.90),
  (20, 'Bath Soap (6-pack)',    'Personal Care', 3.30),
  (21, 'Basmati Rice 5kg',      'Pantry',        11.50),
  (22, 'Cooking Oil 3L',        'Pantry',        9.80),
  (23, 'Sugar 1kg',             'Pantry',        1.30),
  (24, 'Wheat Flour 10kg',      'Pantry',        8.60)
),
ord AS (
  SELECT g AS order_id,
         1 + abs(hashtext('c' || g)) % 25                      AS ci,
         DATE '2025-12-01' + (abs(hashtext('d' || g)) % 365)   AS d,
         1 + abs(hashtext('n' || g)) % 3                       AS n
  FROM generate_series(1, 320) AS g
),
line AS (
  SELECT o.order_id, o.ci, o.d, k,
         1 + abs(hashtext('p' || o.order_id || '-' || k)) % 24 AS pi,
         1 + abs(hashtext('q' || o.order_id || '-' || k)) % 5  AS qty
  FROM ord o, LATERAL generate_series(1, o.n) AS k
),
full_line AS (
  SELECT l.order_id, l.d, l.k,
         c.name AS cname, c.email,
         CASE WHEN c.new_city IS NOT NULL AND l.d >= DATE '2026-05-01' THEN c.new_city ELSE c.city END AS city,
         p.name AS pname, p.category,
         CASE WHEN p.i % 4 = 0 AND l.d >= DATE '2026-06-01' THEN round(p.price * 1.10, 2) ELSE p.price END AS price,
         l.qty
  FROM line l
  JOIN cust c ON c.i = l.ci
  JOIN prod p ON p.i = l.pi
),
merged AS (
  -- legacy orders: lines 1 and 2 share one row, with '; ' between the values
  SELECT order_id, d, cname, email, city,
         string_agg(pname,       '; ' ORDER BY k) AS pname,
         string_agg(category,    '; ' ORDER BY k) AS category,
         string_agg(price::text, '; ' ORDER BY k) AS price,
         string_agg(qty::text,   '; ' ORDER BY k) AS qty,
         min(k) AS k
  FROM full_line
  WHERE order_id % 53 = 0 AND k <= 2
  GROUP BY order_id, d, cname, email, city
  UNION ALL
  SELECT order_id, d, cname, email, city, pname, category, price::text, qty::text, k
  FROM full_line
  WHERE NOT (order_id % 53 = 0 AND k <= 2)
)
INSERT INTO {{staging}}.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, product_price, quantity)
SELECT 'stockroom-demo', order_id, d, cname, email, city, pname, category, price, qty
FROM merged
ORDER BY order_id, k;
