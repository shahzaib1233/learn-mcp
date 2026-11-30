# My testing guide, steps 1 to 12

Personal file (not part of the bootcamp). Use it to test every step in **Claude** and **ChatGPT** and take the screenshots.

## Before you start (once)

**Claude (claude.ai or Claude Desktop):** Settings, **Connectors** (older name: Customize, Connectors), **Add custom connector**, paste the URL of the step, then **Connect** and sign in. Start a **new chat** and make sure the connector is switched on (the **+** or tools button under the chat box).

**ChatGPT:** Settings, **Plugins** (formerly "developer mode"), turn developer mode on, **Create**, paste the URL, choose OAuth, then sign in. In a new chat, pick the connector from the **+** menu.

**Signing in (steps 4 and later):** make an account with any email and a password of your own (for example a throw-away one). From step 4 on, after signing in you choose a **company** (your personal one is fine) and press **Allow**.

**Screenshots:** in each step's folder save `claude.png` and `chatgpt.png`, showing the prompt, the tool being used and the answer. Crop out anything private.

**Tip:** if a client says it cannot connect, remove the connector and add it again, and use a new chat. If Claude says "Couldn't register", check you pasted the exact URL ending in `/mcp`.

Each step is its own Worker, so each has its own URL. Test one step at a time.

---

## All URLs

| Step | What it is | URL |
| --- | --- | --- |
| 1 | Hello world | https://learn-mcp-step-01.shahzaibimtiazalone.workers.dev/mcp |
| 2 | Tool design (notes) | https://learn-mcp-step-02.shahzaibimtiazalone.workers.dev/mcp |
| 3 | Resources and prompts | https://learn-mcp-step-03.shahzaibimtiazalone.workers.dev/mcp |
| 4 | Auth, companies and roles | https://learn-mcp-step-04.shahzaibimtiazalone.workers.dev/mcp |
| 5 | Relational databases (Neon) | https://learn-mcp-step-05.shahzaibimtiazalone.workers.dev/mcp |
| 6 | Production data tools, RLS | https://learn-mcp-step-06.shahzaibimtiazalone.workers.dev/mcp |
| 7 | Multi-tenancy | https://learn-mcp-step-07.shahzaibimtiazalone.workers.dev/mcp |
| 8 | Search by meaning (pgvector) | https://learn-mcp-step-08.shahzaibimtiazalone.workers.dev/mcp |
| 9 | Generative UI, MCP Apps | https://learn-mcp-step-09.shahzaibimtiazalone.workers.dev/mcp |
| 10 | Skills over MCP | https://learn-mcp-step-10.shahzaibimtiazalone.workers.dev/mcp |
| 11 | Durable Objects (drafts, rate limit) | https://learn-mcp-step-11.shahzaibimtiazalone.workers.dev/mcp |
| 12 | Queues (bulk import) | https://learn-mcp-step-12.shahzaibimtiazalone.workers.dev/mcp |

---

## Step 1: Hello world

**Tools:** `greet`, `get_time`. No sign-in.

1. "Greet me. My name is Shahzaib." (expect a greeting from `greet`)
2. "What time is it in Karachi?" (expect `get_time` with the time)
3. "Use the get_time tool for Tokyo, then greet me." (two tools in one answer)

**Screenshot:** one answer that clearly used a tool.

## Step 2: Tool design

**Tools:** `list_notes`, `get_note`, `create_note`, `delete_note`. No sign-in. Notes are kept in Workers KV.

1. "List my notes."
2. "Create a note titled 'Shopping' with the text 'rice, tea, sugar'."
3. "Show me the Shopping note." (it finds it by id)
4. "Delete the Shopping note." (the model should check before deleting)
5. Bad input: "Create a note with an empty title." (expect a clear, helpful error, not a crash)

**What to notice:** each tool does one job with a clear name; delete is marked destructive.

## Step 3: Resources and prompts

**Same four tools, plus** a resource `note://{id}` and a prompt `summarize_notes`.

1. Create two or three notes (as in step 2).
2. In Claude, use the **+** menu: **Add from <connector>** to attach a note as a resource, then ask "What is in the attached note?".
3. Use the prompt: in the **+** menu pick the `summarize_notes` prompt (ChatGPT may not show prompts; if not, say "Summarize all my notes").
4. "Open note://1" if the client supports it.

**What to notice:** tools are chosen by the model, resources are attached by you, prompts are templates you pick.

## Step 4: Auth, companies and roles (milestone 1: project defence video)

**Tools:** the notes tools (now private to **you**) and `list_company_members` (admins only). Sign-in needed.

1. Connect and sign in, choose your company, press Allow.
2. Create a note, then list notes (you see only your own).
3. "Who are the members of my company?" (admin sees the list)
4. Disconnect, sign in with a **second account**, and list notes (empty: you never see the first account's notes).

**Defence video (3 to 5 minutes):** show the sign-in, one tool end to end, and explain in your own words why one user can never see another user's notes (the user comes from the verified token, not from a tool input).

## Step 5: Relational databases (Neon)

**Tools:** `describe_schema`, `answer_business_question`, `compare_designs`, plus the notes tools. Sign-in needed.

1. "Describe the database schema." (five tables, keys, row counts)
2. "Answer the business question about top customers by revenue." (or ask the question in plain words)
3. "Compare the flat spreadsheet design with the third normal form design." (`compare_designs`)
4. "Which products were never ordered?"

**What to notice:** every table has `org_id`; the answers come from SQL, not from the model's memory.

## Step 6: Production data tools

**Tools:** `list_customers`, `list_products`, `list_orders`, `get_sales_summary`, `create_order`.

1. "List my customers." then "List the last 10 orders."
2. "Give me a sales summary for 2025 by month."
3. "Create an order for customer 1 with 2 of product 1." (it creates a real row; the model should confirm first)
4. "List orders again" and see the new one.
5. "List the next page of orders." (pagination)

**What to notice:** the company comes from your token; row-level security means other companies' rows never appear.

## Step 7: Multi-tenancy

**New tools:** `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member` (by email; admins only).

1. "Which companies am I in?"
2. "Show my company settings." then "Change the currency to EUR."
3. "Invite someone@example.com as a member." then "Remove them."
4. Sign in with a **second account** (a different company): "List my orders." (its own data, same numbers but different rows). It must never show the first company's changes.

**Defence prep:** be ready to explain one tenant-isolation decision (for example "the company comes only from the verified token").

## Step 8: Search by meaning (milestone 2: defence video)

**New tools:** `search_sales_policy`, `find_products`, `add_policy_document` (admin).

1. "What is our policy on returns for damaged goods?" (it should answer and **cite the document and line**)
2. "When is the quarterly audit of the vault?" (not in the documents: it must **say it does not know**, not invent)
3. "Find products like something sweet for tea." (`find_products`, search by meaning)
4. As admin: "Add a policy document titled 'Late payment' with the text '1. Invoices are due in 30 days.'" then ask about it.
5. Second company: ask about the late payment policy (it must not see the first company's document).

**Defence video:** one tool end to end plus one tenant-isolation decision, in your own words.

## Step 9: Generative UI (MCP Apps)

**Widgets:** orders table, sales chart, order form (shown inside the chat). Works best in Claude; ChatGPT shows them in its apps view if supported.

1. "Show my recent orders in a table." (a sortable table appears; press Load more)
2. "Chart sales by month." then "Chart sales by product."
3. "Open the order form for customer 1." (fill the form, submit)
4. Switch the chat to dark mode and check the widget follows the theme.

**What to notice:** the model decides which interface to show; the server only supplies tools and data.

## Step 10: Skills over MCP (milestone 3: defence video)

**New:** the skill `monthly-sales-review`, and `get_company_playbook` / `update_company_playbook` (admin).

1. "Do a monthly sales review for October." (the model loads the skill and follows it)
2. As admin: "Update my company playbook: sales target is 50000 per month, and we always review returns first."
3. Ask for the monthly review again (it should now use your playbook).
4. Second company: ask for its playbook (empty or its own, never the first company's).

*(Skills over MCP is rolling out: if a client does not list the skill, the playbook tools still work. Note that in your NOTES.)*

**Defence video:** same as step 8's rule.

## Step 11: Durable Objects (drafts and rate limit)

**New tools:** `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`.

1. "Start an order for customer 1 with 3 of product 1."
2. "Add 2 of product 2." then "Show the draft."
3. "Submit the draft." (you get an order number) and then "Submit the draft again." (nothing to submit)
4. Open a **second chat** (or the other client): "Show my draft" after adding a line there: the draft is the same everywhere because it is yours.
5. Rate limit: "Clear the draft 25 times in a row." (after 20 changes in a minute you get a clear 'wait N seconds' message)

## Step 12: Queues (bulk import)

**New tools:** `bulk_import_orders` (admin), `get_import_status`.

1. "List my customers" and copy a real email.
2. Say: "Import these orders and then check the import until it finishes:"

   ```
   customer_email,product_name,quantity,order_date
   <real email>,Black Tea 450g,3,2026-11-01
   <real email>,Sugar 1kg,2,
   nobody@nowhere.example,Sugar 1kg,1,
   <real email>,Unicorn Food,1,
   <real email>,Sugar 1kg,0,
   not-an-email,Sugar 1kg,1,
   ```
3. Expect an **import id at once**, then a status with 2 done and 4 failed, each with its reason and line number.
4. Send the **same CSV again**: "already imported", no new orders.
5. Try a wrong header, or "import 600 orders": it refuses with a message saying what to fix.
6. Look at the queues: Cloudflare dashboard, Queues, `order-imports` and `order-imports-dlq`.

---

## After each step

- [ ] Screenshots `claude.png` and `chatgpt.png` saved in the step folder
- [ ] Commit them in GitHub Desktop (not by Claude), tag `step-NN-done` is already pushed
- [ ] Defence videos for steps 4, 8, 10 (and later 15, 18, 21): add the link in that step's NOTES.md
- [ ] At the end: the form https://forms.gle/u1m8F7UjDJxk3J9M6 (fork URL, last step, last live URL)
