# HACKATHON_TASKS.md: Master Checklist for the Panaversity FDE Hackathon

> My personal plan. It is built from `README.md`, `AGENTS.md` (loaded through `CLAUDE.md`), `SUBMITTING.md`, `docs/fde-hackathon.md`, `docs/panaversity-ai-method.md`, `docs/costs-and-cleanup.md` and every step README (00 to 21), read on 2026-11-29. If a step README and this file disagree, **the step README wins**. Sections marked *(my suggestion)* are planning advice, not repo rules.
>
> This file is new and not bootcamp-owned, so it won't conflict when I sync my fork. I decide myself whether to commit it.

---

## 0. The rules that never change

- [ ] **Work only in my fork** (`origin` = `https://github.com/shahzaib1233/learn-mcp`). **Never open a pull request to `panaversity/learn-mcp`.** Questions go in an issue (no secrets in it).
- [ ] **Claude never commits or pushes.** I read every diff in GitHub Desktop, then commit, tag and push myself.
- [ ] **Don't edit bootcamp-owned files:** `README.md`, `AGENTS.md`, `SUBMITTING.md`, `.claude/skills/`, and each step's `README.md`. My notes go in `NOTES.md` inside the step folder. Prompts must never ask Claude to write or edit a step `README.md`.
- [ ] **Secrets:** only in `.dev.vars` (local, git-ignored) and `wrangler secret put` (deployed). Commit `.dev.vars.example` with placeholders. If a secret is ever committed, **rotate it first**; deleting the commit is not enough.
- [ ] **Least access for Claude:** routine commands (`npm install`, `npm test`, `npm run dev`) under narrow permissions. Refuse any `git push`, and any `wrangler deploy` or `wrangler secret put` the step's prompt didn't ask for. Never let Claude create a paid resource or enter payment details.
- [ ] **Bootcamp-only accounts:** Cloudflare, Neon, Stripe (**test mode only, never live keys**). No client or employer production account on this machine.
- [ ] **Tests outrank grades.** A failed test, or any cross-tenant leak, means the step is not done, whatever the grade.
- [ ] **Stay portable:** only standard MCP and MCP Apps APIs (`@modelcontextprotocol/ext-apps`). No ChatGPT-only `window.openai` calls, no Claude-only behaviour.
- [ ] **Stack is fixed:** TypeScript (strict), Cloudflare Workers, `createMcpHandler` (never `McpAgent`), Better Auth + D1, Neon + Hyperdrive, KV for notes. Don't swap in another language, host, auth library or database.
- [ ] Each step is **self-contained**: it starts from a copy of the previous step's code, with its own `package.json`, wrangler config, `tsconfig.json` and lockfile. Never import across step folders.
- [ ] Each step deploys as its **own Worker** `learn-mcp-step-NN`, and stays live until graded.

---

## 1. Key dates and the time reality

| | |
| --- | --- |
| Hackathon started | Fri 27 Nov 2026 |
| Today | Sun 29 Nov 2026 |
| **Submissions close** | **Sun 13 Dec 2026, 11:59 PM PKT** (the form can be edited until then) |
| Time left | about 14 days |
| Full bootcamp | about 125 to 164 hours (Foundation 18 to 22 h, Professional 56 to 70 h, Advanced 125 to 164 h) |

The announcement says: *quality beats quantity, and an outstanding partial submission beats a rushed complete one and may also be selected.* Selection is judged on **working features, security, how well I can defend my own code, and business value.**

**Milestone time estimates (from the README):**

| Milestone | Steps | Estimate |
| --- | --- | --- |
| 1. A remote MCP server | 1 to 4 | 18 to 22 h |
| 2. Multi-tenant business data and retrieval | 5 to 8 | 28 to 36 h |
| 3. Screens and know-how | 9 and 10 | 10 to 12 h |
| 4. State and long work | 11 to 15 | 18 to 24 h |
| 5. Production | 16 to 18 | 16 to 20 h |
| 6. A product | 19 to 21 | 35 to 50 h |

### Suggested schedule *(my suggestion)*

| Dates | Target | Gate |
| --- | --- | --- |
| Sun 29 to Mon 30 Nov | Step 00, 01, 02 | Step 1 live in Claude **and** ChatGPT |
| Tue 1 to Wed 2 Dec | Step 03, 04 (+ defence 1) | **Submit the form once now** so a valid submission exists |
| Thu 3 to Sat 5 Dec | Step 05, 06, 07 | Cross-tenant suite green |
| Sun 6 Dec | Step 08 (+ defence 2) | Retrieval eval in CI |
| Mon 7 Dec | Step 09, 10 (+ defence 3) | Widgets render in both clients |
| Tue 8 to Wed 9 Dec | Step 11 to 15 (+ defence 4) | Lighter steps 14 and 15 use fallbacks |
| Thu 10 Dec | Step 16, 17 | Tests and evals in CI |
| Fri 11 Dec | Step 18 (+ defence 5) | Production server live |
| Sat 12 Dec | Buffer: fix failing checks, re-test live URLs, update the form | Everything pushed and tagged |
| Sun 13 Dec (before 11:59 PM PKT) | Final form update only | **Don't start new work** |

**Decision point on Sat 5 Dec:** if I am not through step 8, switch to depth over breadth. Steps 19 to 21 are optional for this plan; the capstone alone is graded out of 20 and is the biggest single item.

---

## 2. Accounts, keys and tools: when I need each

| Need | First needed | Notes |
| --- | --- | --- |
| Node.js **24 or later** + npm | Step 00 | Check with `node --version` |
| Git | Step 00 | Claude uses it to read status and diffs |
| GitHub account + **GitHub Desktop** | Step 00 | Clone, diff, commit, tag, push |
| **Claude Desktop**, paid plan (Pro or higher) | Step 00 | Claude project + threads (Code tab is the fallback) |
| Bootcamp skills in my Claude account (`build-mcp-server`, `build-mcp-app`, `build-mcpb`) | Step 00 | Customize → Plugins (`mcp-server-dev`) or Customize → Skills |
| `npx wrangler` | Step 00 (version check), Step 01 | Installed with each step's packages |
| **Cloudflare** account (free) | Step 01 | `wrangler login`; Workers, KV, D1, Hyperdrive, Workers AI, DO, Queues, Workflows all fit the free plan |
| **ChatGPT** account that can add a custom MCP server (ChatGPT Plugins) | Step 01 | Plan-dependent. Verify early |
| Same Claude account on claude.ai / Claude Desktop for connectors | Step 01 | Add the server as a custom connector |
| **Neon** account (free) | Step 05 | One branch per step (`step-05` to `step-20`). **Free plan allows only 10 branches** (see section 4) |
| Test identity provider (Okta dev account or Entra ID) | Step 04 / 07 (optional SSO) | Only if I choose SSO |
| **Anthropic API** account with a small prepaid balance | Step 17 | Eval script; costs cents to a few dollars per run. Key goes in `.dev.vars` and, from step 18, a CI secret |
| GitHub Actions in my fork | Step 08 / 17 / 18 | CI for retrieval evals, tests, deploys |
| Custom domain (to confirm in step 18's README) | Step 18 | Cost decision is mine, not Claude's |
| **Stripe** account, **test mode** | Step 20 | Never live keys |
| VS Code (optional) | any | To read the files beside Claude |
| MCP Inspector (`npx`) | Step 01 on | Test `/mcp` before connecting a client |

---

## 3. Standard close-out (applies to EVERY step from 01)

Each step's list below only adds what is specific. Every step from 01 also needs all of this (copied from the step checklists and `SUBMITTING.md`):

**Before I start the step**
- [ ] Sync fork (GitHub: **Sync fork → Update branch**, then GitHub Desktop **Fetch origin** and **Pull origin**)
- [ ] New **thread** in my Claude project, working inside `step-NN-<name>/`
- [ ] Read Stockroom's ask, *What you will build* and the *Submission checklist*; write a one-sentence **"Done when…"** at the top of `NOTES.md`
- [ ] Read the **Learn first** book lessons (chapters 12 to 20 only; links must go to `agentfactory.panaversity.org`, never `agentfactory1`)
- [ ] First prompt copies the previous step (skip `README.md`, `NOTES.md`, `node_modules/`, `.wrangler/`, `dist/`, `.dev.vars`), renames the Worker to `learn-mcp-step-NN`, runs `npm install`, and checks it still builds
- [ ] Ask Claude which permissions and accounts it can use; compare with my settings

**Build and verify**
- [ ] Plan first (plan mode), then paste the prompts in order and read each proposal before approving
- [ ] `npm run typecheck` and `npm test` pass (from step 9, `npm run build:widgets` works too)
- [ ] Deployed to **my own Cloudflare** (only when the step's prompt asks) and the live `/mcp` URL works
- [ ] Works in **claude.ai or Claude Desktop** (primary)
- [ ] Works in **ChatGPT** as a custom MCP server (or, for an extension the client doesn't support yet, `NOTES.md` records the support status and the fallback works)
- [ ] From step 7 on, the **cross-tenant suite passes**; from step 8 on, the README's `Tenant isolation:` item is met

**Improve, check, commit**
- [ ] Run the end-of-step prompt from `docs/panaversity-ai-method.md` (grade correctness, security and tenant isolation, clarity; improve in at most 3 rounds toward 9.5)
- [ ] **Milestone steps (4, 8, 10, 15, 18, 21):** second AI review (Codex on the same folder, review-only, or a zip without `.dev.vars` to ChatGPT web); don't show it Claude's grades; paste findings back to Claude
- [ ] No key, token, connection string or `.dev.vars` in the diff; no `node_modules/` or `.wrangler/`
- [ ] Screenshots committed in the step folder: **`claude.png`** and **`chatgpt.png`** (cropped of emails, other chats, keys). More files allowed with clear names
- [ ] `NOTES.md` **starts with the live `/mcp` URL** and explains, in my own words, what I built, my choices and how to run it; add what I'd do differently
- [ ] Read the whole diff in GitHub Desktop, commit by hand (e.g. `step-03: add notes resources and prompt`), then **History → right-click commit → Create Tag… → `step-NN-done` → Push origin**
- [ ] Confirm the tag shows under **Tags** on my fork. **Never move or delete a pushed tag**; to fix later, add `step-NN-done-v2`
- [ ] Update the submission form (fork URL, last step completed, its live URL) when the step is done *(my suggestion: update after each milestone)*

---

## 4. Cost and cleanup guardrails (from `docs/costs-and-cleanup.md`)

- [ ] Stay on free plans; any upgrade needs a budget alert and a written reason in that step's `NOTES.md`
- [ ] **Neon Free = 10 branches per project**, but steps 5 to 20 need 16 (`step-05` to `step-20`) plus `main`. Delete a step's branch **only after it is graded**, in the Neon Console (not via Claude; deletion can't be undone). Never delete `main` or the branch the current step uses. Alternative: start a second Neon project at step 13
- [ ] Don't delete any Worker until its step is graded; keep the latest step and the capstone live
- [ ] Workers AI embeddings (step 8) fit the free daily allowance for small documents
- [ ] Claude API (step 17 on) is the only extra spend; use a small prepaid balance
- [ ] Stripe stays in test mode

---

## 5. How I'm graded (from `SUBMITTING.md`)

Each step is out of 10; a step **passes at 7**.

| Criterion | Pts | What the grader checks |
| --- | --- | --- |
| Works in Claude | 2 | `claude.png` + live server |
| Works in ChatGPT | 2 | `chatgpt.png` (or recorded support status + working fallback) |
| Builds what the step asks | 2 | Everything in *What you will build* and the checklist, inside the remote MCP server |
| Design and code quality | 1 | Clear tool names/descriptions/schemas, correct annotations, recoverable errors, no in-memory state |
| Security and tenant isolation | 2 | No secrets in git, validated inputs, data scoped to user and company; from step 7 the cross-tenant suite passes |
| NOTES.md | 1 | Own-words explanation + how to run it |

- **Project defence** (steps **4, 8, 10, 15, 18, 21**) is **pass or fail**: a step needing one doesn't pass without it, or if it shows I can't explain my own code. One re-record allowed.
- **Automatic fail for a step:** any cross-company data access (from step 20, also plan/usage), a committed unrotated secret, an unreachable server at the stated URL, or copied code.
- **Capstone (step 21)** is out of **20**: the 10 above + Core rows (3) + justified extras (2) + eval results (2) + `CLIENT.md` (1) + architecture and handover notes (1) + demo video (1). **Pass = 14 of 20 with at least 7 of the first 10.** Needs its own defence and the required-reading paragraph.

### Project defence recipe (up to 5 min; 10 for the capstone)
- [ ] Screen recording with my voice, not a script read aloud. Public link without sign-in (unlisted YouTube, Loom, or Drive)
- [ ] 1. **It works** (under a minute, in Claude or ChatGPT)
- [ ] 2. **One tool end to end:** input schema → auth → tenant context → data → what the model sees
- [ ] 3. **One tenant-isolation decision:** where the company comes from (never tool input), what stops other companies' data, which test proves it. (In step 4: how a user's company is chosen and how it scopes their notes' keys)
- [ ] 4. **One change I made** to what Claude proposed (changed, refused or fixed), and why
- [ ] Link goes in that step's `NOTES.md`, and the latest one in the form

---

# PHASE 1: Setup (Step 00)

## Step 00: Are You Ready? Readiness Check *(not graded, no screenshots)*

**Goal.** Prove the seven skills every step assumes (Git/GitHub, terminal, reading TypeScript, HTTP/JSON, SQL basics, secrets, working in a Claude project) and finish with my fork cloned, a Claude project set up, and a `NOTES.md` of results. About 1 hour if I pass every check.

**Prerequisites / accounts**
- Node.js 24+, npm, Git, `npx wrangler --version`
- GitHub account, GitHub Desktop signed in
- Claude Desktop (Pro+) with Claude projects (else the **Code** tab fallback)
- Optional: turn on **Settings → Desktop app → Keep computer awake**
- Cloudflare and Neon accounts are not required yet (created in steps 1 and 5)

**Deliverables**
- [ ] Fork exists and is cloned with GitHub Desktop (**For my own purposes**) ✅ origin already points to my fork
- [ ] Claude project with the **repo root** folder + my GitHub fork added; instructions say: *"Work in my local clone of learn-mcp. Read AGENTS.md first. Never commit or push: I review, commit and push in GitHub Desktop."*
- [ ] Bootcamp skills added to my Claude account; typing `/` in a thread shows `build-mcp-server`, `build-mcp-app`, `build-mcpb`
- [ ] The setup prompt run in a new thread (tool versions + skills check, no edits)
- [ ] `step-00-readiness-check/NOTES.md` (Claude writes it, README left alone) containing my **tool versions** and a table: *Check | Passed? | What I read* for all 7 checks
- [ ] Commit `step-00: readiness check`, tag **`step-00-done`**, push (done by me in GitHub Desktop)
- [ ] Optional: turn on GitHub secret scanning + push protection for my fork

**The seven checks**
- [ ] 1. Git and GitHub: read a diff, commit, tag, push; commit and tag visible on GitHub
- [ ] 2. Terminal: all four version commands print; Node ≥ 24; I can explain why a new terminal doesn't have an env var I set
- [ ] 3. Reading TypeScript: answer the `checkStock` questions (non-integer quantity → `{ok:false, message:"sku and a positive whole quantity are required"}`; `await` waits for the fetch promise; 404 → `{ok:false, message:"Stock service answered 404"}`)
- [ ] 4. HTTP/JSON: `curl.exe -i https://api.github.com/repos/panaversity/learn-mcp` (use `curl.exe` in Windows PowerShell); find status 200, `content-type: application/json`, `"default_branch": "main"`; a missing repo gives 404
- [ ] 5. SQL: the join/group query returns one row, `Karachi Foods | 500`
- [ ] 6. Secrets: `.dev.vars` is git-ignored; local = `.dev.vars`, production = `wrangler secret put`; leaked key → rotate first
- [ ] 7. Claude project: plan before acting; approve/refuse commands; start `build-mcp-server` and ask which deployment model fits (remote server over HTTP) without editing files; permissions match settings; GitHub Desktop shows no commit I didn't make

**Validation (done when…)**
- [ ] `node` ≥ 24, `npm`, `git`, `npx wrangler` all print versions
- [ ] All 7 checks passed (or the lessons read and re-tested)
- [ ] `step-00-done` tag and the commit are visible on my fork's GitHub page
- [ ] Claude has not made any commit (History tab shows only mine)
- [ ] Gap reading, if any: Git 15.1/15.2, terminal 12.2/12.7/13.1/13.2, TS 13.x/14.x, HTTP 14.7, SQL 19.2/19.3, secrets 14.7/17.8/F0/F1/F6, Claude 12.x/16.1

---

# PHASE 2: Milestone 1, A remote MCP server (Steps 1 to 4, 18 to 22 h)

## Step 01: Hello World, a minimal remote MCP server on Cloudflare

**Goal.** Deploy the smallest useful remote MCP server (`greet`, `get_time`) to Cloudflare Workers, and call it from Claude and ChatGPT. Proof for Stockroom that customers can reach my server from both clients.

**Prerequisites / accounts**
- Step 00 passed
- **Cloudflare account** (free) + `wrangler login`
- A ChatGPT plan that allows a custom MCP server; Claude account for the connector
- Book: 12.1, 14.7, 17.1, field guide F1 and F2

**Deliverables** (in `step-01-hello-world/`)
- [ ] `package.json`, `tsconfig.json`, wrangler config, server entry point, `.dev.vars.example` (no real secrets)
- [ ] Worker named **`learn-mcp-step-01`**, MCP at **`/mcp`** using Cloudflare's stateless **`createMcpHandler`** (from `agents/mcp/server`) + MCP SDK v2, handler created **once at module level**, factory builds a fresh `McpServer` per request, nothing about a request kept in module scope. **Not** `McpAgent`
- [ ] TypeScript 7 for type-check only (`noEmit`), `moduleResolution: "bundler"`, `isolatedModules`, `./worker-configuration.d.ts` and `node` in `types`, `@types/node` installed, `typecheck` script = `wrangler types && tsc`
- [ ] `compatibility_date` = today's date, **no** `nodejs_compat` flag
- [ ] Tools: `greet` (required `name`) and `get_time` (optional IANA `timezone`), with clear descriptions and schemas
- [ ] Vitest + Workers test pool: 20 concurrent `tools/call` requests to `greet`, each response has its own name; I can explain what would break if `McpServer` were module-level
- [ ] `NOTES.md`: live `/mcp` URL first, then how to run, test and deploy
- [ ] `claude.png` + `chatgpt.png` showing the model calling `greet`; tag `step-01-done`

**Validation**
- [ ] MCP Inspector against the local `/mcp` lists both tools and each call returns a sensible result
- [ ] `npm run typecheck` and `npm test` pass
- [ ] `https://learn-mcp-step-01.<subdomain>.workers.dev/mcp` works from the Inspector
- [ ] A test prompt makes Claude and ChatGPT call `greet`
- [ ] Standard close-out (section 3) done

## Step 02: Designing Good Tools (Workers KV notes)

**Goal.** Refactor into a notes toolset where the model picks the right tool every time; compare a bad design against a good one.

**Prerequisites / accounts**: Step 1; Cloudflare account (create a **KV namespace**)

**Deliverables** (`step-02-tool-design/`, Worker `learn-mcp-step-02`)
- [ ] Copy of step 1 code (skipping README/NOTES/node_modules/.wrangler/dist/.dev.vars)
- [ ] Notes tools: `list_notes`, `get_note`, `create_note`, `delete_note`, stored in **Workers KV**
- [ ] Structured output + a short text summary; correct **annotations** (`readOnlyHint`, `destructiveHint`…); tight Zod input schemas (required fields, enums, length limits)
- [ ] Recoverable, helpful errors (what went wrong and what to try next)
- [ ] A **bad vs good** tool-design comparison (instruction 6), written up in my own words
- [ ] `NOTES.md` (live URL first), screenshots showing the model choosing the right notes tool

**Validation**
- [ ] In both clients, prompts like "save a note…", "what notes do I have?", "delete that note" trigger the correct tool
- [ ] Reading `list/get` tools show as read-only and `delete_note` as destructive in the Inspector
- [ ] No data kept in the Worker's memory between requests (KV only)
- [ ] Standard close-out done

## Step 03: Resources and Prompts, the other two MCP primitives

**Goal.** Expose each note as a resource and add one prompt, and learn when to use a tool, resource or prompt.

**Prerequisites / accounts**: Step 2; the MCP Inspector (for clients that don't show resources/prompts)

**Deliverables** (`step-03-resources-and-prompts/`, Worker `learn-mcp-step-03`)
- [ ] Each note listed as a resource **`note://{id}`** with the note's text as content
- [ ] Prompt **`summarize_notes`** (optional tag argument)
- [ ] The notes tools remain (same data reachable three ways)
- [ ] Short "tool, resource or prompt?" reasoning (instruction 5)
- [ ] `NOTES.md` incl. **how ChatGPT shows resources and prompts today** if it doesn't
- [ ] Screenshots: a note attached as a resource and a prompt run in Claude and ChatGPT (or the Inspector)

**Validation**
- [ ] Inspector: `resources/list`, `resources/read` for `note://…`, and `prompts/get` for `summarize_notes` all work
- [ ] Claude can attach a note and run the prompt
- [ ] Standard close-out done

## Step 04: Authorization with Better Auth and D1 *(MILESTONE 1: defence #1)*

**Goal.** Put the notes server behind sign-in: users belong to companies (tenants) with roles, and see only their own notes.

**Prerequisites / accounts**: Step 3; **Cloudflare D1 database**; auth secrets (set via `.dev.vars` locally and `wrangler secret put` deployed); optional: free Okta developer account or Microsoft Entra ID for SSO

**Deliverables** (`step-04-auth/`, Worker `learn-mcp-step-04`)
- [ ] **Better Auth** (OAuth) with the **organization plugin**; auth data in **D1** (via Wrangler migrations)
- [ ] Roles `member` and `admin`; first sign-in creates a personal company
- [ ] `/mcp` protected; unauthenticated calls refused
- [ ] Notes in KV with keys **`org:<orgId>:user:<userId>:note:<noteId>`**, so each user sees only their own
- [ ] New admin-only tool **`list_company_members`** (role check)
- [ ] A security review pass (instruction 8) and its findings noted
- [ ] Optional: SSO with `@better-auth/sso` against a test identity provider
- [ ] **Project defence #1 recorded** and its link in `NOTES.md`
- [ ] Screenshots: signing in and using my own notes in Claude and ChatGPT

**Validation**
- [ ] Two test users in two different companies cannot read or guess each other's notes
- [ ] A `member` is refused `list_company_members`; an `admin` succeeds
- [ ] Sign-in works from claude.ai/Claude Desktop **and** ChatGPT
- [ ] No tool takes a company or user ID as input
- [ ] Standard close-out + second-AI review done
- [ ] **Submit the form now** (fork URL, last step = 4, live URL, defence link)

---

# PHASE 3: Milestone 2, Multi-tenant business data and retrieval (Steps 5 to 8, 28 to 36 h)

## Step 05: Relational Databases and Normal Forms with Neon

**Goal.** Connect the server to Neon and design a normalized (3NF) sales database the model can answer questions from.

**Prerequisites / accounts**: Step 4; **Neon account + project**; Neon connection string kept only in `.dev.vars` / secrets; Neon branch **`step-05`**

**Deliverables** (`step-05-relational-databases/`, Worker `learn-mcp-step-05`)
- [ ] Migration files (committed) that load a flat year-of-sales spreadsheet into a `staging` schema, then create **`customers`, `categories`, `products`, `orders`, `order_items`**, every row with `org_id`
- [ ] Read-only tools: **`describe_schema`**, **`answer_business_question`** (ten named, fixed, parameterized queries scoped to the signed-in company), **`compare_designs`** (flat vs normalized anomalies)
- [ ] `NOTES.md`: the **1NF → 2NF → 3NF walkthrough** and an **ER diagram**
- [ ] Screenshots: model explaining the schema and answering a business question

**Validation**
- [ ] Migrations run cleanly on a **fresh Neon branch**
- [ ] No Neon connection string in git (`.dev.vars.example` only)
- [ ] `answer_business_question` returns data only for the caller's company
- [ ] Standard close-out done

## Step 06: Production Data Tools on Neon, Hyperdrive and Row-Level Security

**Goal.** Make the data tools production-ready: pagination, transactions, a least-privilege role, and forced row-level security.

**Prerequisites / accounts**: Step 5; **Cloudflare Hyperdrive** config pointing at Neon; Neon branch **`step-06`** (created from `step-05` by the copy prompt); a Neon connector role **without `BYPASSRLS`**

**Deliverables** (`step-06-neon-production/`, Worker `learn-mcp-step-06`)
- [ ] Hyperdrive binding with **query caching off**; queries run as a least-privilege role
- [ ] `list_orders` (filters + cursor pagination), `get_sales_summary` (by month/product/customer), `create_order` (validated, transactional, scoped to the caller)
- [ ] **RLS forced on every business table** with `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)`, company set per transaction via `set_config(..., $1, true)` through one helper
- [ ] A **data matrix** of tests that passes **and caught each planted bug**
- [ ] Screenshots: paging through orders, creating an order

**Validation**
- [ ] With `WHERE org_id = …` removed from a query, RLS still blocks other companies' rows
- [ ] `create_order` rolls back on a failure mid-transaction
- [ ] Standard close-out done

## Step 07: Multi-Tenant MCP Servers and Databases

**Goal.** Make multi-tenancy the server's architecture: one tenant context per request, shared-tier and dedicated-tier databases, and a cross-tenant test suite.

**Prerequisites / accounts**: Step 6; a **second Neon database** + a **second Hyperdrive config** for the enterprise/dedicated tier; Neon branch **`step-07`**; optional SSO test provider

**Deliverables** (`step-07-multi-tenancy/`, Worker `learn-mcp-step-07`)
- [ ] **`TENANCY.md`**: isolation-model comparison, my decision (shared + RLS for most, dedicated Neon DB for enterprise), and the test results
- [ ] A **`tenant` module** resolving `{ orgId, userId, role, tier }` once per request from the verified token; membership and role **re-checked against the database every request**; helpers `tenantKey()`, `tenantObjectName()`, `TenantEnvelope` type
- [ ] Tenant router: shared tier → shared Hyperdrive + RLS; enterprise → own Hyperdrive/Neon DB; **same migrations applied to both**
- [ ] Tools: `list_my_companies`, `get_company_settings`, `update_company_settings` (admin only, cached in KV `org:<orgId>:settings`), `invite_member`, `remove_member` (admin only)
- [ ] Optional: per-company SSO linked to a company's organization
- [ ] **`tests/tenancy/`**: two companies (one shared, one dedicated) trying guessed order IDs, resource URIs, KV keys, a tool with its `WHERE` removed, switching to a company I don't belong to, and access after removal. **Every attempt must fail**
- [ ] Screenshots: two users in different companies each seeing only their own data, and a cross-company request refused

**Validation**
- [ ] The cross-tenant suite passes for a shared-tier and a dedicated-tier company
- [ ] No tool accepts a company or user ID as input; no "switch company" tool
- [ ] A removed user is refused on the very next call
- [ ] Standard close-out done (the suite must now stay green in every later step)

## Step 08: Search by Meaning with pgvector *(MILESTONE 2: defence #2)*

**Goal.** Answer from each company's own documents with citations, and abstain honestly when nothing fits.

**Prerequisites / accounts**: Step 7; **Workers AI** (`AI` binding, `@cf/baai/bge-m3`, 1,024 dimensions; free daily allowance); Neon branch **`step-08`**; pgvector on Neon; CI (GitHub Actions in my fork)

**Deliverables** (`step-08-semantic-search-pgvector/`, Worker `learn-mcp-step-08`)
- [ ] Migration enabling pgvector, tables **`policy_documents`**, **`policy_passages`** (`org_id`, document, line, text, `embedding vector(1024)`), embedding column on `products`; **forced RLS**, company in every key
- [ ] Sales policies for **two companies** (discounts, returns, credit terms as numbered rules; one company's discount limit lower), loaded by **`npm run embed`**
- [ ] Tools: **`search_sales_policy`** (up to 3 passages with document, line, similarity, or `abstained: true`), **`find_products`**, admin-only **`add_policy_document`** (one passage per rule, embeds via `AI`, replaces the previous version)
- [ ] **`evals/retrieval.json`**: 12 questions (6 per company: 5 answerable + 1 not), each with expected document and line or `abstain`; **`npm run eval:retrieval`**; **CI fails** if found-in-top-3 or abstention drops
- [ ] A deterministic test embedder for unit tests/CI (no network); real model for the measured run
- [ ] Indexes considered, cost noted
- [ ] `NOTES.md`: found-in-top-3, abstentions, the threshold I chose
- [ ] **Project defence #2 recorded**; screenshots: a cited policy answer and an abstention

**Validation**
- [ ] A test proves one company's search never returns another's passage
- [ ] Retrieval eval passes in CI; abstains on the out-of-scope questions
- [ ] Standard close-out + second-AI review done; form updated (last step = 8)

---

# PHASE 4: Milestone 3, Screens and know-how (Steps 9 and 10, 10 to 12 h)

## Step 09: Generative UI with MCP Apps

**Goal.** Return real React screens in the chat; the model picks which one fits.

**Prerequisites / accounts**: Step 8; `@modelcontextprotocol/ext-apps`; Neon branch **`step-09`**

**Deliverables** (`step-09-generative-ui-mcp-apps/`, Worker `learn-mcp-step-09`)
- [ ] **`build:widgets`** script producing self-contained `ui://` React widgets
- [ ] Three widgets: **orders table, sales chart, order-entry form**, each showing only the signed-in company's data; tool and widget descriptions guide the model's choice
- [ ] Respect host theming; small payloads (see `build-mcp-app` skill payload budgeting)
- [ ] A portability test (works in both clients using only standard APIs)
- [ ] Screenshots: a widget rendering in Claude and ChatGPT

**Validation**
- [ ] Each widget renders in Claude **and** ChatGPT
- [ ] Every tool a widget calls re-checks the caller's company; cross-tenant suite still green
- [ ] Different prompts make the model choose different widgets
- [ ] Standard close-out done

## Step 10: Skills over MCP *(MILESTONE 3: defence #3)*

**Goal.** Serve a shared sales-review skill plus per-company playbooks, only to the right company.

**Prerequisites / accounts**: Step 9; check the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) (Skills over MCP is Beta: Claude public beta since 24 Nov 2026, ChatGPT partial)

**Deliverables** (`step-10-skills-over-mcp/`, Worker `learn-mcp-step-10`)
- [ ] Shared **`monthly-sales-review`** skill (queries Neon, chooses widgets, writes a summary) holding **no company's data**
- [ ] **`company-playbook`** skill built per company from its settings in Neon (targets, terms, sign-off steps); admin-only **`update_company_playbook`** tool
- [ ] Served via the skills extension; list/read results that depend on the caller use **`cacheScope: "private"`**
- [ ] Tests through `skills/list`, `skills/get` and `resources/read` proving each company sees only its own playbook
- [ ] `NOTES.md` records client support status (and plain-tool fallback)
- [ ] **Project defence #3 recorded**; screenshots of the skill and a company playbook in use (or a support-status note)

**Validation**
- [ ] Company A cannot list, get or read Company B's playbook
- [ ] Rest of the server still works if a client doesn't support the extension
- [ ] Standard close-out + second-AI review done; form updated

---

# PHASE 5: Milestone 4, State and long work (Steps 11 to 15, 18 to 24 h)

## Step 11: Per-User State with Durable Objects

**Goal.** A draft order that survives between messages and an exact per-user rate limit.

**Prerequisites / accounts**: Step 10; Durable Objects (free plan = SQLite-backed objects, the default); Neon branch **`step-11`**

**Deliverables** (`step-11-durable-objects/`, Worker `learn-mcp-step-11`)
- [ ] **`UserState`** Durable Object (binding + migration in the same Worker as `/mcp`), **named `org:<orgId>:user:<userId>`** from verified IDs, never tool input
- [ ] Tools **`add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`** (`submit_draft` writes to Neon via `create_order`)
- [ ] Per-user **rate limit** checked before every write tool; an **alarm** clears drafts untouched for a day
- [ ] Screenshots: a draft built over several messages and submitted, plus the rate-limit error

**Validation**
- [ ] Draft survives between messages and between Worker instances
- [ ] Exceeding the limit returns a clear, recoverable error; alarm test passes
- [ ] Cross-tenant suite still passes; DO names never come from tool input
- [ ] Standard close-out done

## Step 12: Background Work with Queues

**Goal.** Bulk CSV imports that run in the background, retry failures and report bad rows.

**Prerequisites / accounts**: Step 11; Cloudflare Queues (**`order-imports`** + a **dead-letter queue**); Neon branch **`step-12`**

**Deliverables** (`step-12-queues/`, Worker `learn-mcp-step-12`)
- [ ] **`bulk_import_orders`** (validates CSV header, batches rows, enqueues, returns an import ID) and **`get_import_status`** (rows done/failed and why, from an `imports` table in Neon)
- [ ] Queue consumer inserts each batch for the signed-in user, **idempotent** by import ID + row number; every message carries the **tenant envelope** (`orgId`, `userId`, `requestId`) which the consumer re-checks
- [ ] Authority at run time: membership/role re-checked right before each write
- [ ] `NOTES.md` section on how the tool would change with MCP File Uploads (e.g. pre-signed R2 upload under an `org:<orgId>:` key)
- [ ] Screenshots: an import started and its status including failed rows

**Validation**
- [ ] Retried messages don't duplicate rows
- [ ] A test **removes the user mid-import**; remaining batches are refused, not written
- [ ] An import can't write into another company
- [ ] Standard close-out done

## Step 13: Durable Jobs with Cloudflare Workflows

**Goal.** Crash-proof sales report generation with an approval wait, checkable by the model.

**Prerequisites / accounts**: Step 12; Cloudflare Workflows; Neon branch **`step-13`**

**Deliverables** (`step-13-cloudflare-workflows/`, Worker `learn-mcp-step-13`)
- [ ] **`generate_sales_report`** Workflow: reads a year of sales in pages, computes summaries, saves the report to Neon, then waits (`step.waitForEvent`) for approval before a "publish" step
- [ ] Tools: **`start_sales_report`** (returns a run ID), **`get_report_status`**, **`approve_report`**
- [ ] Every run carries the tenant envelope; status/approval tools refuse other companies' runs
- [ ] Screenshots: started, checked until finished, approved

**Validation**
- [ ] A test **demotes the approver between approval and publish**; the report is **not** published
- [ ] Cross-company run IDs are refused
- [ ] Standard close-out done

## Step 14: Long-Running Work with Tasks

**Goal.** Expose the step-13 Workflow as a standard MCP task, keeping plain tools as fallback.

**Prerequisites / accounts**: Step 13; check the client support matrix (Tasks GA in Claude for Pro/Max/Ultra; ChatGPT and others vary); Neon branch **`step-14`**

**Deliverables** (`step-14-tasks/`, Worker `learn-mcp-step-14`)
- [ ] Starting the report returns a **task handle** (the Workflow instance ID, checked against the caller's company); progress and result via `tasks/get`; cancel terminates the Workflow run
- [ ] **`TaskStatus`** widget showing progress then the report
- [ ] `start_sales_report` and `get_report_status` kept as the fallback
- [ ] `NOTES.md` records client support status
- [ ] Screenshots: a report task running and finishing (or a support-status note)

**Validation**
- [ ] Another company's task ID is refused by `tasks/get` and by cancel
- [ ] A test **removes the user while the task waits in `input_required`**; the task is cancelled
- [ ] Standard close-out done

## Step 15: Events *(MILESTONE 4: defence #4)*

**Goal.** Let clients react to what happens (new orders, thresholds) instead of asking every hour.

**Prerequisites / accounts**: Step 14; client support matrix (as of Nov 2026: no Events in Claude yet, webhook-only in ChatGPT, so plan for polling/push/webhook); Neon branch **`step-15`**

**Deliverables** (`step-15-events/`, Worker `learn-mcp-step-15`)
- [ ] Events **`order.created`** (order ID, total, customer name only; no full personal data) and **`sales.threshold_reached`** (month, total, threshold)
- [ ] Subscriptions per company; subscriptions and last threshold sent kept in each user's `UserState` DO; events delivered through a **Queue**; every event has an **ID** so duplicates can be ignored
- [ ] **`list_recent_events`** fallback tool
- [ ] `NOTES.md` records client support status
- [ ] **Project defence #4 recorded**; screenshots of an event received (or a support-status note)

**Validation**
- [ ] A test proves events and subscriptions never cross companies
- [ ] Duplicate deliveries are ignored; a slow client never blocks `create_order`
- [ ] Standard close-out + second-AI review done; form updated

---

# PHASE 6: Milestone 5, Production (Steps 16 to 18, 16 to 20 h)

## Step 16: Security Hardening for MCP Servers

**Goal.** A threat model and proof that each risk is handled (a large retailer's security questionnaire).

**Prerequisites / accounts**: Step 15; Neon branch **`step-16`**

**Deliverables** (`step-16-security-hardening/`, Worker `learn-mcp-step-16`)
- [ ] **`SECURITY.md`**: threat model, each risk, its fix, and the test that proves it
- [ ] Token audience checks; least-privilege tools
- [ ] **Elicitation confirmations** for every destructive/irreversible tool, using the stateless `input_required` pattern with an **HMAC-sealed `requestState`** bound to company, user, tool, arguments and expiry, plus the **two-call fallback** for clients without elicitation
- [ ] Input validation, output handling, **prompt-injection test** (an injected instruction in an order note causes no write), oversized/malformed input rejected
- [ ] Secrets never in logs or tool results; rate limits and an **audit log** (background work under a service identity says so)
- [ ] Cross-tenant attacks covered (guessed IDs, injected company names, shared caches) + stale authority in background work
- [ ] Screenshots: a refused request (wrong token or another user's data), the injection test passing, and the server still working

**Validation**
- [ ] A changed, expired or cross-company confirmation is refused
- [ ] Every SECURITY.md risk has a passing test
- [ ] Standard close-out done

## Step 17: Testing, Evals and Observability

**Goal.** Catch a reworded tool description before it silently breaks a customer workflow.

**Prerequisites / accounts**: Step 16; **Anthropic API key** (small prepaid balance) in `.dev.vars`; GitHub Actions; Neon branch **`step-17`**

**Deliverables** (`step-17-testing-and-observability/`, Worker `learn-mcp-step-17`)
- [ ] Unit, integration and isolation tests (in the Workers runtime)
- [ ] **`evals/`**: 30 prompts with expected tool, arguments and widget; **`npm run evals`** sends each to the Claude API with my staging server attached through the MCP connector, and writes a results table; plus a **manual pass** in claude.ai, Claude Desktop and ChatGPT (pass/fail per client, description fixes for failures)
- [ ] Structured logs and traces (OpenTelemetry) for every tool call
- [ ] A **CI workflow** that runs the tests on every push
- [ ] **`OBSERVABILITY.md`**: where to look when something breaks
- [ ] Screenshots: passing CI, eval results, a trace of a tool call

**Validation**
- [ ] CI is green, and the **cross-tenant suite runs in CI on every push**
- [ ] `evals/` has automated **and** manual results for both clients
- [ ] Standard close-out done

## Step 18: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT *(MILESTONE 5: defence #5)*

**Goal.** Go live safely: staging + production, CI/CD, rollback, and a cross-client test plan.

**Prerequisites / accounts**: Step 17; **custom domain** (verify the step's requirement before buying anything); Cloudflare API token + secrets for CI; Anthropic key as a **CI secret**; separate D1 and Neon databases per environment; Neon branch **`step-18`**

**Deliverables** (`step-18-deploy-and-test/`, Worker `learn-mcp-step-18`)
- [ ] Dev, staging and production environments; secrets per environment; separate D1 and Neon DBs per environment; the DO, Queue and Workflow from steps 11 to 13 bound in each
- [ ] Production deployment on a custom domain
- [ ] CI/CD: every push runs tests; merges to `main` deploy to staging; **manual approval** deploys to production; step-17 evals run against staging first and block the release if the pass rate drops
- [ ] Release checklist with **rollback** steps; **cross-client test plan** executed in Claude and ChatGPT
- [ ] **Project defence #5 recorded**; screenshots of the production server passing the test plan

**Validation**
- [ ] Cross-tenant suite passes against staging before each production release; no tenant data or settings shared between environments
- [ ] A rollback is rehearsed at least once
- [ ] Standard close-out + second-AI review done; form updated (live URL = production `/mcp`)

---

# PHASE 7: Milestone 6, A product (Steps 19 to 21, 35 to 50 h)

## Step 19: Generative UI, an Intent-Driven Sales Dashboard

**Goal.** Managers ask "how did we do last quarter?" and the right screen appears (the feature Stockroom sells on).

**Prerequisites / accounts**: Step 18; Neon branch **`step-19`**

**Deliverables** (`step-19-generative-ui-dashboard/`, Worker `learn-mcp-step-19`)
- [ ] A library of small **approved widgets**; the model composes a screen from them, and the **server checks every part and every field** before it is shown (no open, model-written HTML)
- [ ] Intents wired to UI; an evaluation of intent → widget choice; a reflect-and-polish pass
- [ ] Screenshots: two different intents producing two different dashboards in Claude and ChatGPT

**Validation**
- [ ] Every dashboard intent and widget is scoped to the caller's company
- [ ] Unknown or invalid widget parts are rejected by the server
- [ ] Standard close-out done

## Step 20: Billing and Distribution

**Goal.** Revenue: plans per company, usage limits that protect costs, and directory listing materials.

**Prerequisites / accounts**: Step 19; free **Stripe** account in **test mode only**; Neon branch **`step-20`**

**Deliverables** (`step-20-billing-and-distribution/`, Worker `learn-mcp-step-20`)
- [ ] Three plans stored in Neon; Stripe Checkout link + **webhook handler with signature verification** that updates the company's plan
- [ ] Per-plan monthly limits counted **per company** in a Durable Object named from the company ID and **checked on every tool call**
- [ ] **`get_my_plan`** tool + widget showing usage and an upgrade link that opens Stripe **outside the chat** (URL-mode elicitation, or the link fallback); costly actions ask for confirmation first
- [ ] **`DISTRIBUTION.md`**: directory checklist and submission materials for Claude and ChatGPT (I don't have to actually submit)
- [ ] Screenshots: a usage limit reached, and `get_my_plan` after a test-mode upgrade

**Validation**
- [ ] Billing tests pass: non-admin upgrade refused; one company's session can't change another's plan; duplicate and out-of-order webhook events handled; concurrent calls can't pass the limit; cancellation stops queued work
- [ ] Stripe is test mode only
- [ ] One company's usage never counts against another's
- [ ] Standard close-out done

## Step 21: Capstone, a Complete MCP App for a Real Client *(MILESTONE 6: defence #6)*

**Goal.** Build Stockroom Inventory (or a product for a client of my own) from a brief, using the required core plus at least two justified extras. Graded out of **20** (pass 14, with at least 7 of the first 10).

**Prerequisites / accounts**: Steps 0 to 20; a **new D1 database** and a **new Neon project or branch**; Worker `learn-mcp-step-21`; Stripe test mode if I pick billing

**Deliverables** (`step-21-capstone-mcp-app/`)
- [ ] Architecture + decisions written to `NOTES.md` first (plan mode, interview, agreed design)
- [ ] **All Core rows:** remote server and good tools; sign-in and many companies (organization plugin, RLS); tenant isolation everywhere with a cross-tenant suite; 3NF business data (products, stock movements, suppliers, purchase orders); screens in the chat (stock table, reorder form, purchase-order card, KPI dashboard); safe against attack (threat model, audience checks, confirmations, injection test); proven and observable (tests, 25-prompt eval, logs/traces); production (staging/prod, CI/CD, rollback); **a price**
- [ ] **At least two Extra rows**, each with: the need, why something simpler isn't enough, and the running cost; plus one line for each extra left out; fallbacks for Skills/Tasks/Events
- [ ] `SECURITY.md`, `CLIENT.md` (discovery notes from a 30-minute interview, one-page proposal with scope and exclusions, price with costs behind it, live-demo feedback, five acceptance tests marked passed/failed), `DISTRIBUTION.md` if directory listing chosen
- [ ] `NOTES.md`: live `/mcp` URL first, architecture diagram (Mermaid), evaluation results, setup steps for a new client, known limits and fallbacks, 3-minute demo script, suggested monthly price with reasoning
- [ ] **Required reading:** [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/) and the three pages after it; a `NOTES.md` paragraph: which service I'd sell first, to whom, at what price per result (earns no points, but a capstone without it is returned as incomplete)
- [ ] **Demo video** (up to 3 minutes) with its link in `NOTES.md`
- [ ] **Project defence #6** (up to 10 minutes), link in `NOTES.md`
- [ ] Screenshots: at least **three different screens chosen from intent**, in Claude and ChatGPT

**Validation**
- [ ] At least two sample companies (plus a dedicated-DB company if I chose the enterprise tier); cross-tenant suite proves isolation
- [ ] Every Core row implemented and at least two justified Extras
- [ ] `CLIENT.md` acceptance tests recorded
- [ ] No automatic-fail conditions (leak, unrotated secret, unreachable server, copied code, billing cross-over)
- [ ] Standard close-out + second-AI review done

---

# PHASE 8: Final submission (by Sun 13 Dec 2026, 11:59 PM PKT)

- [ ] Every finished step is committed, pushed and tagged `step-NN-done` on my fork (Tags page checked)
- [ ] Every finished step's folder has `claude.png`, `chatgpt.png`, and a `NOTES.md` that starts with its **live `/mcp` URL** (the grader reads earlier steps' URLs from there, so **keep those Workers running until graded**)
- [ ] Defence videos recorded for every milestone I reached (4, 8, 10, 15, 18, 21) and linked in the matching `NOTES.md`
- [ ] No secrets anywhere in the fork's history (scan the diff of each step; rotate anything leaked)
- [ ] Cross-tenant suite green in the latest step
- [ ] **Submission form** ([https://forms.gle/u1m8F7UjDJxk3J9M6](https://forms.gle/u1m8F7UjDJxk3J9M6)) filled with: name and contact details, where I study and roll number/student ID, fork URL, **last step completed** (e.g. `8`), **live `/mcp` URL of that step**, link to my latest defence video (optional)
- [ ] Open that live URL one more time from a fresh browser and check it responds
- [ ] No pull request to `panaversity/learn-mcp` (and none planned)

---

## Assumptions and things to confirm

- Per-step prompt text beyond each step's headings was not fully read. When I start a step I'll read its **Build it with Claude Code** prompts; file names beyond those listed here are for Claude to propose in its plan.
- Step 18's "custom domain" requirement may cost money; I'll read the step and decide myself before buying anything.
- Whether my ChatGPT plan can add a custom MCP server is unverified. **Check this first, before step 1**, since half of every step's score depends on it.
- Some extensions (Skills over MCP, Tasks, Events) may not be supported in my clients yet; the steps want a recorded support status plus a working fallback, not removal.
- Time budget: the full bootcamp is 125 to 164 hours and I have about 14 days, so the schedule above is ambitious. The partial-submission advice in the hackathon announcement is my safety net.
