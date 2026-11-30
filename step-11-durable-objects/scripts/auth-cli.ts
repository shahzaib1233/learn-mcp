// Read by the Better Auth CLI only, to generate the D1 migration (see NOTES.md).
// It uses an in-memory SQLite database because the CLI runs in Node, not in a Worker.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth";

export const auth = createAuth(new DatabaseSync(":memory:") as never, {
  baseURL: "http://localhost:8787",
  secret: "cli-only-secret-that-is-never-used-for-real-0000",
});
