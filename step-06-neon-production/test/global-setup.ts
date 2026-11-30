import pg from "pg";
import { migrate, readDevVar } from "../scripts/migrate.ts";

// Runs once, in Node, before the tests: bring the TEST schema in Neon up to date, and clear out the
// rows earlier test runs left behind (every run signs up new companies). The tests use their own schema
// (step_06_test), so they never touch the data the live Worker uses.
export default async function setup() {
  const connectionString = readDevVar("NEON_URL");
  if (!connectionString) throw new Error("The tests need NEON_URL (in .dev.vars) to reach a bootcamp-only Neon database.");
  await migrate({ connectionString, schema: "step_06_test" });
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("DROP SCHEMA IF EXISTS step_06_test_bugs CASCADE");
    // Children before parents.
    for (const table of ["order_items", "orders", "products", "categories", "customers"]) {
      await client.query(`DELETE FROM step_06_test.${table} WHERE org_id <> 'stockroom-demo'`);
    }
    await client.query(`DELETE FROM step_06_test_staging.flat_sales WHERE org_id <> 'stockroom-demo'`);
  } finally {
    await client.end();
  }
}
