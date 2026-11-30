import pg from "pg";
import { loadEmbeddings } from "../scripts/embed-lib.ts";
import { migrate, readDevVar } from "../scripts/migrate.ts";
import { testEmbedder } from "../src/embed.ts";

// Runs once, in Node, before the tests: bring the TEST schema up to date in EVERY tenant test database (the
// shared one and the dedicated one), load the sample policies and product descriptions with the deterministic
// TEST embedder (no network), and clear out the rows earlier test runs left behind (every run signs up new
// companies). The tests use their own schema (step_12_test) and their own dedicated database, so they never
// touch the data the live Worker uses.
const SCHEMA = "step_12_test";

export default async function setup() {
  const databases = [readDevVar("NEON_URL"), readDevVar("NEON_ENTERPRISE_TEST_URL")];
  if (databases.some((url) => !url)) throw new Error("The tests need NEON_URL and NEON_ENTERPRISE_TEST_URL (in .dev.vars).");
  for (const connectionString of databases as string[]) {
    await migrate({ connectionString, schema: SCHEMA });
    const client = new pg.Client({ connectionString });
    await client.connect();
    try {
      await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA}_bugs CASCADE`);
      // Children before parents. The sample companies (stockroom-demo and stockroom-demo-strict) keep their rows.
      await client.query(`DELETE FROM ${SCHEMA}.policy_passages WHERE org_id NOT LIKE 'stockroom-demo%'`);
      await client.query(`DELETE FROM ${SCHEMA}.policy_documents WHERE org_id NOT LIKE 'stockroom-demo%'`);
      for (const table of ["order_items", "orders", "products", "categories", "customers", "company_settings", "company_playbook", "tenants"]) {
        await client.query(`DELETE FROM ${SCHEMA}.${table} WHERE org_id <> 'stockroom-demo'`);
      }
      await client.query(`DELETE FROM ${SCHEMA}_staging.flat_sales WHERE org_id <> 'stockroom-demo'`);
      await loadEmbeddings(client, SCHEMA, testEmbedder());
    } finally {
      await client.end();
    }
  }
}
