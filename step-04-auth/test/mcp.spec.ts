import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { badToolInput } from "../src/bad-design";
import { createNoteInput } from "../src/notes";
import { beforeAll } from "vitest";
import { newConnection, type Connection } from "./helpers";

// Every test here acts as one signed-in person with a personal company: they sign up,
// run the real OAuth flow and call /mcp with the access token they get back.
let me: Connection;
beforeAll(async () => {
  me = await newConnection("alice");
});
const callTool = async (name: string, args: Record<string, unknown> = {}) => me.callTool(name, args);
const rpc = async (method: string, params: Record<string, unknown> = {}) => (await me.rpc(method, params)).body;

// Create a note through the real tool and return its id.
async function makeNote(title: string, body = "Some note text", tag?: string) {
  const reply = await callTool("create_note", { title, body, tag });
  expect(reply.result.isError).toBeFalsy();
  return reply.result.structuredContent.id as string;
}

describe("tool definitions", () => {
  it("offers the four notes tools and the admin-only member list", async () => {
    const reply = await rpc("tools/list");
    const names = reply.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes"]);
  });

  it("has accurate annotations and a real description on every tool", async () => {
    const { tools } = (await rpc("tools/list")).result;
    const byName = Object.fromEntries(tools.map((t: { name: string }) => [t.name, t]));
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(40);
      expect(tool.outputSchema).toBeDefined();
      expect(tool.annotations.openWorldHint).toBe(false);
    }
    expect(byName.list_notes.annotations.readOnlyHint).toBe(true);
    expect(byName.get_note.annotations.readOnlyHint).toBe(true);
    expect(byName.create_note.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.delete_note.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });
});

describe("notes tools", () => {
  it("creates, reads, lists and deletes a note", async () => {
    const id = await makeNote("Karachi Foods call", "Ali wants a price list on Friday", "call");

    const got = await callTool("get_note", { id });
    expect(got.result.structuredContent).toMatchObject({
      id,
      title: "Karachi Foods call",
      body: "Ali wants a price list on Friday",
      tag: "call",
    });
    expect(got.result.content[0].text).toContain("price list");

    const listed = await callTool("list_notes", { tag: "call" });
    const ids = listed.result.structuredContent.notes.map((n: { id: string }) => n.id);
    expect(ids).toContain(id);
    // A list gives titles only, never the note text.
    expect(JSON.stringify(listed.result.structuredContent)).not.toContain("price list");

    const deleted = await callTool("delete_note", { id });
    expect(deleted.result.structuredContent).toEqual({ id, deleted: true });
    expect((await callTool("get_note", { id })).result.isError).toBe(true);
  });

  it("keeps notes in KV, not in the Worker's memory", async () => {
    const id = await makeNote("Stored in KV", "persisted");
    // The key starts with the company and the owner: org:<orgId>:user:<userId>:note:<id>.
    const raw = await env.NOTES.get(`org:${me.orgId}:user:${me.person.userId}:note:${id}`, "json");
    expect(raw).toMatchObject({ title: "Stored in KV", body: "persisted" });
  });

  it("filters the list by tag and paginates with a cursor", async () => {
    const tagged = await makeNote("Pricing note A", "a", "pricing");
    await makeNote("Meeting note", "b", "meeting");
    const filtered = await callTool("list_notes", { tag: "pricing" });
    const tags = filtered.result.structuredContent.notes.map((n: { tag: string }) => n.tag);
    expect(tags.length).toBeGreaterThan(0);
    expect(new Set(tags)).toEqual(new Set(["pricing"]));
    expect(filtered.result.structuredContent.notes.map((n: { id: string }) => n.id)).toContain(tagged);

    await makeNote("Page filler 1");
    await makeNote("Page filler 2");
    const first = await callTool("list_notes", { limit: 1 });
    const cursor = first.result.structuredContent.nextCursor;
    expect(first.result.structuredContent.notes).toHaveLength(1);
    expect(typeof cursor).toBe("string");
    const second = await callTool("list_notes", { limit: 1, cursor });
    expect(second.result.structuredContent.notes[0].id).not.toBe(first.result.structuredContent.notes[0].id);
  });

  it("20 concurrent creates each get their own id and body", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => callTool("create_note", { title: `Concurrent ${i}`, body: `body-${i}` })),
    );
    const ids = results.map((r, i) => {
      expect(r.result.structuredContent.body).toBe(`body-${i}`);
      return r.result.structuredContent.id as string;
    });
    expect(new Set(ids).size).toBe(20);
  });
});

describe("recoverable errors", () => {
  it("says what to do when a note is not found", async () => {
    const reply = await callTool("get_note", { id: "000000000000" });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("list_notes");
    expect((await callTool("delete_note", { id: "000000000000" })).result.isError).toBe(true);
  });

  it("rejects invalid input with a message that names the problem", async () => {
    const badId = await callTool("get_note", { id: "not-an-id" });
    const missing = await callTool("create_note", { title: "No body" });
    const badTag = await callTool("create_note", { title: "t", body: "b", tag: "Call!!" });
    const tooLong = await callTool("create_note", { title: "x".repeat(101), body: "b" });
    const badLimit = await callTool("list_notes", { limit: 500 });
    for (const reply of [badId, missing, badTag, tooLong, badLimit]) {
      const failed = reply.error ?? (reply.result?.isError ? reply.result : null);
      expect(failed).toBeTruthy();
    }
    const text = JSON.stringify(badId);
    expect(text).toContain("12 lowercase hex");
  });
});

describe("bad design vs good design", () => {
  it("the good schema rejects what the bad one lets through", () => {
    const wrongCalls = [{ title: "no body" }, { title: "", body: "b" }, { title: "t", body: "b", tag: "whatever" }, {}];
    for (const call of wrongCalls) {
      expect(createNoteInput.safeParse(call).success).toBe(false);
      expect(badToolInput.safeParse(call).success).toBe(true);
    }
  });
});
