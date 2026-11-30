// Loading the sample sales policies and product descriptions, with their embeddings, into a database.
// Used by `npm run embed` (the real model) and by the test setup (the deterministic test embedder).
//
// It connects as the database OWNER, because it writes the demo companies' rows directly. The server itself
// never does this: it connects as the least-privilege role, under row-level security.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { toVectorLiteral, type Embedder } from "../src/embed.ts";

const dataFile = (name: string) => fileURLToPath(new URL(`../db/data/${name}`, import.meta.url).href);
const readJson = <T>(name: string): T => JSON.parse(readFileSync(dataFile(name), "utf8")) as T;

interface PolicySet {
  company: string;
  documents: { id: string; title: string; rules: string[] }[];
}

/** Every text this script embeds, so the caller can embed them in one go. */
export function sampleData() {
  return {
    policySets: [readJson<PolicySet>("policies-standard.json"), readJson<PolicySet>("policies-strict.json")],
    productDescriptions: readJson<Record<string, string>>("product-descriptions.json"),
  };
}

export async function loadEmbeddings(client: pg.Client, schema: string, embedder: Embedder, log: (line: string) => void = () => {}) {
  if (!/^[a-z][a-z0-9_]{0,40}$/.test(schema)) throw new Error(`Unsafe schema name: ${schema}`);
  const { policySets, productDescriptions } = sampleData();

  // 1. Policies: one passage per rule, for each sample company.
  for (const set of policySets) {
    const passages = set.documents.flatMap((doc) => doc.rules.map((rule, index) => ({ document: doc.id, line: index + 1, rule })));
    const vectors = await embedder.embed(passages.map((p) => p.rule));
    await client.query("BEGIN");
    try {
      await client.query(`DELETE FROM ${schema}.policy_passages WHERE org_id = $1`, [set.company]);
      await client.query(`DELETE FROM ${schema}.policy_documents WHERE org_id = $1`, [set.company]);
      for (const doc of set.documents) {
        await client.query(`INSERT INTO ${schema}.policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)`, [set.company, doc.id, doc.title]);
      }
      for (const [i, p] of passages.entries()) {
        await client.query(
          `INSERT INTO ${schema}.policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::extensions.vector)`,
          [set.company, p.document, p.line, p.rule, toVectorLiteral(vectors[i]!)],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    log(`${set.company}: ${passages.length} passages in ${set.documents.length} documents`);
  }

  // 2. Product descriptions and their embeddings, for the standard sample company (new companies get a copy).
  const names = Object.keys(productDescriptions);
  const vectors = await embedder.embed(names.map((name) => productDescriptions[name]!));
  await client.query("BEGIN");
  try {
    for (const [i, name] of names.entries()) {
      const result = await client.query(
        `UPDATE ${schema}.products SET description = $2, embedding = $3::extensions.vector WHERE org_id = 'stockroom-demo' AND name = $1`,
        [name, productDescriptions[name], toVectorLiteral(vectors[i]!)],
      );
      if (result.rowCount !== 1) throw new Error(`No product named "${name}" in ${schema}.products.`);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  log(`stockroom-demo: ${names.length} product descriptions embedded`);
}
