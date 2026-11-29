import { describe, expect, it } from "vitest";
import { callTool, rpc } from "./helpers";

async function makeNote(title: string, body: string, tag?: string) {
  const reply = await callTool("create_note", { title, body, tag });
  expect(reply.result.isError).toBeFalsy();
  return reply.result.structuredContent.id as string;
}

describe("notes as resources", () => {
  it("offers the note://{id} resource template", async () => {
    const reply = await rpc("resources/templates/list");
    const templates = reply.result.resourceTemplates;
    expect(templates.map((t: { uriTemplate: string }) => t.uriTemplate)).toContain("note://{id}");
  });

  it("lists each note as a note:// resource, without its text", async () => {
    const id = await makeNote("Resource list note", "secret body text", "meeting");
    const reply = await rpc("resources/list");
    const entry = reply.result.resources.find((r: { uri: string }) => r.uri === `note://${id}`);
    expect(entry).toMatchObject({ name: "Resource list note", mimeType: "text/markdown" });
    expect(JSON.stringify(entry)).not.toContain("secret body text");
  });

  it("reads a note's text with resources/read", async () => {
    const id = await makeNote("Karachi Foods call", "Ali wants a price list on Friday", "call");
    const reply = await rpc("resources/read", { uri: `note://${id}` });
    const [content] = reply.result.contents;
    expect(content.uri).toBe(`note://${id}`);
    expect(content.mimeType).toBe("text/markdown");
    expect(content.text).toContain("# Karachi Foods call");
    expect(content.text).toContain("Ali wants a price list on Friday");
  });

  it("returns an error for a note that does not exist or an invalid id", async () => {
    for (const uri of ["note://000000000000", "note://not-an-id"]) {
      const reply = await rpc("resources/read", { uri });
      expect(reply.error, uri).toBeTruthy();
    }
  });

  it("stops listing a note once it is deleted", async () => {
    const id = await makeNote("Soon gone", "bye");
    await callTool("delete_note", { id });
    const reply = await rpc("resources/list");
    expect(reply.result.resources.map((r: { uri: string }) => r.uri)).not.toContain(`note://${id}`);
  });
});

describe("the summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const reply = await rpc("prompts/list");
    const prompt = reply.result.prompts.find((p: { name: string }) => p.name === "summarize_notes");
    expect(prompt).toBeTruthy();
    const tag = prompt.arguments.find((a: { name: string }) => a.name === "tag");
    expect(tag).toBeTruthy();
    expect(tag.required).toBeFalsy();
  });

  it("tells the model to use the notes tools, for all notes", async () => {
    const reply = await rpc("prompts/get", { name: "summarize_notes", arguments: {} });
    const text: string = reply.result.messages[0].content.text;
    expect(reply.result.messages[0].role).toBe("user");
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("note:// resources");
    expect(text).toContain("all my notes");
  });

  it("narrows to one tag when given", async () => {
    const reply = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "pricing" } });
    const text: string = reply.result.messages[0].content.text;
    expect(text).toContain('tagged "pricing"');
    expect(text).toContain('with tag "pricing"');
  });

  it("rejects a tag that is not in the enum", async () => {
    const reply = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "nonsense" } });
    expect(reply.error).toBeTruthy();
  });
});

describe("the notes tools still work (and tell the handler the list changed)", () => {
  it("still lists the four notes tools", async () => {
    const reply = await rpc("tools/list");
    const names = reply.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
  });

  it("creates and deletes without error when nobody is listening for changes", async () => {
    const id = await makeNote("Notify check", "x");
    const deleted = await callTool("delete_note", { id });
    expect(deleted.result.structuredContent).toEqual({ id, deleted: true });
  });

  it("advertises listChanged for resources and prompts", async () => {
    // Older clients still open with `initialize`, and the handler answers it
    // statelessly (no session is kept), so it is the easiest way to read capabilities.
    const reply = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    });
    const caps = reply.result?.capabilities;
    expect(caps?.resources?.listChanged).toBe(true);
    expect(caps?.prompts?.listChanged).toBe(true);
  });
});
