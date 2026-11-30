https://learn-mcp-step-06.shahzaibimtiazalone.workers.dev/mcp

# Step 06 notes: production data tools on Neon (Hyperdrive, writes, row-level security)

**Done when** the server reaches Neon through Hyperdrive as a least-privilege role; it lists and summarizes orders and records a new one in a transaction; the **database itself** keeps each company's rows apart (so a query that forgets its company filter still cannot leak); and a data matrix test proves it, including against deliberately broken tables.

Everything from step 5 still works. Step 6 changes how the data is reached and adds the production tools.

## What changed

| Area | Step 5 | Step 6 |
| --- | --- | --- |
| Connection | Neon serverless driver, new WebSocket per call, as the **owner** | `pg` through **Hyperdrive**, as the least-privilege role `stockroom_app` |
| Isolation | Every query says `WHERE org_id = $1` | The same, **plus row-level security** in the database |
| Tools | `describe_schema`, `answer_business_question`, `compare_designs`, `list_company_members` | those, plus `list_customers`, `list_products`, `list_orders`, `get_sales_summary`, `create_order` |
| Secrets in the Worker | `NEON_URL` (the owner's) | none for the database: Hyperdrive holds the app role's password; the owner's never leaves your machine |

## Two roles

- **The owner** (`neondb_owner`) runs migrations. It can change the schema and has `BYPASSRLS` (Neon's default for the owner). Its connection string lives only in your `.dev.vars`.
- **`stockroom_app`** is what the Worker uses. Created by migration 0005 with `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`; `npm run create-role` then gives it a random password (saved as `APP_DATABASE_URL` in `.dev.vars`). It has `SELECT/INSERT/UPDATE/DELETE` on the five business tables, `SELECT` on the staging tables, and **no** `TRUNCATE`, `REFERENCES`, `TRIGGER` or schema rights.

## Hyperdrive

Created with `npx wrangler hyperdrive create learn-mcp-step-06 --connection-string=<app role URL> --caching-disabled` and bound as `HYPERDRIVE`. It points at Neon's **direct** host (not the `-pooler` one), because Hyperdrive does its own pooling: a Worker request borrows a warm connection near Neon instead of opening a new one across the internet.

**Why caching is off.** Hyperdrive's cache stores query results keyed by the SQL text and parameters. Row-level security makes the same SQL (`SELECT * FROM customers`) return different rows for different companies, depending on a setting the cache cannot see. With caching on, company B could be handed company A's cached answer. Writes are never cached either, but reads are the danger, so caching is off for this database (book lesson 19.9).

**How to confirm requests used it.** `npx wrangler hyperdrive get f6dcb522b97c4b0183ded275e9341851` shows the config (origin, caching disabled). In the Cloudflare dashboard, **Storage and databases, Hyperdrive, learn-mcp-step-06, Metrics** shows connections and queries rising as you use the tools in Claude. In code, `env.HYPERDRIVE.connectionString` is a local address Hyperdrive gives the Worker (not Neon's), and the Worker has no Neon password.

## Row-level security

`db/migrations/0005_row_level_security.sql`, on every table with an `org_id`:

```sql
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON orders FOR ALL TO stockroom_app
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
```

- `USING` decides which rows a query can see (and update or delete). `WITH CHECK` decides which rows can be written, so a company cannot insert or move a row into another company.
- `FORCE` applies the policy even to the table owner. `current_setting(..., true)` is `NULL` when nothing is set, and `org_id = NULL` is never true, so **a connection with no company set sees nothing and writes nothing**.
- `forTenant(config, orgId, { write? }, work)` in `src/db.ts` is the only way tools reach the database. It opens a transaction and calls `set_config('app.tenant_id', $1, true)` with the company **from the verified token** (as a parameter, transaction-local), then runs the tool's queries and commits. Read tools run with the transaction set to read-only. Every tool uses it.
- Every query **still** says `WHERE org_id = $1`: the filter in the query keeps results correct and fast, and the policy is the safety net for the day someone forgets it.

**One deliberate exception: the sample data.** A new company gets a copy of the demo company's rows (`src/demo-data.ts`). Reading another company's rows is exactly what RLS forbids, so the demo company has a `SELECT`-only policy that is true **only while a transaction has set `app.seeding = 'on'`**. Only the seeding code sets it, no tool does, and it can never write. Outside of seeding, even the demo rows are invisible (a test checks this).

## Closing the gaps from lesson 19.10

| Gap | What I did |
| --- | --- |
| "Not found" tells you another company's row exists | `create_order` gives the same message for a customer or product that does not exist and one that belongs to another company; a test compares the two |
| `SECURITY DEFINER` functions run as their owner and skip RLS | None exist in the schemas, and the app role has `EXECUTE` on none; a structural test fails if one appears |
| Views and materialized views skip RLS | None exist; the same test fails if one appears |
| `TRUNCATE` ignores RLS | The app role has no `TRUNCATE` (tested with `has_table_privilege` and an actual attempt) |
| Rows in logs and errors | Database errors are logged without SQL or parameters and the model gets one plain message; a test checks no connection detail reaches the model |
| The app role could bypass or relax the rules | `rolbypassrls`, `rolsuper`, `rolcreatedb`, `rolcreaterole` are all false, and attempts to `ALTER ROLE`, `SET ROLE`, `DISABLE ROW LEVEL SECURITY`, `CREATE POLICY`, `DROP` and `CREATE TABLE` are refused |

## The tools

- `list_customers`, `list_products`: find the ids the other tools need. Search text is escaped so `%` and `_` match themselves.
- `list_orders`: filters `from`, `to`, `customerId`, `productId`, and **keyset pagination**: newest first, ordered by `(order_date, order_id)`, with an opaque `nextCursor` holding the last position. It does not skip or repeat rows when new orders arrive (unlike `OFFSET`). A made-up cursor gets a message that says to start again without one.
- `get_sales_summary`: by month, product or customer, over the last N months, plus `totalRevenue` for the **whole** period (so a "top 3" still reports the true total).
- `create_order`: `customerId`, 1 to 20 lines of `productId` and `quantity`, optional date. In **one transaction**: take a per-company advisory lock (so two orders at the same time cannot get the same number), check the customer and every product exist in this company, insert the order and its lines, copying each product's current list price into `unit_price` (the copy kept on purpose from step 5). Any problem rolls everything back. Annotations: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, and the description says to call it once per order and only when the user clearly asked.

## Tests

`npm test` needs `NEON_URL` and `APP_DATABASE_URL` in `.dev.vars` and takes about ten minutes, because each call really crosses to Neon. A global setup brings a separate `step_06_test` schema up to date and clears old test companies.

- `auth.spec.ts`: sign-in, tokens, companies and roles (from step 4).
- `data.spec.ts`: the step 5 tools and migrations on the new connection, plus `forTenant` (read-only for reads, rolls back failed writes, settings last only for the transaction).
- `orders.spec.ts` (14): customer and product lookups; paging through all 320 orders with no gaps or repeats; filters; totals; the summary totals; `create_order` end to end (order number, price copy, price paid does not change when the list price does, all-or-nothing, input validation, concurrent orders, another company's ids look like missing ones).
- `rls.spec.ts` (15), **the data matrix** (lesson 19.12): acting as company A, on **every** table, checks that with no company nothing is visible, no other company's rows are visible, they cannot be updated, deleted or moved into, and rows cannot be inserted for them. It runs both ways (A against B, B against A), plus structural checks (forced RLS, no views, no `SECURITY DEFINER`, no `TRUNCATE`, no bypass), plus tool-level checks (a recognisable row of Bob's never appears in any of Alice's tool results, and even a deliberately unfiltered `SELECT` returns only the caller's rows).
- **Planted bugs the matrix must catch** (made in a scratch schema, removed afterwards): a table with no RLS, a policy that says `USING (true)`, and an `INSERT` policy with `WITH CHECK (true)`. The matrix reports each one, and a view and a `SECURITY DEFINER` function are caught by the structural check. The planted "tool with no `WHERE`" is the unfiltered `SELECT` above: with RLS it is harmless, and on the table without RLS the matrix flags the leak.

## Choices and honest notes

- **No Neon branches.** One database, one schema per step (decided with the learner). So "a dev branch from production" is replaced by the throwaway test schema `step_06_test` and `npm run migrate -- --schema <name>`.
- **Speed.** A tool call takes about 2 to 4 seconds from Pakistan, mostly the distance to Neon (US East). Hyperdrive removes connection set-up but cannot shorten the distance. A Neon region nearer to you would help; I did not move the database.
- **`create_order` has no idempotency key.** If a client retries a timed-out call it can create the order twice. A request id would fix it (step 16 covers confirmations and retries).
- **The date of "today"** comes from the Worker's clock, in UTC.
- **Still open:** per-tool scopes (step 16), importing a company's own spreadsheet (step 12).

## Run it

```bash
cd step-06-neon-production
npm install
cp .dev.vars.example .dev.vars     # fill in BETTER_AUTH_SECRET and NEON_URL (the OWNER string)
npm run migrate                    # schema step_06, including the role and the policies
npm run create-role                # gives stockroom_app a password; saves APP_DATABASE_URL in .dev.vars
npx wrangler hyperdrive create learn-mcp-step-06 --connection-string="<APP_DATABASE_URL>" --caching-disabled
npm run typecheck && npm test
```

Production: put the Hyperdrive id in `wrangler.jsonc`, `npx wrangler secret put BETTER_AUTH_SECRET`, `npm run deploy`.

## Try in Claude or ChatGPT

Add `https://learn-mcp-step-06.shahzaibimtiazalone.workers.dev/mcp`, sign in, then ask:

1. "List my orders from the last two weeks, newest first, and then show me the next page."
2. "Which customers bought the most this year? Give me a summary by month too."
3. "Find the customer Indus Mart and the product Black Tea, and record an order for 3 of them." (Check the total, then ask for the new order in the list.)
4. "Record an order for customer 99999." (A clear error that says to use list_customers.)

## What went wrong on the way

- My first matrix opened a new database connection for every check and timed out. One connection with a savepoint per check, and several statements in one round trip, brought it from minutes to about a minute.
- A policy with only `USING` is **not** a bug for `FOR ALL`: Postgres reuses it as `WITH CHECK`. So the planted "missing WITH CHECK" bug had to be an `INSERT` policy with `WITH CHECK (true)`, not a missing clause. Worth knowing before you write the lesson's exercise.
- `SET LOCAL transaction_read_only = on` can be switched on **after** the sample data was copied in the same transaction, which is what lets one transaction seed a new company and then run a read-only tool.
