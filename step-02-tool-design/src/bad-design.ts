import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// ---------------------------------------------------------------------------
// A DELIBERATELY BAD tool, kept only to compare with the good ones in server.ts.
// It is never registered on the live server. Don't copy it.
//
// What is wrong with it:
//  1. Vague name: "do" says nothing about notes, so the model can't tell when to use it.
//  2. No description: the model has only the name to go on.
//  3. Loose schema: it accepts any object, so a wrong call is not caught early.
//  4. One tool does four jobs (list, read, create, delete) chosen by a free-text
//     "action", so one wrong word deletes data, and no single annotation is true.
//  5. No annotations, so a host can't tell that it can delete anything.
//  6. Errors are a bare "error" string with nothing to act on.
// ---------------------------------------------------------------------------

export const badToolInput = z.object({}).loose();

export function registerBadTool(server: McpServer, notes: KVNamespace) {
  server.registerTool("do", { inputSchema: badToolInput }, async (args) => {
    const { action, id, text } = args as { action?: string; id?: string; text?: string };
    if (action === "delete") await notes.delete(`note:${id}`);
    else if (action === "create") await notes.put(`note:${crypto.randomUUID()}`, String(text));
    else if (action === "get") return { content: [{ type: "text" as const, text: String(await notes.get(`note:${id}`)) }] };
    else if (action !== "list") return { isError: true, content: [{ type: "text" as const, text: "error" }] };
    return { content: [{ type: "text" as const, text: "ok" }] };
  });
}
