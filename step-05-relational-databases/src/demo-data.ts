import type { PoolClient } from "@neondatabase/serverless";
import { DEMO_ORG_ID, schemaNames, type DbConfig } from "./db";

// A company's first call finds an empty database. So that every new sign-up has something to ask
// about, we copy the demo company's year of sales into the new company, once. This is not a tool:
// the model cannot trigger it, and it never touches any other company's rows.

/** Copy the sample data into `orgId` if that company has none yet. Safe to call on every request. */
export async function ensureDemoData(client: PoolClient, config: DbConfig, orgId: string): Promise<void> {
  if (orgId === DEMO_ORG_ID) return;
  const { app, staging } = schemaNames(config);
  const has = await client.query(`SELECT 1 FROM ${app}.customers WHERE org_id = $1 LIMIT 1`, [orgId]);
  if (has.rowCount) return;

  await client.query("BEGIN");
  try {
    // Two first calls at once (the model often sends several) must not both copy.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`seed:${app}:${orgId}`]);
    const again = await client.query(`SELECT 1 FROM ${app}.customers WHERE org_id = $1 LIMIT 1`, [orgId]);
    if (!again.rowCount) {
      const copy = (table: string, columns: string) =>
        client.query(
          `INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM ${table} WHERE org_id = $2`,
          [orgId, DEMO_ORG_ID],
        );
      // Parents before children, because of the foreign keys.
      await copy(`${app}.categories`, "category_id, name");
      await copy(`${app}.customers`, "customer_id, name, email, city");
      await copy(`${app}.products`, "product_id, category_id, name, list_price");
      await copy(`${app}.orders`, "order_id, customer_id, order_date");
      await copy(`${app}.order_items`, "order_id, line_no, product_id, quantity, unit_price");
      await copy(
        `${staging}.flat_sales`,
        "order_id, order_date, customer_name, customer_email, customer_city, product_name, product_category, product_price, quantity",
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}
