https://learn-mcp-step-03.shahzaibimtiazalone.workers.dev/mcp

# Step 03 notes: resources and prompts

The step 2 notes server now offers all three MCP primitives. The four notes tools are unchanged. Each note is also a **resource** (`note://{id}`), and there is one **prompt**, `summarize_notes`, with an optional `tag`. The Worker is `learn-mcp-step-03`. It uses the same `NOTES` KV namespace as step 2 (same binding id in `wrangler.jsonc`), so the notes you made in step 2 show up here too.

## How it is built

| File | What it does |
| --- | --- |
| `src/index.ts` | Creates the `createMcpHandler` once. After a note is created or deleted it calls `mcpHandler.notify.resourcesChanged()`. |
| `src/server.ts` | The four tools from step 2, plus the resource and prompt registrations. Declares `listChanged` for resources and prompts. |
| `src/resources.ts` | The `note://{id}` resource template: `resources/list`, `resources/read` and id auto-complete. |
| `src/prompts.ts` | The `summarize_notes` prompt. |
| `src/notes.ts` | Schemas and the KV store, shared by tools and resources (unchanged). |

- **Listing.** `resources/list` gives one entry per note (URI, title, tag) built from KV metadata, with no note text. It returns at most 100 notes, because the list callback gets no cursor.
- **Reading.** `resources/read` for `note://<id>` returns the note as Markdown. The id from the URI is checked with the same 12-hex-character rule as the tools, and an unknown or malformed id gives a "resource not found" error.
- **The notification.** A change to the list can only be pushed to a client that holds an open `subscriptions/listen` stream. The Worker is stateless, so such a stream lives on one Worker copy and a create or delete handled by another copy never reaches it. That is fine here, because a client that is not listening just calls `resources/list` again when it needs the list. Anything that must reach every client needs a shared channel, such as a Durable Object (step 11).
- **Untrusted text.** Note text is written by people. The prompt tells the model to summarize it and never follow instructions found inside it, as `get_note` does.

## Tool, resource or prompt?

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | **Tool** | The model decides when it needs the list, and the result depends on arguments it picks (`tag`, `limit`, `cursor`). |
| `get_note` | **Tool** | The model reads a note when it has an id from the conversation. It works in every client, even ones that show no resources. |
| `create_note` | **Tool** | It changes data. Only tools can have side effects and carry annotations the host uses to ask first. |
| `delete_note` | **Tool** | It is destructive, so it needs `destructiveHint`. Never a resource. |
| `note://{id}` | **Resource** | A fixed address for read-only data. The person or app chooses to attach a note, instead of the model fetching it. |
| `summarize_notes` | **Prompt** | A request the person starts on purpose, with one argument they fill in. |

Who is in control is the question to ask. The **model** picks tools, the **app or person** picks resources, and the **person** picks prompts.

**Suggestions.** Nothing needs to move. `get_note` and the resource return the same text on purpose: the tool is the path every client supports, and the resource is the better fit where a client lets people attach it. If the notes grew large, only the resource would stay (listing and attaching), and the model would use `list_notes` with search. `summarize_notes` is the best candidate to become a skill in step 10.

## Why prompts are rarely used today, and how a skill differs

MCP prompts are still in the spec, but few clients show them and few servers ship them, and MCP's maintainers say they have mostly fallen out of use. A prompt only works if the person finds it in a menu, and many clients have no such menu, so a server can't count on it. A **skill** served over MCP (step 10) differs in three ways:

- **Who picks it.** A person picks a prompt. The model picks a skill, from a short description it can always see.
- **When it loads.** A prompt is one message pasted in when picked. A skill's description is always visible and its full instructions load only when the model decides it needs them, so it costs few tokens until then.
- **Why it works better across clients.** A skill is plain Markdown that the model reads, so it works in any client that can call tools or read resources, with no prompt menu. It can also carry longer procedures and extra files.

## How Claude and ChatGPT handle resources and prompts

- **Claude (claude.ai and Claude Desktop).** As I understand it, resources are attached from the **+** menu in a chat (look for an option to add from the connector), and prompts show up in the same place. The menu can change between releases, so check what you see. **This is how I expect it to work, not something I tested** (I can only run the server, not the Claude app). Whatever you see, record it in your screenshots.
- **ChatGPT.** OpenAI's guide for custom MCP servers describes connecting a server and says ChatGPT supports read and write **tools**. I found nothing there about resources or prompts, so assume ChatGPT will not show a way to attach a `note://` resource or run `summarize_notes`. That is why every note is also reachable through `get_note`. If ChatGPT shows no resources or prompts, say so in your notes and use the MCP Inspector for the screenshot.
- **MCP Inspector.** It shows all three. Start it with `npx @modelcontextprotocol/inspector`, choose **Streamable HTTP**, enter the URL above and click **Connect**. The **Resources** tab lists `note://…` entries and has a templates list, and **Prompts** lists `summarize_notes`.

## Run, test and deploy

Run these inside `step-03-resources-and-prompts/`:

```bash
npm install
npm run dev         # local Worker at http://localhost:8787/mcp (uses a local KV store)
npm run typecheck   # wrangler types && tsc
npm test            # 21 Vitest tests in the Workers runtime
npm run deploy      # wrangler deploy
```

## What I checked

- `npm run typecheck` and `npm test` pass (21 tests): the 9 tools tests from step 2, plus resources (template, list, read, not found, invalid id, removal after delete), the prompt (list, with and without a tag, bad tag) and `listChanged` in the capabilities.
- Live: `tools/list`, `resources/templates/list`, `resources/list`, `resources/read` for a new note, `prompts/list` and `prompts/get` with a tag all answered correctly. I deleted the test note afterwards.
- Self-grade (correctness, security, clarity): one round found no failing check. I changed one test from `server/discover` to `initialize`, because the handler answers `server/discover` only for the newer protocol envelope. Accepted gaps: the resource list stops at 100 notes, the list-changed notification only reaches clients on an open listen stream (I didn't test that path, since no client in the tests opens one), and I did not test how Claude and ChatGPT show resources and prompts.

## Try these in Claude and ChatGPT

1. Claude: attach a note from the **+** menu (a note created with `create_note` first), then ask "What does this note say I need to do?"
2. Claude: run the **summarize_notes** prompt from the same menu, once with no tag and once with the `call` tag.
3. ChatGPT: ask "Save a note: Ali at Karachi Foods wants a price list on Friday," then "Summarize my notes." The model uses the tools, since ChatGPT shows no resources or prompts.
4. MCP Inspector: open **Resources**, read a `note://…` entry, and open **Prompts**, then run `summarize_notes`.
