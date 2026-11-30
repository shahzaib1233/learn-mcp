# TENANCY.md: how this server keeps companies apart

A decision record for Stockroom's sales server (step 7). It says which isolation model we chose, why, where the server touches company data, and what the cross-tenant tests proved.

## The decision

> **Shared schema with row-level security for most companies. A dedicated Neon database for an "enterprise" tier.** One tenant router chooses; no tool knows which.

## The three models compared

| | **Shared schema + row-level security** | **Schema per tenant** | **Database (or Neon project) per tenant** |
| --- | --- | --- | --- |
| **How it works** | One set of tables; every row has `org_id`; policies filter by the company set for the transaction | One Postgres schema per company, same table names, picked with `search_path` | A separate database per company |
| **Isolation** | Logical. Enforced by Postgres policies, so only as strong as the policies, the role (no `BYPASSRLS`) and `forTenant`. A policy bug leaks across companies | Logical but coarser: a wrong `search_path` or a grant mistake exposes a whole schema. No row filter as a second line of defence | Strongest: a bug in a query cannot reach another company's data because it is not there. Credentials are separate too |
| **Cost** | Lowest: one database, one set of connections, one bill | Low in storage, but thousands of schemas slow the catalogue (every `\d`, migration and planner lookup grows) | Highest per company: each database has its own compute, storage minimum and connection pool (Neon scales idle ones to zero, which helps) |
| **Migrations** | One run covers everyone | One run **per schema**: slow and easy to leave some behind | One run **per database**: same problem, and a failed one leaves a company on an old version |
| **Noisy neighbours** | A heavy company slows everyone on the same compute | Same: one compute for all schemas | Gone: each database has its own compute, limits and autoscaling |
| **Backups and restore** | Restoring one company means extracting its rows from a backup of everyone | Restore one schema (awkward but possible) | Restore or branch exactly one company, to any point in time (Neon branching makes this cheap) |
| **Compliance / data residency** | Hard to promise "your data is in region X" or "deleted on request" without row-level deletes | Same | Easy: pick the region, delete the database, give the auditor a separate audit trail |
| **Best for** | Many small and mid-size companies | A few dozen mid-size companies with strong per-tenant tooling | A few large customers who demand it and pay for it |

## Why this choice

- **Most of Stockroom's customers are small distributors and retailers.** One database per company would cost more than some of them pay. Shared tables with row-level security is the only model that scales to thousands of small companies.
- **Row-level security is a real safety net, not a hope.** The policies live in the database (step 6), the Worker connects as a role that cannot bypass them, and the data matrix test proves it, including against planted bugs.
- **A few prospects will ask** for their own database, their own region, or a promise that no one else's rows sit beside theirs. A dedicated tier answers that without rewriting the server, because the router hides the choice from every tool.
- **Schema per tenant** was rejected: it has the migration burden of database per tenant with weaker isolation than either, and it does not scale to thousands of tenants.

## How the two tiers work here

- A `tenants` table in the **shared** database says which tier a company is on (`shared` is the default for a company with no row) and, for `enterprise`, which Hyperdrive binding holds its database. Only an operator changes it (the server's role can only read its own row), because moving a company to another database is a data migration, not a setting.
- `src/tenants.ts` is the **tenant router**. It looks the tier up (cached in Workers KV for a minute under `org:<orgId>:tier`), and returns a database config: the shared Hyperdrive config, or the enterprise one. The binding name must be on an allowlist; anything else **fails closed** (the request gets a 503, never a guess).
- Both databases have the **same migrations**, applied by one command (`npm run migrate:all`), and both keep row-level security on, so even the dedicated database is protected from a bug.
- Tools receive a `TenantContext` and call `forTenant()`. They cannot tell which database they are using; a test runs the same calls against both tiers and gets the same answers.
- Moving a company to enterprise: create its Hyperdrive config, run migrations on its database, copy its rows, then insert its `tenants` row (the router starts using it within a minute, when the cached tier expires). This step builds the routing and the databases, not an automated mover.

## Where the server touches company data

| Where | How the company gets in | Protection |
| --- | --- | --- |
| **Tools** (sales, orders, settings) | `TenantContext` built once per request from the verified token and the membership table; no tool takes a company, user, table, schema or database as input (a test inspects every schema) | `forTenant` sets `app.tenant_id` for one transaction; row-level security; every query also says `WHERE org_id = $1` |
| **Member tools** (`list_company_members`, `invite_member`, `remove_member`, `list_my_companies`) | The company is `ctx.orgId`; the target of `remove_member` is checked to be in that company, and answers the same for "not found" and "another company's" | Role checked on this request (admin only), the last admin is protected |
| **Resources and prompts** | This server offers none. Notes were replaced by sales data in step 5 | Nothing to guess; a test confirms `resources/list` and `prompts/list` return nothing |
| **Workers KV** (tier and settings cache) | Keys come from `tenantKey(ctx, ...)`: `org:<orgId>:<part>`, built from the verified company, with ids and parts checked for characters that could break the prefix | A company's keys can only be listed with its own prefix; the settings cache is cleared on update |
| **Durable Objects, queues, Workflows, tasks, events** | Not used yet. `tenantObjectName(ctx)` and the `TenantEnvelope` type are ready for steps 11 to 16 | Envelope carries only `orgId`, `userId` and `requestId`; the role is looked up again by whoever handles the work |
| **Logs** | Database errors are logged without SQL or parameters; the model gets one plain message | Nothing from a company's rows is logged |
| **Auth database (D1)** | Better Auth's organization tables: people, companies, roles, invitations | Role and membership are read from the table on every request, so removal and demotion work on the next call |
| **The token** | Names one company, chosen when the person connected. There is no switch-company tool: to work in another company, reconnect and choose it | `list_my_companies` says which company the connection speaks for |

## Results of the cross-tenant suite

Run by `npm test`: `tests/tenancy/tenancy.spec.ts` with two companies on **different tiers** (Alice on the shared database, Eve on a dedicated one), the unit tests of the tenant module in `test/tenant.spec.ts`, and the step 6 data matrix (`test/rls.spec.ts`), which also runs the structural checks (forced row-level security, no views, no `SECURITY DEFINER`, no `TRUNCATE`, no bypass) on the dedicated database.

**109 tests pass, in 6 files** (the run is on 2026-11-30, against real Neon databases).

| Attempt | Result |
| --- | --- |
| Guessed order ids (both companies have an order 5) | Each company sees only its own; changing Eve's order does not move Alice's list |
| An id that exists only in the other company (a customer Alice cannot see) | Alice gets the same message as for an id that exists nowhere, and none of the other company's data |
| Resource and prompt URIs | The server offers none; `resources/list`, `resources/read`, `prompts/list`, `prompts/get` return nothing |
| KV keys | Each company's cache lives under `org:<orgId>:`; listing with one company's prefix returns only its keys; no tool takes a key |
| A query with its WHERE clause removed | Returns only the caller's rows on the shared database (row-level security) and on the dedicated one; with no company set it returns nothing |
| Switching to a company the user does not belong to | Better Auth refuses `set-active`; asking for it at connect time gives a token for the person's own company; no tool switches |
| Access after removal (both tiers) | The next call is HTTP 403, and so is `tools/list` |
| A company assigned to a database the server does not know | HTTP 503, no guess, nothing about the database in the message |
| Same calls on both tiers | Same totals; Eve's rows exist only in the dedicated database and Alice's only in the shared one |
| Data matrix and planted bugs (step 6) | Still catches a table with no RLS, `USING (true)` and an `INSERT` policy with `WITH CHECK (true)`; structural checks pass on both databases |

Also covered: the tenant module (`test/tenant.spec.ts`: key and object names, unsafe ids, the envelope round trip and its refusal of extras), the company tools (settings cache cleared on update, member refusals, invitations and expired invitations, the last admin), and everything from steps 4 to 6.
