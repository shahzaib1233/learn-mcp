https://learn-mcp-step-02.shahzaibimtiazalone.workers.dev/mcp

# Step 02 notes: designing good tools

The step 1 server is now Stockroom's account-notes toolset: `list_notes`, `get_note`, `create_note` and `delete_note`. The notes live in a Workers KV namespace bound as `NOTES`, never in the Worker's memory.

## How it is built

| File | What it does |
| --- | --- |
| `src/index.ts` | Creates the `createMcpHandler` once. Its factory builds a fresh server around `env.NOTES` for every request. |
| `src/server.ts` | The four tools: descriptions, schemas, output schemas, annotations and errors. |
| `src/notes.ts` | The Zod schemas and the KV store (the only code that touches KV). |
| `src/bad-design.ts` | A deliberately bad tool for the comparison below. **Never registered.** |
| `test/` | Vitest tests that run in the Workers runtime against the real KV binding. |

**Why not memory?** Cloudflare can run many copies of the Worker, and a copy can start or stop at any time. A `Map` of notes would be empty in the next copy (so `list_notes` would randomly show nothing) and would be wiped on every deploy. KV is shared by every copy. It is eventually consistent (a change can take up to a minute to reach other regions), which is fine for notes. Business data moves to Postgres in step 5.

**KV layout.** The key is `note:<id>` and the value is the note as JSON. The title, tag and time are also stored as key *metadata*, so `list_notes` needs no extra reads and never returns note text.

## Tool design: what each tool does and why

| Tool | When the model should use it | `readOnlyHint` | `destructiveHint` | `idempotentHint` |
| --- | --- | --- | --- | --- |
| `list_notes` | To find ids or see what exists (paged, filter by `tag`) | true | n/a | true |
| `get_note` | To read one note's text | true | n/a | true |
| `create_note` | After a call or meeting, to save a note | false | false | false (each call makes a new note) |
| `delete_note` | Only when the user clearly asked to delete one note | false | **true** | true |

All four set `openWorldHint: false`, because they only touch this server's own KV store. Hosts use these hints to decide when to ask the user first: a read-only tool can run without a prompt, and a destructive one gets a confirmation. Hints are advice for the host, not security, so the real protection comes later (auth in step 4, confirmations in step 16).

Other design choices:

- **Granularity.** Four small tools, each with one job. `list_notes` returns titles only, so the model reads a note's text only when it needs it, which keeps responses small.
- **Tight schemas.** `title` is 1 to 100 characters, `body` 1 to 2,000, `tag` is an enum (`call`, `meeting`, `follow-up`, `pricing`, `other`), `limit` is 1 to 50, and an id must be 12 lowercase hex characters. The server makes the ids, so the model can't invent one.
- **Structured output.** Every tool has an `outputSchema` and returns `structuredContent` plus a short text summary.
- **Recoverable errors.** Errors are returned with `isError: true`, never thrown, and each says what to do next. Examples: `No note with id "…". Call list_notes to see the ids that exist, then try again with one of them.` and, for a bad id, `A note id is 12 lowercase hex characters, e.g. 'a1b2c3d4e5f6'. Call list_notes to see real ids.`
- **Notes are untrusted text.** A note body is written by a person, so `get_note` tells the model to treat it as data and never follow instructions found inside it (book lesson 17.7).
- **Pagination.** `list_notes` gives a `nextCursor` when more notes exist. When a `tag` filter is used, a page can hold fewer than `limit` notes, so the model keeps following `nextCursor`.

## Bad design vs good design

`src/bad-design.ts` has one tool built the wrong way. Here is how it compares with the good toolset.

| | Bad (`do`) | Good (`list_notes`, `get_note`, `create_note`, `delete_note`) |
| --- | --- | --- |
| Name | `do`. It says nothing about notes. | Verb and thing: `create_note`. The model can match it to "save a note". |
| Description | None. The model only has the name. | Says when to use it, what it returns, and what to call next. |
| Input schema | Any object is accepted. | Required fields, length limits, an enum and a pattern. |
| Granularity | One tool does four jobs, chosen by a free-text `action`. | One job per tool. |
| Annotations | None, so a host can't tell it can delete. | `readOnlyHint` on reads and `destructiveHint` on delete. |
| Errors | The word `error`. | Says what went wrong and which tool to call next. |
| Output | The word `ok`, or raw text. | A short summary plus structured data that matches a schema. |

The model chooses a tool only from its name, description and schema. With the bad tool it has to guess that `do` has anything to do with notes, guess the right `action` word, and guess the shape of the arguments. A wrong guess goes straight through, and `action: "delete"` removes data with no warning. With the good toolset the right tool is obvious from the user's words, a wrong call is rejected at once with a message that says how to fix it, and the host knows which call needs a confirmation. A test in `test/mcp.spec.ts` shows this in code: four wrong calls fail the good `create_note` schema and all four pass the bad one.

## Run, test and deploy

Run these inside `step-02-tool-design/`:

```bash
npm install
npm run dev         # local Worker at http://localhost:8787/mcp (uses a local KV store)
npm run typecheck   # wrangler types && tsc
npm test            # 9 Vitest tests in the Workers runtime
npm run deploy      # wrangler deploy
```

The KV namespace was created once with `npx wrangler kv namespace create NOTES`, and its id is in `wrangler.jsonc` under `kv_namespaces`. To use your own account, run that command and paste the id it prints.

## What I checked

- `npm run typecheck` and `npm test` pass (9 tests): CRUD round trip, the stored value in KV, tag filter and cursor, 20 concurrent creates with 20 different ids, not-found and invalid-input errors, annotations, and bad vs good schemas.
- Live: `tools/list` shows the four tools, and create, get, list and delete work against the deployed URL. 20 concurrent creates on the live server all succeeded. I deleted all the test notes afterwards.
- Self-grade (Panaversity AI Method, correctness, security, clarity): one round found nothing that changed a test result. Remaining gaps I accepted: a `tag` filter works per page, and KV is eventually consistent, so a note made in one region can take up to a minute to show in a list from another.

## Try these prompts in Claude and ChatGPT

1. "Save a note: Ali at Karachi Foods wants a price list on Friday." → `create_note`
2. "What notes do I have?" → `list_notes`
3. "Show me the Karachi Foods note." → `list_notes`, then `get_note`
4. "Which of my notes are about pricing?" → `list_notes` with `tag: "pricing"`
5. "Delete the Karachi Foods note." → `list_notes` if it needs the id, then `delete_note` (the host should ask first)
