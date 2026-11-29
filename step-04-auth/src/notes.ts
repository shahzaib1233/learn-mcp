import { z } from "zod";

// ---------------------------------------------------------------------------
// Schemas. They are the guardrails: tight types, length limits and an enum for
// the tag, so a bad call fails early with a message the model can act on.
// ---------------------------------------------------------------------------

/** What kind of note this is. An enum stops the model inventing tags like "Call!!". */
export const NOTE_TAGS = ["call", "meeting", "follow-up", "pricing", "other"] as const;

/** Note ids are 12 lowercase hex characters, made by the server (never by the model). */
export const noteIdSchema = z
  .string()
  .regex(/^[a-f0-9]{12}$/, "A note id is 12 lowercase hex characters, e.g. 'a1b2c3d4e5f6'. Call list_notes to see real ids.")
  .describe("The note's id, exactly as returned by list_notes or create_note");

export const createNoteInput = z.object({
  title: z.string().trim().min(1).max(100).describe("Short title, e.g. 'Karachi Foods price list call'"),
  body: z.string().trim().min(1).max(2000).describe("The note text, e.g. 'Ali wants a price list by Friday'"),
  tag: z.enum(NOTE_TAGS).optional().describe("Optional category for the note"),
});

export const listNotesInput = z.object({
  tag: z.enum(NOTE_TAGS).optional().describe("Only return notes with this tag"),
  limit: z.number().int().min(1).max(50).default(20).describe("How many notes to return per page (1 to 50)"),
  cursor: z.string().max(512).optional().describe("The nextCursor from the previous page, to get the next page"),
});

export const getNoteInput = z.object({ id: noteIdSchema });
export const deleteNoteInput = z.object({ id: noteIdSchema });

// The shape of what tools return in structuredContent.
export const noteSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  tag: z.enum(NOTE_TAGS).optional(),
  createdAt: z.string().describe("ISO 8601 time the note was created"),
});
export const noteSchema = noteSummarySchema.extend({ body: z.string() });

export type Note = z.infer<typeof noteSchema>;
export type NoteSummary = z.infer<typeof noteSummarySchema>;

// ---------------------------------------------------------------------------
// The store. All data lives in Workers KV, never in the Worker's memory,
// because Cloudflare may run many copies of the Worker and any copy can answer
// the next request. KV is eventually consistent: a change can take up to a
// minute to show in other regions, which is fine for notes.
// ---------------------------------------------------------------------------

// Every function takes the caller's key prefix (see tenant.ts: org:<orgId>:user:<userId>:note:),
// so a user can only ever list, read, write or delete their own notes.

// Title, tag and time are kept in the key's metadata so a list needs no extra reads.
type NoteMetadata = Omit<NoteSummary, "id">;

export async function listNotes(
  kv: KVNamespace,
  prefix: string,
  input: { tag?: string; limit: number; cursor?: string },
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const page = await kv.list<NoteMetadata>({ prefix, limit: input.limit, cursor: input.cursor });
  const notes = page.keys
    .filter((key) => key.metadata)
    .map((key) => ({ id: key.name.slice(prefix.length), ...(key.metadata as NoteMetadata) }))
    // The tag filter runs on each page, so a page can hold fewer than `limit` notes.
    .filter((note) => !input.tag || note.tag === input.tag);
  return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

export async function getNote(kv: KVNamespace, prefix: string, id: string): Promise<Note | null> {
  const note = await kv.get<Omit<Note, "id">>(prefix + id, "json");
  return note ? { id, ...note } : null;
}

export async function createNote(kv: KVNamespace, prefix: string, input: z.infer<typeof createNoteInput>): Promise<Note> {
  const id = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const meta: NoteMetadata = { title: input.title, tag: input.tag, createdAt: new Date().toISOString() };
  await kv.put(prefix + id, JSON.stringify({ ...meta, body: input.body }), { metadata: meta });
  return { id, ...meta, body: input.body };
}

/** Returns false when there was no such note. */
export async function deleteNote(kv: KVNamespace, prefix: string, id: string): Promise<boolean> {
  const exists = (await kv.get(prefix + id)) !== null;
  if (exists) await kv.delete(prefix + id);
  return exists;
}
