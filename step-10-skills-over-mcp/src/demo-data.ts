import type pg from "pg";
import { DEMO_ORG_ID } from "./db";

// A company's first call finds an empty database. So that every new sign-up has something to ask
// about, we copy the demo company's year of sales into the new company, once. This is not a tool:
// the model cannot trigger it, and it only ever writes rows for the caller's own company.
//
// Row-level security hides the demo company's rows from everyone (they are another company's), with
// one exception: while a transaction has set app.seeding = 'on', the "demo_sample_read" policies let
// it READ (never write) the demo rows. Only this file sets that flag, and only for the copy.

/** Copy the sample data into `orgId` if that company has none yet. Runs inside forTenant's transaction. */
export async function ensureDemoData(
  client: pg.Client,
  schemas: { app: string; staging: string },
  orgId: string,
): Promise<void> {
  if (orgId === DEMO_ORG_ID) return;
  const { app, staging } = schemas;
  const has = await client.query(`SELECT 1 FROM ${app}.customers WHERE org_id = $1 LIMIT 1`, [orgId]);
  if (has.rowCount) return;

  // Two first calls at once (the model often sends several) must not both copy. The lock is held to the
  // end of the transaction, so the second call waits, then sees the rows and skips.
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`seed:${app}:${orgId}`]);
  const again = await client.query(`SELECT 1 FROM ${app}.customers WHERE org_id = $1 LIMIT 1`, [orgId]);
  if (again.rowCount) return;

  await client.query("SELECT set_config('app.seeding', 'on', true)");
  const copy = (table: string, columns: string) =>
    client.query(`INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM ${table} WHERE org_id = $2`, [
      orgId,
      DEMO_ORG_ID,
    ]);
  // Parents before children, because of the foreign keys.
  await copy(`${app}.categories`, "category_id, name");
  await copy(`${app}.customers`, "customer_id, name, email, city");
  await copy(`${app}.products`, "product_id, category_id, name, list_price, description, embedding");
  await copy(`${app}.orders`, "order_id, customer_id, order_date");
  await copy(`${app}.order_items`, "order_id, line_no, product_id, quantity, unit_price");
  // The sales policies, with their embeddings (a copy, so a new company needs no model call to search them).
  await copy(`${app}.policy_documents`, "document_id, title");
  await copy(`${app}.policy_passages`, "document_id, line, content, embedding");
  await copy(
    `${staging}.flat_sales`,
    "order_id, order_date, customer_name, customer_email, customer_city, product_name, product_category, product_price, quantity",
  );
  await client.query("SELECT set_config('app.seeding', 'off', true)");
}
