https://learn-mcp-step-05.shahzaibimtiazalone.workers.dev/mcp

# Step 05 notes: the sales database on Neon, and the normal forms

**Done when** the server answers sales questions from a normalized Neon database through fixed, read-only tools; every company sees only its own rows; the migrations run cleanly on a fresh schema; and the tests show it.

The server is the step 4 server with the notes tools replaced by sales data. Sign-in, companies and roles are unchanged (Better Auth, with the auth data in D1). Business data is in **Neon Postgres**, one database with one schema per step (`step_05`, with `step_05_staging` for the spreadsheet and the in-between forms), so a later step can never break this one while it is graded.

## The tools

| Tool | What it does |
| --- | --- |
| `describe_schema` | Tables, columns, keys, and how many rows the caller's company has. Read from Postgres's own catalogue. |
| `answer_business_question` | One of ten named questions (`monthly_revenue`, `orders_per_month`, `average_order_value`, `top_products`, `slowest_products`, `revenue_by_category`, `best_customers`, `revenue_by_city`, `new_customers_per_month`, `repeat_customers`), each a **fixed** parameterized query. The model sends only a name, `months` (1 to 24) and `limit` (1 to 50). |
| `compare_designs` | Asks the same question of the flat spreadsheet and of the normalized tables (`customer_cities`, `product_prices`, `total_revenue`) and explains the anomaly. |
| `list_company_members` | Kept from step 4: admin-only, shows the role check at work. |

All four are `readOnlyHint: true`. The model can never run SQL of its own.

## From spreadsheet to third normal form (the migrations)

Run with `npm run migrate` (it applies `db/migrations/*.sql` in order, once each, and records them in `step_05.schema_migrations`).

**0001, the flat spreadsheet** (`step_05_staging.flat_sales`). One row per order line, with the customer's and the product's details repeated on every row. A year of made-up sales (320 orders, 632 rows) with the problems real spreadsheets have:

- **Update anomaly.** Three customers moved city part-way through the year, so each appears with two cities. Nothing says which one is right. (Asked of the flat table: `compare_designs` with `customer_cities`.)
- **A second kind of update anomaly.** Every fourth product's price went up 10% in June, so it appears with two prices.
- **Insert anomaly.** You cannot record a new customer or a new product until it has an order line, because the table has no row for "a customer" on its own.
- **Delete anomaly.** Delete a customer's only order and their name, email and city disappear with it.
- **1NF violation.** Three legacy orders put two products in one cell (`Tea; Rice`, quantities `1; 2`), so their price and quantity cannot be multiplied and the spreadsheet total is too low.

**0002, first normal form (1NF).** *Rule:* every cell holds one value; no repeating groups. *Broken by:* the three rows with `'A; B'` cells. *Fix:* `sales_1nf` splits each into one row per product (`unnest` with ordinality), gives each order line a real key `(org_id, order_id, line_no)`, and turns prices and quantities into numbers (632 rows became 635 lines).

**0003, second normal form (2NF).** *Rule:* in a table with a composite key, every other column depends on the whole key. *Broken by:* the order date and the customer's details depend only on `(org_id, order_id)`, so they repeat on every line of an order. *Fix:* `order_header_2nf` (facts about the order) and `order_line_2nf` (facts about one line).

**0004, third normal form (3NF).** *Rule:* no column depends on another non-key column. *Broken by:* the customer's name and city depend on the customer's e-mail, not on the order; a product's category and price depend on the product, not on the order line. *Fix:* `customers`, `categories`, `products`, `orders`, `order_items`. Each fact lives in one table. A customer's city is stored once (their latest), and a product's list price is stored once (its latest).

**A copy on purpose.** `order_items.unit_price` repeats the product's price at the time of sale. That breaks 3NF deliberately: when a product's price goes up next month, last month's orders must still show what the customer paid. (`compare_designs` with `product_prices` shows the products whose price paid differs from today's.)

**Constraints** enforce the rules, and the tests try to break each one: `NOT NULL` everywhere, `CHECK` (positive quantity, non-negative prices, a plausible e-mail, non-empty name), `UNIQUE (org_id, email)` for customers and `(org_id, name)` for products and categories, and foreign keys that all include `org_id`.

```mermaid
erDiagram
    CUSTOMERS ||--o{ ORDERS : places
    ORDERS ||--|{ ORDER_ITEMS : contains
    PRODUCTS ||--o{ ORDER_ITEMS : "is sold as"
    CATEGORIES ||--o{ PRODUCTS : groups
    CUSTOMERS {
        text org_id PK
        int customer_id PK
        text name
        text email "unique per company"
        text city
    }
    CATEGORIES {
        text org_id PK
        int category_id PK
        text name "unique per company"
    }
    PRODUCTS {
        text org_id PK
        int product_id PK
        int category_id FK
        text name "unique per company"
        numeric list_price "price today"
    }
    ORDERS {
        text org_id PK
        int order_id PK
        int customer_id FK
        date order_date
    }
    ORDER_ITEMS {
        text org_id PK
        int order_id PK
        int line_no PK
        int product_id FK
        int quantity "greater than 0"
        numeric unit_price "price paid, a copy on purpose"
    }
```

Every key starts with `org_id`, and every foreign key includes it, so no row can point at another company's row (book lesson 19.7).

## How companies get data

The demo company `stockroom-demo` is loaded by the migrations. The first time any other company calls a data tool, the server copies the demo company's rows into that company (`src/demo-data.ts`): in one transaction, under an advisory lock so several first calls at once copy only once. This is **not a tool**, the model cannot trigger it, and it only ever writes rows for the caller's own company.

## How a tool call reaches the data

`src/db.ts`: one connection per call (Neon's serverless driver over WebSocket), one `READ ONLY` transaction, then close. Inside it, `set_config('search_path', ...)` points at this step's schema and `set_config('app.tenant_id', <company>)` records the caller's company (nothing reads it yet; step 6 builds row-level security on it). Every query **also** says `WHERE org_id = $1`, so the company filter does not depend on a setting. The company always comes from the verified token (step 4), never from tool input; a test checks that no tool has a company, user, schema, table or SQL input.

## Tests

`npm test` (needs `NEON_URL` in `.dev.vars`; a global setup brings a separate `step_05_test` schema up to date, so the tests never touch the live data): 45 tests: 27 sign-in, company and role tests (from step 4, adapted) and 18 new ones on the real database:

- all ten questions return rows; plausible answers (12 months, top products in order, repeat customers have more than one order);
- bad input is refused (unknown question, `limit: 500`, `months: 99`, SQL smuggled in as an extra field never reaches a query);
- `compare_designs` finds exactly the three moved customers, the repriced products and the three legacy rows;
- constraints reject bad rows; the migrations leave no orphan order lines; the legacy rows were split;
- **isolation:** Carol's order lines are multiplied by 100 behind the server's back: her totals change, Dave's and the demo company's do not; Erin's rows are deleted: Frank still sees 635; three first calls at once copy the sample data once;
- the connection is read-only (an `INSERT` inside a tool transaction is refused), the settings last only for the transaction, and unsafe schema names and company ids are refused.

## Choices and honest notes

- **One Neon database, a schema per step.** No per-step Neon branches (decided with the learner). Same isolation purpose, less to manage.
- **One shared auth database for steps 5 to 20** (`learn-mcp-auth`, D1) and one shared auth secret, so a person signs up once and sees the same company in every step. Each step is still its own Worker with its own URL; tokens are only valid for the URL they were issued for.
- **Speed.** Each tool call opens a fresh WebSocket to Neon, so a call takes about 2 to 3 seconds (the very first call of a new company about 8, because it copies the sample data). Step 6 adds Hyperdrive, which keeps connections warm.
- **The spreadsheet is the same for every company.** Real spreadsheets would be uploaded per company; step 12 (bulk imports with Queues) does that.
- **Not done here:** row-level security (step 6), writes and transactions (step 6), per-tool scopes (step 16).

## Run it

```bash
cd step-05-relational-databases
npm install
cp .dev.vars.example .dev.vars     # fill in BETTER_AUTH_SECRET and NEON_URL (a bootcamp-only Neon project)
npm run migrate                    # creates schema step_05 in Neon (re-run is safe)
npm run typecheck && npm test
npx wrangler d1 migrations apply AUTH_DB --local && npm run dev
```

Production: `npx wrangler secret put BETTER_AUTH_SECRET`, `npx wrangler secret put NEON_URL`, then `npm run deploy`. The D1 database is shared (created once with `npx wrangler d1 create learn-mcp-auth`).

## Try in Claude or ChatGPT

Add `https://learn-mcp-step-05.shahzaibimtiazalone.workers.dev/mcp`, sign in, then ask:

1. "Describe the sales database and explain why it is split into five tables."
2. "What was our revenue each month? Which three products sell best? Who are our best customers?"
3. "Why did the old spreadsheet show Indus Mart in two different cities? Show me with compare_designs."
4. "Why is the spreadsheet total revenue lower than the database total?"

## What went wrong on the way

- The first test run showed `Network connection lost` errors from idle Neon connections. A connection pool with no `error` listener turns that into a crash, so `src/db.ts` now handles it.
- My "Erin" test deleted her rows before the first call that creates them, then looked at a database that had been seeded afterwards. A test that sets up data behind the server's back must do it after the server has made its own.
