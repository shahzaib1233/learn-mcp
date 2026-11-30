import { z } from "zod";
import { schemaNames, type Db, type DbConfig } from "./db";

// describe_schema: what the tables look like, read from Postgres's own catalogue, so the model can
// explain the design (and never has to guess column names). Fixed SQL, read-only.

// The tables of the normalized design, in the order they depend on each other.
const TABLES = ["categories", "customers", "products", "orders", "order_items"] as const;

export const describeOutput = z.object({
  schema: z.string(),
  database: z.string().describe("The Postgres database that answered: the shared one, or this company's dedicated one"),
  tables: z.array(
    z.object({
      name: z.string(),
      rowsInYourCompany: z.number(),
      columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
      constraints: z.array(z.string()),
    }),
  ),
  stagingTables: z.array(z.string()),
  notes: z.array(z.string()),
});

export async function describeSchema(db: Db, config: Pick<DbConfig, "schema">, orgId: string) {
  const { app, staging } = schemaNames(config);

  const columns = await db.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
    `SELECT table_name, column_name, data_type, is_nullable
     FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = ANY($2::text[])
     ORDER BY table_name, ordinal_position`,
    [app, [...TABLES]],
  );
  // pg_get_constraintdef writes each key as readable text, e.g. FOREIGN KEY (org_id, customer_id) REFERENCES ...
  const constraints = await db.query<{ table_name: string; definition: string }>(
    `SELECT c.conrelid::regclass::text AS table_name, pg_get_constraintdef(c.oid) AS definition
     FROM pg_constraint c
     WHERE c.connamespace = $1::regnamespace AND c.contype IN ('p', 'f', 'u', 'c')
     ORDER BY c.contype DESC, c.conname`,
    [app],
  );
  const [{ database }] = await db.query<{ database: string }>(`SELECT current_database() AS database`);
  const stagingTables = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name`,
    [staging],
  );

  const tables = [];
  for (const name of TABLES) {
    // Table names come from the fixed list above, never from the model.
    const [{ count }] = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${name} WHERE org_id = $1`, [orgId]);
    tables.push({
      name,
      rowsInYourCompany: count,
      columns: columns
        .filter((c) => c.table_name === name)
        .map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.is_nullable === "YES" })),
      constraints: constraints.filter((c) => c.table_name.replace(/^.*\./, "") === name).map((c) => c.definition),
    });
  }
  return {
    schema: app,
    database,
    tables,
    stagingTables: stagingTables.map((t) => t.table_name),
    notes: [
      "Every table has org_id (the company) as the first column of its key, and every foreign key includes org_id, so a row can never point at another company's row.",
      "order_items.unit_price is a copy of the price at the time of sale, kept on purpose: it breaks third normal form deliberately so old orders do not change when a product's price does.",
      "The staging tables hold the original flat spreadsheet (flat_sales) and the first and second normal form steps on the way to the design above.",
    ],
  };
}
