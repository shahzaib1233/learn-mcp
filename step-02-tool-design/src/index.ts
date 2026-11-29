import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. For every request the handler calls the
// factory, which builds a fresh McpServer around the KV binding. Nothing about a
// request is kept in module scope: the notes live in Workers KV.
const mcpHandler = createMcpHandler(() => createServer(env.NOTES));

export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
