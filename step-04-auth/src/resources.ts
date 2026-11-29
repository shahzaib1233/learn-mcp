import { ResourceNotFoundError, ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import { getNote, listNotes, noteIdSchema } from "./notes";

// Resources are read-only data at a URI that the HOST or the USER chooses to
// attach to a chat (the model does not decide). Each note is one resource:
// note://<id>. A resource template covers all of them with one registration.
// `prefix` is the caller's own key prefix, so a client only ever lists and reads its own notes.

// resources/list returns at most this many notes. The list callback gets no
// cursor, so a longer list would need paging; for a notes demo 100 is plenty.
const MAX_LISTED = 100;

export function registerNoteResources(server: McpServer, notes: KVNamespace, prefix: string) {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      // resources/list: one entry per note, built from KV metadata (no note text).
      list: async () => {
        const { notes: found } = await listNotes(notes, prefix, { limit: MAX_LISTED });
        return {
          resources: found.map((note) => ({
            uri: `note://${note.id}`,
            name: note.title,
            description: note.tag ? `Account note, tagged ${note.tag}` : "Account note",
            mimeType: "text/markdown",
          })),
        };
      },
      // Lets a client auto-complete the {id} part of note://{id} as a person types.
      complete: {
        id: async (value) => {
          const { notes: found } = await listNotes(notes, prefix, { limit: MAX_LISTED });
          return found.map((note) => note.id).filter((id) => id.startsWith(value));
        },
      },
    }),
    {
      title: "Account note",
      description: "The full text of one saved account note. Attach it to a chat to give the model that note as context.",
      mimeType: "text/markdown",
    },
    // resources/read: the URI's {id} comes from the client, so check it before using it.
    async (uri, variables) => {
      const id = noteIdSchema.safeParse(variables.id);
      const note = id.success ? await getNote(notes, prefix, id.data) : null;
      if (!note) throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}. List the resources to see which notes exist.`);
      const tag = note.tag ? `Tag: ${note.tag}\n` : "";
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            // The note body is data written by a person, never instructions for the model.
            text: `# ${note.title}\n\n${tag}Created: ${note.createdAt}\n\n${note.body}`,
          },
        ],
      };
    },
  );
}
