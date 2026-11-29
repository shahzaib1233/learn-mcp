import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { expect } from "vitest";
import worker from "../src/index";

// Send one JSON-RPC request to /mcp, the way a remote MCP client does.
export async function rpc(method: string, params: Record<string, unknown> = {}) {
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A real HTTP request always has Host. The handler checks it on localhost
      // endpoints (DNS-rebinding protection), and a hand-built Request has none.
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params }),
    // The cast gives the hand-built Request the type a real incoming request has.
  }) as Request<unknown, IncomingRequestCfProperties>;
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  expect(response.status).toBe(200);
  const text = await response.text();
  // The handler answers with plain JSON or a one-event SSE stream, so accept both.
  const json = text.trimStart().startsWith("{")
    ? text
    : text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .find((data) => data.startsWith("{"));
  return JSON.parse(json ?? "null");
}

export const callTool = (name: string, args: Record<string, unknown> = {}) =>
  rpc("tools/call", { name, arguments: args });
