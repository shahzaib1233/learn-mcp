https://learn-mcp-step-08.shahzaibimtiazalone.workers.dev/mcp

# Step 08 notes: search by meaning with pgvector

**Project defence #2 (Milestone 2) video link:** _paste the link here after you record it_ (this is a milestone step: also ask a second AI to review it, see docs/panaversity-ai-method.md)

**Done when** a user can ask a policy question in their own words and get the rule with its document and line, or a clear "the policies do not cover this"; a product can be found by what it is for; every search stays inside the caller's own company (shared or dedicated database); and a question set measures retrieval and fails CI if it gets worse.

## The words

- A **passage** is a short piece of text. Here, one rule of a sales policy ("1. Reps may give up to 10% off.") is one passage, so a rule can be found and cited on its own.
- An **embedding** is a list of 1,024 numbers that a model makes from a text, so that texts with a similar meaning get similar lists. The model is `@cf/baai/bge-m3` on Workers AI.
- **Cosine similarity** compares two lists by direction: 1 means the same, 0 means unrelated. pgvector's `<=>` is cosine *distance*, so similarity = 1 - distance.
- The **threshold** is the smallest similarity that counts as an answer. Below it the tool **abstains**: it returns no passages, `abstained: true`, and a message telling the model to say the policies do not cover the question rather than guess.
- **The question and the passages must use the same model.** Each model has its own map of meaning. Numbers from two models are both "lists of 1,024 numbers" but cannot be compared, so changing the model means re-embedding everything (`npm run embed`).

## What is new

| Piece | Where |
| --- | --- |
| pgvector, `policy_documents`, `policy_passages` (`org_id`, document, line, text, `vector(1024)`), and a description and embedding on `products` | `db/migrations/0007_semantic_search.sql`, applied to the shared and the dedicated database by `npm run migrate:all` |
| Forced row-level security on the new tables, the company in every key and in the foreign key; a new company gets a copy of the sample policies and product embeddings | the same migration, and `src/demo-data.ts` |
| `embed()` (the real model, in batches, fails loudly unless every vector has 1,024 finite numbers) and the deterministic test embedder | `src/embed.ts` |
| `search_sales_policy`, `find_products` (read-only) and `add_policy_document` (admin only) | `src/policy.ts`, `src/server.ts` |
| Two sample companies' policies (the second has lower limits), 24 product descriptions | `db/data/*.json`, loaded by `npm run embed` |
| The retrieval question set, its baseline, and the runner | `evals/retrieval.json`, `evals/baseline.json`, `scripts/eval-retrieval.ts`, `scripts/eval-lib.ts` |

There is **no separate vector database.** The vectors live in the same Neon tables, under the same row-level security, as the orders. A company's passages are protected by the same policy that protects its orders, including on the dedicated database of an enterprise company (a test checks that Eve's policies exist only in her own database).

## The tools

- **`search_sales_policy`** embeds the question, finds the three nearest passages **for the signed-in company only** (inside the step 6 `forTenant` transaction; no tool input names a company), and returns each with `document`, `title`, `line`, `text` and `similarity`. The description tells the model to cite document and line and to answer only from the passages. Passages are data written by admins, not instructions.
- **`find_products`** searches the product descriptions by meaning ("something to clean the kitchen floor"). It tells the model to recommend only products it returns.
- **`add_policy_document`** (admins only; members get a 403 message): splits the text into one passage per numbered line, embeds the passages **first** (a network call), then in **one transaction** replaces the previous version of the document (passages, then the document, then the new ones). It explains what to fix: no numbered rules, a line without a number, more than 50 rules, a rule over 600 characters, a bad document id. A failed attempt leaves nothing behind.

## Measuring retrieval

`evals/retrieval.json` has twelve questions, six per company: five that the policies answer and one off-topic ("What is the weather like in Karachi today?", "Who won the cricket match last night?"). Each says the document and line that must appear in the top three, or `abstain`.

| Run | Found in the top three | Correct abstentions |
| --- | --- | --- |
| **Real model** (bge-m3, threshold 0.55), `npm run eval:retrieval` | **10 of 10** | **2 of 2** |
| **Test embedder** (threshold 0.15), run by `npm test` and CI | 10 of 10 | 2 of 2 |

**Tuning the threshold.** With the real model, the right passages score between 0.70 and 0.85 (the lowest correct match was 0.697), and the two off-topic questions' closest passages scored 0.336 and 0.361. Anything between 0.40 and 0.69 separates them; 0.55 sits in the middle of the gap, so a slightly worse match still passes and a slightly better off-topic one still abstains. `closestSimilarity` is in the tool result, so the gap can be watched on real traffic. The product threshold (0.45) was checked by hand on a few queries; it is not in the question set.

**CI.** `test/retrieval-eval.spec.ts` runs the same questions with the test embedder (no network) and fails if found-in-top-three or correct abstentions drop below `evals/baseline.json`. The **real** model is run by hand (`npm run eval:retrieval`, which uses the token Wrangler holds and the Workers AI REST API); its baseline is recorded in the same file, and `--write-baseline` updates it.

**The test embedder** counts words and word pairs into 1,024 buckets, with a tiny fixed thesaurus ("salesperson" counts as "rep", "send back" as "return"). It knows nothing about meaning, which is why tests with it are fast and repeatable, and why the real model is measured separately. Without the thesaurus it found only 7 of 10 questions, because questions in a person's own words share few words with the rules: that is exactly the gap meaning-search closes.

**Words beside meaning (hybrid search).** The assignment asks to try search by words for three product-code questions. The sample catalogue has no product codes, only names and descriptions, so there was nothing to test, and I did **not** add hybrid search. When a client's catalogue has codes (like "SKU-4471"), try them: a model embeds codes poorly, so a plain text match on the code beside the vector search is likely to help.

## Indexes and cost

- **Index.** `EXPLAIN` on the passage search shows a `Seq Scan` plus `Sort` at 32 passages. Postgres is right to ignore the HNSW index at this size: reading 32 rows is cheaper than walking a graph. With sequential scans disabled it chose the primary-key index for the `org_id` filter, not the vector index, because the query filters by company **first**. HNSW starts to matter at roughly tens of thousands of passages **in the searched set**. Note the interaction with row-level security and the `org_id` filter: the index returns nearest neighbours across all companies and the company filter is applied afterwards, so with many companies a search can return fewer than three rows. Past that scale, use a partial index per large company, or pgvector's iterative index scans (`hnsw.iterative_scan`), or a dedicated database for the big tenant (step 7).
- **Storage.** A 1,024-number vector is about 4 KB. The 32 passages and their index measured 568 KB in total on Neon (the index 288 KB), so budget about 9 KB per passage with the HNSW index: 1,000 passages is about 9 MB.
- **Workers AI cost.** Embedding "hello world" and a question cost about 0.015 neurons for 14 tokens, so a 25-token passage costs about 0.027 neurons. At Cloudflare's price of 0.011 US dollars per 1,000 neurons, embedding **1,000 passages is about 0.0003 dollars**, and the free allowance (10,000 neurons a day) covers about 370,000 passages a day. A search costs one embedding of the question, about the same as one passage.

## Choices and honest notes

- **`policy_passages` rows are copied, with their embeddings, to each new company.** So a new company can search at once without a model call. An admin's `add_policy_document` then replaces what that company wants to change.
- **The first sign-in's first call is slower** (it copies about 100 rows and 40 vectors). A real product would do this when the company is created.
- **`app.seeding`.** The demo company's policy rows are readable only while a transaction has set `app.seeding = 'on'`, exactly like the other sample data (step 6).
- **The scripts talk to Workers AI over its REST API** with the token Wrangler holds, because Wrangler's local proxy does not offer the AI binding. The Worker itself uses the `AI` binding.
- **Node's built-in TypeScript support cannot follow `./db` imports without an extension**, so the scripts that import `src/` files use `tsx`.
- **Not done:** hybrid search (see above); per-company thresholds; chunking long documents (one rule is one passage, so there is nothing to chunk); evals for `find_products`.

## Run it

```bash
cd step-08-semantic-search-pgvector
npm install
cp .dev.vars.example .dev.vars        # as step 7, plus CLOUDFLARE_ACCOUNT_ID
npm run migrate:all                   # adds pgvector and the new tables to every tenant database
npm run embed                         # real model: loads policies and product embeddings
npm run eval:retrieval                # measures retrieval with the real model
npm run typecheck && npm test         # about 25 minutes: every call crosses to Neon
```

## Try in Claude or ChatGPT

Add `https://learn-mcp-step-08.shahzaibimtiazalone.workers.dev/mcp`, sign in, then ask:

1. "How much money off can a salesperson offer a customer without asking anyone?" (cites discounts, line 1, 10%)
2. "What is the weather in Karachi today, according to our policies?" (abstains)
3. "I need something to clean the kitchen floor. What do we sell?" (finds products)
4. As an admin: "Replace our discounts policy with: 1. Reps may give up to 3% off. 2. Anything more needs the manager." Then ask question 1 again: the answer is now 3%, and other companies still say 10%.
5. As a member: ask to add a policy (refused with a 403 message).

## What went wrong on the way

- **The test embedder first scored 7 of 10.** The questions use other words than the rules ("salesperson" for "rep", "money off" for "discount"). Adding a small thesaurus fixed the stand-in; the real model needs none, which is the point of embeddings.
- **A policy rank that surprised me:** "how long does delivery take" put "Customers pay for express delivery" above "Delivery takes three working days" with the word-count embedder, because "delivery" appears in both and "take" in neither after stemming. The test question now says "how many working days does delivery take".
- **Wrangler's local proxy has no AI binding**, so `npm run embed` calls the Workers AI REST API directly.
