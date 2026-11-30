// Embeds the sample policies and product descriptions and loads them into every tenant database.
//
//   npm run embed                 -> the REAL model (bge-m3 on Workers AI), into schema step_10 of every database
//   npm run embed -- --test       -> the deterministic TEST embedder, into the test schema (what the tests use)
//
// The real model is reached with the token Wrangler holds (you must be logged in: `npx wrangler login`).
// Run `npm run migrate:all` first.

import pg from "pg";
import { createEmbedder, testEmbedder, type Embedder } from "../src/embed.ts";
import { loadEmbeddings } from "./embed-lib.ts";
import { readDevVar } from "./migrate.ts";
import { restAi } from "./rest-ai.ts";

const test = process.argv.includes("--test");
const schema = test ? "step_10_test" : "step_10";
const databases = test
  ? [
      ["shared", readDevVar("NEON_URL")],
      ["enterprise (test)", readDevVar("NEON_ENTERPRISE_TEST_URL")],
    ]
  : [
      ["shared", readDevVar("NEON_URL")],
      ["enterprise", readDevVar("NEON_ENTERPRISE_URL")],
    ];

let embedder: Embedder;
if (test) {
  embedder = testEmbedder();
} else {
  embedder = createEmbedder({ AI: restAi() });
}
console.log(`Embedding with ${embedder.name} into schema ${schema}`);

{
  for (const [name, url] of databases) {
    if (!url) throw new Error(`No connection string for the ${name} database in .dev.vars`);
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await loadEmbeddings(client, schema, embedder, (line) => console.log(`${String(name).padEnd(18)} ${line}`));
    } finally {
      await client.end();
    }
  }
}
