https://learn-mcp-step-07.shahzaibimtiazalone.workers.dev/mcp

# Step 07 notes: multi-tenancy

**Done when** every request resolves one tenant context from the verified token; the server routes each company to the database for its tier (shared with row-level security, or dedicated) without any tool knowing; admins can manage settings and members; and a cross-tenant suite with one company on each tier proves that every attempt to reach across fails.

The reasoning behind the design, the three models compared, and where the server touches company data are in [TENANCY.md](TENANCY.md). This file is the build log.

## What is new

| Piece | Where | What it does |
| --- | --- | --- |
| Tenant module | `src/tenant.ts` | `TenantContext = { orgId, userId, role, tier }`, built once per request. `tenantKey(ctx, ...parts)` for KV (`org:<orgId>:...`), `tenantObjectName(ctx)` for Durable Objects (`org:<orgId>:user:<userId>`, or `org:<orgId>` for company-wide state), and the `TenantEnvelope` type (`orgId`, `userId`, `requestId`) for queues, Workflows, tasks and events, with `makeEnvelope` and a strict `parseEnvelope` |
| Tenant router | `src/tenants.ts` | Reads the company's row in the `tenants` table (shared database), caches the answer in KV for 60 seconds, and returns the shared Hyperdrive config or the enterprise one. A binding name that is not on the allowlist fails closed (HTTP 503) |
| Two Hyperdrive configs | `wrangler.jsonc` | `HYPERDRIVE` (shared Neon database) and `HYPERDRIVE_ENTERPRISE` (a dedicated database, `stockroom_enterprise`), both as the least-privilege role, both with caching off |
| Migrations everywhere | `npm run migrate:all` | Applies the same numbered migrations to the shared database and every dedicated one. `0006_tenancy.sql` adds `tenants` and `company_settings`, both with row-level security |
| Company tools | `src/company.ts`, `src/server.ts` | `list_my_companies`, `get_company_settings`, `update_company_settings` (admin), `invite_member` (admin), `remove_member` (admin) |
| Cross-tenant suite | `tests/tenancy/tenancy.spec.ts` | Two companies on different tiers, and every attempt to cross between them |

## How a request is resolved

1. `requireBearerAuth` verifies the token (step 4): our keys, our issuer, this server as the audience.
2. The token's `org_id` is the company chosen when the person connected. The **membership table is read on this request**: not a member any more means HTTP 403, and the role is the current one, not the one at connect time. So a removed member or a demoted admin loses access on the next call.
3. `routeTenant()` finds the database for the company (KV, then the `tenants` table).
4. `createServer()` gets a `TenantContext` and a database config. Tools call `forTenant()` as before; they cannot tell which database they use.

**No tool takes a company or user id.** `remove_member` takes the person's **email** (as `list_company_members` shows it), looked up inside the caller's company, so even that tool has no id input. A test inspects every tool's input schema for names like company, tenant, user, owner, key, schema, table, binding and database.

## The company tools

- `list_my_companies`: your companies and role in each, and which one this connection speaks for. It says that a connection works in **one** company and to work in another you disconnect and connect again and choose it: there is deliberately **no switch tool**, because a token that could change company would make "which company" a tool argument.
- `get_company_settings` / `update_company_settings`: currency (three letters), fiscal year start month, sales threshold. Stored in Neon (`company_settings`, with RLS, in the company's own database), cached in KV under `org:<orgId>:settings` for five minutes, and **the cache entry is deleted on update**. Responses say `tier`, `database` and whether the answer came from the `cache` or the `database`, which is also how you confirm which database a company's queries reach. `describe_schema` now also returns the name of the Postgres database that answered (`neondb` for shared, `stockroom_enterprise` for the dedicated one).
- `invite_member`: by email, as `member` or `admin`. A person who already has an account is added at once. For someone with no account yet, a pending invitation is saved (Better Auth's `invitation` table) and `src/auth.ts` adds them to the company when they sign up with that address within seven days. No email is sent: this server has no email service yet.
- `remove_member`: deletes the membership. The last admin cannot be removed. "Not found" is the same answer for an email that belongs to nobody and one that belongs to another company.

All three admin tools answer a member with a `403 Forbidden` error that says what to do, and are annotated honestly (`remove_member` is `destructiveHint: true`).

## Moving a company to the enterprise tier

An operator (not the server) does it: create a Hyperdrive config for the company's database, run `npm run migrate:all` after adding that database to `scripts/migrate-all.ts`, copy the company's rows across, then `INSERT INTO step_07.tenants (org_id, tier, database_binding) VALUES (..., 'enterprise', 'HYPERDRIVE_ENTERPRISE')`. The router picks it up within a minute, when the cached tier expires. The app role can only read its own `tenants` row, so no tool or person can move a company. The live `stockroom_enterprise` database exists and is migrated, but no company is on it yet; the tests put one there.

## Honest notes

- **One enterprise binding.** The router allows exactly one dedicated Hyperdrive binding (`HYPERDRIVE_ENTERPRISE`). A real product with many enterprise customers would have one binding per customer, or a different way to find the connection (a Hyperdrive config per customer needs a binding in `wrangler.jsonc`). That is a limit of Workers bindings, not of the design, and TENANCY.md says so.
- **Invitations rely on unverified email addresses.** Whoever signs up with the invited address joins the company. Fine for a bootcamp; for a client, add email verification first.
- **Optional per-company SSO (prompt 6) is not built.**
- **Tier lookups are cached for 60 seconds**, so after an operator moves a company, up to a minute of requests may still use the old database. That is why moving a company needs a quiet moment.
- **Speed.** Calls take 2 to 5 seconds from Pakistan (the distance to Neon in the US). The first call of a new company also copies the sample data.

## Run it

```bash
cd step-07-multi-tenancy
npm install
cp .dev.vars.example .dev.vars     # BETTER_AUTH_SECRET, NEON_URL, and the other URLs it lists
npm run migrate:all                # schema step_07 in the shared and the dedicated database
npm run create-role                # (once) a login for stockroom_app; saves APP_DATABASE_URL
npm run typecheck && npm test      # about 20 minutes: every call really crosses to Neon
```

## Try in Claude or ChatGPT

Add `https://learn-mcp-step-07.shahzaibimtiazalone.workers.dev/mcp`, sign in, then ask:

1. "Which companies am I in, and which one is this connection for?"
2. "What are our company settings? Change the currency to PKR and the fiscal year to start in July." (Then ask again: the answer says whether it came from the cache or the database.)
3. "Invite colleague@example.com as a member, then list our members."
4. As a member of someone else's company (add your second account with the SQL in step 4's notes): "Change the currency to EUR." (refused with a 403 message.)
5. "Show me order number 5." and then connect as another company and ask the same: each sees its own order 5.

## What went wrong on the way

- My first `remove_member` took a `userId`. The rule for this bootcamp is that **no tool takes a company or user id**, and my own test of that rule caught it. It now takes an email, looked up inside the caller's company.
- My "switch to a company you do not belong to" test expected the connection to fail. It did not, and rightly: a person with one company is never asked to choose, so the token names their own company. The test now checks that the token names her own company and never the one she asked for.
- Ten tool calls in a row take longer than a default test timeout when every call crosses the ocean. Slow tests are a real cost of testing against a real database; I kept them real rather than faking Neon.
