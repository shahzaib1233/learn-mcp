https://learn-mcp-step-01.shahzaibimtiazalone.workers.dev/mcp

# Step 01 notes: hello world MCP server

A minimal remote MCP server on Cloudflare Workers with two tools, `greet` and `get_time`. It has no auth yet, and it keeps no state between requests.

## How it works

- `src/index.ts` creates the handler **once** with `createMcpHandler(createServer)` (from `agents/mcp/server`, MCP SDK v2). For every request the handler calls `createServer()`, which builds a fresh `McpServer` and registers the tools.
- The 2026-07-28 spec has no protocol sessions, so any copy of the Worker can answer any request. Anything that must last between calls will go in a store (KV, D1, Neon or a Durable Object) in later steps.
- If the `McpServer` were created once at module level, one server instance would serve every request. That breaks the stateless handler's rule (it rejects a pre-built server), and any per-request state, such as the caller's identity from step 4 on, could leak from one caller to the next.
- TypeScript 7 only type-checks (`noEmit`). Wrangler bundles the code with esbuild. There is no `nodejs_compat` flag, because the `compatibility_date` (2026-11-29) is after 2026-08-04.

## Run, test and deploy

Run these inside `step-01-hello-world/`:

```bash
npm install
npm run dev         # local Worker at http://localhost:8787/mcp
npm run typecheck   # wrangler types && tsc
npm test            # Vitest in the Workers runtime (5 tests)
npm run deploy      # wrangler deploy (log in first with: npx wrangler login)
```

- Inspect locally: with `npm run dev` running, start the inspector with `npx @modelcontextprotocol/inspector`, choose **Streamable HTTP**, enter `http://localhost:8787/mcp` and click **Connect**, then **List Tools**.
- Quick check with curl:

```bash
curl -s -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
  https://learn-mcp-step-01.shahzaibimtiazalone.workers.dev/mcp \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"greet","arguments":{"name":"Ayesha"}}}'
```

## What I checked

- `npm run typecheck` and `npm test` pass (5 tests, including 20 concurrent `greet` calls that each get back their own name).
- Local `wrangler dev`: `greet`, `get_time` (with a timezone) and `get_time` with a bad timezone (a clear error) all answer correctly.
- Live: `tools/list` returns `greet` and `get_time`, and 20 concurrent `greet` calls against the deployed URL each returned the right name.

## Notes and gotchas

- In tests, a hand-built `Request` has no `Host` header, and the handler rejects that on localhost with `403 Missing Host header` (DNS-rebinding protection). The test sets `host: "localhost"`.
- `@cloudflare/vitest-pool-workers` is replaced by `@cloudflare/vitest-plugin` (with Vitest 4.1.x), as in the current Cloudflare docs.
- npm held back install scripts for `esbuild`, `workerd` and `core-js-pure`. Tests, dev and deploy all worked without approving them.

## Still to do (needs me in the browser)

- [ ] Add the connector in claude.ai or Claude Desktop (**Settings → Connectors → Add custom connector**) with the URL at the top, and ask: "Use the greet tool to greet Ayesha." Save the screenshot as `claude.png`.
- [ ] Add it in ChatGPT (Plugins, custom MCP server) and ask the same. Save the screenshot as `chatgpt.png`.
- [ ] Then tag `step-01-done` in GitHub Desktop (**History**, right-click the commit, **Create Tag…**, **Push origin**).
