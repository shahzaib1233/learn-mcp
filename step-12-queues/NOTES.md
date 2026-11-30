https://learn-mcp-step-12.shahzaibimtiazalone.workers.dev/mcp

# Step 12 notes: background bulk order imports with Queues

**Done when** an admin can hand the server a CSV of orders, get an import id back at once, and then watch the orders appear in the background: good rows become orders, bad rows are listed with the reason, a retried batch never makes a duplicate, and a person who is removed or demoted mid-import stops the rest of it.

## Queues in plain words

- **Producer and consumer.** The *producer* (the `bulk_import_orders` tool) puts messages on a queue and moves on. The *consumer* (this same Worker's `queue()` handler, `src/queue.ts`) is woken up by Cloudflare with a batch of messages, some time later, and does the work. The tool never waits for the orders.
- **Batching.** The CSV is cut into batches of **50 rows**, one message each. The consumer is given up to 5 messages per run (`max_batch_size: 5`, or whatever has arrived after 2 seconds).
- **At-least-once delivery.** Cloudflare promises a message is delivered *at least* once, not exactly once. The same batch can arrive twice (a retry after a timeout, a duplicate delivery). So the consumer has to be safe when run twice. That is the main design idea of this step.
- **Retries and the dead-letter queue.** If the handler throws, the message is delivered again (`max_retries: 3`), after a delay that grows (5, 10, 20, 40, then at most 60 seconds). After the last retry it is moved to **`order-imports-dlq`**, the dead-letter queue, so one broken message cannot block the others or be lost silently.
- **Not a database.** A queue message is a note to the worker, not a record. The record of the import lives in Neon (`imports`, `import_rows`).

## What was built

| Piece | Where |
| --- | --- |
| Queues `order-imports` and `order-imports-dlq` (created with `wrangler queues create`), bound as producer and consumers | `wrangler.jsonc` |
| `bulk_import_orders` (admins only): checks the CSV, writes the `imports` row, sends the batches, answers with the import id | `src/server.ts`, `src/imports.ts` |
| `get_import_status` (read-only): done, failed (first 10 reasons and line numbers, "and N more"), not yet processed, finished | `src/server.ts`, `src/imports.ts` |
| The CSV reader, the limits and the fingerprint | `src/csv.ts` |
| The consumer and the dead-letter handler | `src/queue.ts` |
| `imports` and `import_rows` tables with forced row-level security | `db/migrations/0010_imports.sql` |

### The CSV

`customer_email,product_name,quantity,order_date`, then **one order with one product per line**; `order_date` may be empty (today). Limits: **500 lines and 60,000 bytes** (so about 10 batches), checked *before* anything is queued, with a message saying what to fix (wrong header, quote never closed, too many lines…). The reader handles quoted fields with commas, doubled quotes, Windows line endings and the byte order mark Excel adds. Nothing in the text is ever run: `=1+1` is just text. Sending the **exact same CSV twice** returns the first import (`alreadyImported: true`) instead of starting another.

### The message

```json
{ "envelope": { "orgId": "…", "userId": "…", "requestId": "…" }, "importId": "…32 hex…", "batch": 0, "rows": [ { "row": 1, "customer_email": "…", "product_name": "…", "quantity": "3", "order_date": "" } ] }
```

The envelope is the step 7 one and nothing else: no role, no token. The consumer reads the company and person from it and from nowhere else, and checks the whole message against a **strict** schema; anything that is not exactly this shape is dropped (acknowledged and ignored), because retrying a message that can never be understood only wastes time.

## How the consumer stays safe

For each message, in this order:

1. **Shape.** Strict schema, then the tenant envelope check. Wrong shape: dropped.
2. **Authority, now.** The person's role is read from the membership table *now*, not trusted from when the import started. Not a member any more, or no longer an admin: the import is marked **refused** with a plain reason ("The person who started this import is no longer an admin, so it was stopped"), nothing is written, and the status tool shows the reason. Later batches of the same import find it already refused and do nothing.
3. **Ownership.** The `imports` row must exist in that company, started by that person. A message naming another company, another person or an invented import id is dropped, and nothing is written for anyone.
4. **The work, in one transaction in the company's own database** (through the tenant router, so row-level security applies and an enterprise company's work goes to its own database).

### Idempotency: why a second delivery changes nothing

Two layers, both tested:

- **`import_rows`** records every row that has been dealt with, keyed `(company, import id, row number)`. The batch first looks up which of its rows are already there and skips them.
- **The order itself** is made with the request id `i<importId>r<rowNumber>` in `orders.request_id`, which has a unique index (step 11, migration 0009). Even if two copies of a batch run at the same moment, the database refuses a second order for the same row. A lock per company (the same one `create_order` uses) keeps the order numbers from clashing.

"Rows done" is *counted* from `import_rows`, never added up in a counter, so a retry cannot count a row twice.

### What is retried and what is not

| Problem | What happens | Why |
| --- | --- | --- |
| A bad row (wrong email, unknown customer, quantity 0, bad date, wrong number of fields) | Recorded as **failed with its reason**; the rest of the batch carries on | Retrying would fail the same way |
| A message that is not ours, or names the wrong company or person | **Dropped** (acknowledged, nothing written) | Retrying cannot fix it |
| The person is gone or demoted | Import **refused** with a reason | A decision, not a failure |
| The database cannot be reached, the router cannot find the company's database | **Thrown, so the message is retried** with a growing delay | It may work later |
| Retries used up | Moved to **`order-imports-dlq`**; its handler marks the batch's rows failed ("could not be processed after several tries; import these rows again") so the import still ends | Nobody waits forever on `finished` |

The dead-letter handler runs as the Worker itself (nobody is acting), does only that one small thing, and only inside the company in the envelope, after checking the import belongs to that company and person.

## Tenant isolation

Every message carries the envelope; the consumer re-checks it; rows are written through `forTenant` with row-level security, so even a bug could not write into another company (the forged-message tests plant exactly that, with another company's id, another person, and an invented import id, and nothing is written). `get_import_status` shows only *your own* imports, and gives the same answer ("You have no import with that id") for an id that does not exist, one in another company, and one started by another admin of your company. The queue itself is shared by all companies, which is fine only because **no message is trusted for anything but being a note**: the company is re-verified from the database, not from the queue.

## Tests

**A full run passes: 270 tests**: 236 in the Workers runtime (real Neon, real Durable Objects, and a real queue) and 34 widget tests. A live check on the deployed Worker: an import of two bad lines was taken off the queue and both rows were recorded as failed with their reasons.

`test/csv.spec.ts` (the reader, limits, fingerprint, and each row mistake) and `test/imports.spec.ts` (the tools, a real import through the real queue from start to finish, the consumer one message at a time, the dead-letter queue). The tests that need to control exactly what is delivered use the test runtime's `createMessageBatch` / `getQueueResult`, so they can check "acknowledged" and "retried" for each message. Highlights:

- a CSV with 6 kinds of bad row finishes with 2 orders and 6 reasons, and the orders have the **current prices**, the given date or today;
- a 120-row file becomes 3 batches, **120 rows counted once each**, with no gaps in order numbers;
- 25 failures are summarized as 10 and "and 15 more";
- the same message delivered twice, and **at the same moment**, makes no duplicate;
- forged messages (other company, other person, invented import id, extra fields, junk) change nothing;
- a person who has left, or been demoted, stops the import (refused, with the reason, nothing created);
- a database failure is retried; a dead letter marks its rows failed and a second delivery of it changes nothing.

## Choices and honest notes

- **Rows are batched by the producer in 50s, but the consumer works one message at a time.** A message is one transaction, so a failure rolls back only that batch.
- **A batch is all-or-nothing for the infrastructure, row-by-row for the data.** A bad row never fails a batch; a lost database connection fails the batch and it is retried whole.
- **One order per line.** An order with several products would need a grouping column; the format stays simple on purpose.
- **Order numbers are per company and numbered one after another**, so the consumer takes the company's order lock for the batch (the same one `create_order` uses). Batches of one company are therefore processed one at a time; that is fine for the sizes here.
- **Free plan.** Cloudflare Queues are available on the free plan with a small daily limit on operations; this is enough for the bootcamp, and a very large import should be split.
- **Idempotent tool call.** The tool is marked `idempotentHint: true` because sending the same CSV again returns the first import. A CSV with one changed character is a different import.

## Looking ahead: file uploads

Here the CSV travels as text inside the tool call, so it passes through the model's context and must stay small (hence 500 lines and 60 KB). MCP's File Uploads extension is an experimental draft: the server would hand the client an *upload target* (typically a pre-signed URL), and the client would send the file straight there over HTTPS, so the bytes never pass through the model. `bulk_import_orders` would then change like this: a first tool call (say `start_import_upload`) would record an `imports` row in state "waiting for file" and return a pre-signed **Cloudflare R2** upload URL for an object under the key `org:<orgId>:imports/<importId>.csv` (company in the key, as with every key in this bootcamp); R2 would tell the Worker (an event notification onto a queue) when the file arrived; and the *consumer* would stream the file from R2, check it, split it into batches itself and send those to `order-imports`. The limit would move from 500 lines to the size the consumer can stream, the tenant check would be the same (the key must start with the company's prefix), and the rest of this step, the batches, the idempotency and the status tool, would not change at all. I kept this step's size limit and did not build it because clients do not support the extension yet.

## Run it

```bash
cd step-12-queues
npm install
cp .dev.vars.example .dev.vars          # then fill in your values (it stays out of git)
npx wrangler queues create order-imports
npx wrangler queues create order-imports-dlq
npm run migrate:all                      # adds imports and import_rows (migration 0010)
npm run build && npm run typecheck && npm test
npm run deploy
```

## Try in Claude or ChatGPT

Add `https://learn-mcp-step-12.shahzaibimtiazalone.workers.dev/mcp`, sign in (you are an admin of your own company), and say:

> Import these orders and tell me how it went:
>
> ```
> customer_email,product_name,quantity,order_date
> <an email from list_customers>,Black Tea 450g,3,2026-11-01
> <the same email>,Sugar 1kg,2,
> nobody@nowhere.example,Sugar 1kg,1,
> <the same email>,Unicorn Food,1,
> <the same email>,Sugar 1kg,0,
> not-an-email,Sugar 1kg,1,
> <the same email>,Sugar 1kg,1,2026-02-31
> ```

(First ask "List my customers" to get a real email.) Expect an import id at once, then `get_import_status` showing 2 done and 5 failed with the reason for each line. Then try: sending the same CSV again ("already imported"); a CSV with a wrong header; and "import 600 orders" (too many lines).

**Where to look at the queues:** Cloudflare dashboard, **Storage and Databases**, **Queues** (the menu names move around from time to time): you will see `order-imports` and `order-imports-dlq`, with their consumers, message backlog and recent activity. `npx wrangler queues info order-imports` prints the same from the command line, and `npx wrangler tail learn-mcp-step-12` shows each batch as it is processed (the log lines carry only counts and reasons, never the rows).

## What went wrong on the way

- **A test that tested nothing.** My tests made several imports from the same CSV. Sending the same CSV twice returns the first import *by design* and sends no message, so the "forged message" and "refused import" tests were quietly being given an empty list. I caught it because one test failed with "expected 1 acknowledgement, got 0"; every prepared CSV in the tests is now different, and the tests assert they got a message to deliver.
- **The router's cache hid my test.** The retry test points a company at a database the server does not know, but the company's tier had already been cached as "shared" by an earlier call, so the batch simply worked. The test now makes no call first.
- **A blank line that was not blank.** A line holding only spaces became a one-field row and the error said "header must be exactly…" for an empty file. Lines with only spaces are now ignored like blank lines.
- **The test harness does not report the retry delay,** so the delay (5, 10, 20, 40, 60) is a small function that is tested on its own.
