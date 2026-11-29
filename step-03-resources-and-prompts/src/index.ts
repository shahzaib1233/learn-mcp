import { env } from "cloudflare:workers";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. For every request the handler calls the
// factory, which builds a fresh McpServer around the KV binding. Nothing about a
// request is kept in module scope: the notes live in Workers KV.
//
// When a note is created or deleted, the tools call notify.resourcesChanged().
// That only reaches clients that hold an open subscriptions/listen stream on this
// same Worker copy, which is fine here: clients that don't listen simply call
// resources/list again the next time they need it.
const mcpHandler: StatelessMcpHandler = createMcpHandler(() =>
  createServer(env.NOTES, () => mcpHandler.notify.resourcesChanged()),
);

export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
