https://learn-mcp-step-11.shahzaibimtiazalone.workers.dev/mcp

# Step 11 notes: per-user state in a Durable Object

**Done when** a person can build an order over several messages (a draft kept for them alone), submit it so it becomes one real order even if submitted twice, hit a clear rate limit after 20 changes in a minute, and have an abandoned draft cleaned up after a day; with the state in a Durable Object named from the verified company and user, and the `/mcp` handler still stateless.

## Durable Objects in plain words

- **Naming.** A Durable Object is chosen by a *name*. Every request for the same name goes to the same single object, wherever the Worker copy that asked is running. Here the name is `org:<orgId>:user:<userId>`, built by `tenantObjectName()` (step 7) from the verified token, never from tool input. The same user id in two companies gives two names, so two objects (a test shows they never share state).
- **Storage.** Each object has its own small, private storage (SQLite-backed, the kind the free plan allows). It is strongly consistent and survives the object being removed from memory.
- **Consistency.** All calls to one object run **one at a time**. That is what a stateless Worker and Workers KV cannot give: KV can take up to a minute to show a write elsewhere and has no atomic "read, change, write". With an object, ten adds at the same moment all count, and 40 calls at once cannot slip more than 20 past a limit of 20 (both tested).
- **Alarms.** An object can ask to be woken at a time. It is woken even if it has been idle and out of memory.
- **When no requests arrive** the object is not running: Cloudflare removes it from memory after a short idle time and nothing is billed. Its storage stays. The next request, or its alarm, starts it again. So the draft survives, and so does the alarm that will clean it up.
- **Not the old McpAgent pattern.** In `McpAgent`, each MCP *session* was a Durable Object that also ran the MCP server. Here `/mcp` is still the stateless `createMcpHandler` (any Worker copy answers any request, nothing about a person is kept in the Worker), and the object holds only *this user's* own state, reached from the tools. A person's state is by user, not by session: it is the same across chats and clients, and it outlives any connection.

## What was built

| Piece | Where | What it does |
| --- | --- | --- |
| `UserState` | `src/user-state.ts` | One object per user per company: `getDraft`, `addLine`, `clearDraft`, `takeToken` (the rate limit) and `alarm` |
| Binding and migration | `wrangler.jsonc` | `USER_STATE` bound to `UserState`, migration `v1` with `new_sqlite_classes` |
| The name | `src/index.ts` | `env.USER_STATE.idFromName(tenantObjectName(context))`, from the verified company and user |
| Draft tools | `src/draft.ts`, `src/server.ts` | `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` |
| Request ids | `db/migrations/0009_order_request_id.sql`, `src/orders.ts` | An order can remember the draft it came from; the database refuses a second order with the same one |
| Rate limit | `src/server.ts` (`enforceRate`) | Checked at the start of **every** write tool |

## The draft

- **What the object keeps:** the customer, the products and quantities, a `submissionId`, and two times. **Only ids**: names and prices are looked up in Neon when the draft is viewed or submitted, so a draft never shows a stale name or price (and a product that disappeared is shown as "no longer exists").
- **`add_to_draft`** checks the customer and product exist in the caller's company (the same messages as `create_order`), then adds in the object. A draft is for **one customer**: adding for another is refused with "call `clear_draft` first". Adding a product already in the draft adds up its quantity (at most 1,000 a line, 20 products a draft). Several calls at once add up correctly.
- **`view_draft`** (read-only) shows the lines with names, current prices and the total. **`clear_draft`** throws the draft away.
- **`submit_draft`** creates one order in one transaction with the **current** prices (the step 5 copy kept on purpose), and **clears the draft only after the order is saved**.

### Submitting twice never makes two orders

The hard case: the order is saved but the draft is not cleared (a crash, a timeout), and the person submits again. So each draft has a `submissionId`, and `create_order`'s logic stores it on the order as `request_id` (a unique index, per company). A second submit with the same draft finds the existing order and returns it (`replayed: true`) instead of making another. Tested three ways: the draft put back after a successful submit; two submits at the same moment; and a bad request id refused by the database. `create_order` itself still has no such protection (step 16 adds confirmations).

## The rate limit

At most **20 write calls per person per minute**, a *sliding* window kept in the person's object (20 calls at the end of one minute and 20 at the start of the next are refused). It is checked at the start of every tool that changes anything: `create_order`, the four draft tools that write, `update_company_settings`, `update_company_playbook`, `invite_member`, `remove_member` and `add_policy_document` (checked **before** the model call that embeds the text, so a flood does not spend Workers AI). Reading is never limited.

When it is used up, the tool answers with a normal tool error the model can act on: "Too many changes in a short time: the limit is 20 changes per minute for each person. Nothing was changed. Wait N second(s), then try again." N is how long until the oldest call leaves the window. Refused calls are not counted, each person has their own count, and an admin tool called by a member still gets its 403 first (the role is checked before the limit).

## The alarm

Every `add_to_draft` sets (and moves) an alarm 24 hours ahead. When it goes off, a draft not touched for 24 hours is deleted; a draft touched more recently gets a new alarm for when it will be a day old; and old rate-limit entries are dropped. With nothing left to clean, no new alarm is set, so an idle user costs nothing. Tests age a draft, run the alarm, and check it is deleted, that a younger draft is kept with the alarm moved, and that nothing is left in storage.

## Tests

**257 tests pass**: 223 in the Workers runtime (13 files, real Neon and real Durable Objects) and 34 widget tests.

`npm test`: the Worker suite (against real Neon and real Durable Objects in the test runtime) and the 34 widget tests. New: `test/user-state.spec.ts` (22 tests, on the object alone: naming, draft rules, the sliding window, the alarm, eviction) and `test/draft.spec.ts` (the tools end to end: building, submitting, replaying, a product that disappears, isolation between users and companies, concurrency, and the rate limit as the model meets it, including every write tool).

## Choices and honest notes

- **A shared Hyperdrive.** The Cloudflare free plan allows 10 Hyperdrive configs per account, and steps 6 to 11 used them up. From step 11 on, steps share two configs (the shared database and the enterprise one): same databases, same least-privilege role, so nothing about isolation changes. Steps 12 to 20 reuse the same two ids.
- **The draft is per user, not per chat.** Start a draft in Claude, continue in ChatGPT, and it is the same draft. That is the point, and also a surprise if the person forgot.
- **Drafts live only in the object.** If an object is deleted (we never do), its draft is gone. A draft is meant to be cheap to lose.
- **The rate limit is a safety net, not billing.** Plan limits and usage counts per company are step 20.
- **Alarms are best effort on time.** A draft may live a little past 24 hours before the alarm runs; it is never deleted early.

## Run it

```bash
cd step-11-durable-objects
npm install
cp .dev.vars.example .dev.vars
npm run migrate:all && npm run embed     # migration 0009 adds request_id to orders
npm run build && npm run typecheck && npm test
npm run deploy
```

## Try in Claude or ChatGPT

Add `https://learn-mcp-step-11.shahzaibimtiazalone.workers.dev/mcp`, sign in, then, over several messages:

1. "Start an order for Indus Mart with 3 Black Tea."
2. "Add 2 Basmati Rice to it." then "Show me the draft."
3. "Actually clear it and start again for Karachi Foods." (Clear first, then add.)
4. "Add 5 Sugar for Karachi Foods, then submit it." (An order number comes back.) Then: "Submit the draft again." (There is nothing to submit.)
5. Trigger the rate limit: "Clear the draft 25 times in a row." (After 20, a message tells you to wait.)
6. Continue a draft in a second chat, or in the other client: it is the same draft.

**Where to see the Durable Object:** in the Cloudflare dashboard, open the Worker `learn-mcp-step-11` (Workers and Pages) and look at its **Bindings** (`USER_STATE`, a Durable Object) and at the Durable Objects section (the exact menu names change from time to time, so I did not click through it from here). From the command line, `npx wrangler tail learn-mcp-step-11` shows each call, and the tests can ask any object for its draft by name.

## What went wrong on the way

- **An alarm set in the past goes off at once**, so my first test (draft "made" 25 hours ago) found the draft already gone and `runDurableObjectAlarm` had nothing to run. The tests now make a normal draft and age it by rewriting its last-changed time, which is the real situation.
- **My 61-seconds window arithmetic was off by one slot:** a call exactly 60 seconds old has already left a window of 60 seconds, so two slots opened, not one. The test now uses 60.5 seconds.
- **Counting twice.** Tools that check the limit themselves and then used the shared "write" helper spent two tokens per call. They now call the database directly after their one check.
- **A text-escaping slip swallowed the line breaks** of the draft tools' text answers on the live server (a backslash before a line break inside a template string). I found it in the live smoke test, not in the tests, because the tests check data, not the wording. Fixed and redeployed.
- **The Hyperdrive limit** (10 configs) stopped step 11's second config being created; I found out from the API error, not by planning. Now recorded above and in the next steps.
