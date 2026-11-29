import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Built fresh for every request. The 2026-07-28 spec has no protocol sessions,
// so nothing about one request may survive into the next. If this server were
// created once at module level, state from one caller could leak to another
// (and the SDK would be asked to serve many requests from one instance).
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a friendly greeting for a person. Use when the user asks to greet, welcome or say hello to someone by name.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe("The name of the person to greet, e.g. 'Ayesha'"),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time. Pass an IANA timezone such as 'Asia/Karachi' or 'America/New_York'; defaults to UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe("IANA timezone name, e.g. 'Asia/Karachi'. Defaults to 'UTC'."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      const now = new Date();
      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-GB", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // A recoverable error the model can act on, instead of an opaque throw.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown timezone "${tz}". Use an IANA name such as "Asia/Karachi" or "UTC".`,
            },
          ],
        };
      }
      return {
        content: [{ type: "text", text: `It is ${formatted} (${tz}).` }],
        structuredContent: { timezone: tz, iso: now.toISOString(), formatted },
      };
    },
  );

  return server;
}

// Created once, when the Worker starts. It calls createServer() on every request.
const mcpHandler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
