import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

// Send one JSON-RPC request to /mcp, the way a remote MCP client does.
async function rpc(id: number, method: string, params: Record<string, unknown>) {
  // The cast gives the hand-built Request the type a real incoming request has.
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A real HTTP request always has Host. The handler checks it on localhost
      // endpoints (DNS-rebinding protection), and a hand-built Request has none.
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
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

describe("learn-mcp-step-01", () => {
  it("lists greet and get_time", async () => {
    const reply = await rpc(1, "tools/list", {});
    const names = reply.result.tools.map((tool: { name: string }) => tool.name).sort();
    expect(names).toEqual(["get_time", "greet"]);
  });

  // Proves the server keeps no state between requests: 20 calls in flight at once,
  // each must get back its own name and no one else's.
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person${i}`);
    const replies = await Promise.all(
      names.map((name, i) => rpc(100 + i, "tools/call", { name: "greet", arguments: { name } })),
    );
    replies.forEach((reply, i) => {
      expect(reply.id).toBe(100 + i);
      expect(reply.result.isError).toBeFalsy();
      const text: string = reply.result.content[0].text;
      expect(text).toContain(names[i]);
      for (const other of names.filter((_, j) => j !== i)) {
        // "Person1" is a prefix of "Person10", so match the whole word.
        expect(text).not.toMatch(new RegExp(`\\b${other}\\b`));
      }
    });
  });

  it("get_time returns the time in the requested timezone", async () => {
    const reply = await rpc(2, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Asia/Karachi" },
    });
    expect(reply.result.isError).toBeFalsy();
    expect(reply.result.structuredContent.timezone).toBe("Asia/Karachi");
  });

  it("get_time defaults to UTC", async () => {
    const reply = await rpc(3, "tools/call", { name: "get_time", arguments: {} });
    expect(reply.result.structuredContent.timezone).toBe("UTC");
  });

  it("get_time returns a recoverable error for a bad timezone", async () => {
    const reply = await rpc(4, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Mars/Olympus" },
    });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("IANA");
  });
});
