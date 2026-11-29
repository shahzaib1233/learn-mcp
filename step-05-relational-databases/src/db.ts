import { Pool, type PoolClient } from "@neondatabase/serverless";
import { assertSafeId } from "./tenant";

// ---------------------------------------------------------------------------
// The Neon connection.
//
// Every tool call opens one connection, runs ONE read-only transaction, and closes it.
// Nothing is kept in the Worker between requests (any copy of the Worker may answer the next one).
//
// Inside the transaction two settings are made with set_config(..., true), which lasts only for
// that transaction:
//   search_path     -> this step's schema, so SQL can say "customers" instead of "step_05.customers"
//   app.tenant_id   -> the caller's company. Nothing reads it yet; step 6 builds row-level
//                      security policies on it.
// Every query ALSO says WHERE org_id = $1, so the company filter does not depend on a setting.
// ---------------------------------------------------------------------------

export interface DbConfig {
  NEON_URL: string;
  DB_SCHEMA: string;
}

/** What a tool may do with the database: run a parameterized query and get rows back. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

/** The company whose data seeds a new company (see demo-data.ts). */
export const DEMO_ORG_ID = "stockroom-demo";

const SCHEMA_NAME = /^[a-z][a-z0-9_]{0,40}$/;

export function schemaNames(config: DbConfig) {
  if (!SCHEMA_NAME.test(config.DB_SCHEMA)) throw new Error("DB_SCHEMA is not a safe schema name.");
  return { app: config.DB_SCHEMA, staging: `${config.DB_SCHEMA}_staging` };
}

/**
 * Run `work` against Neon as one company, in a read-only transaction.
 * `prepare` runs first, on the same connection, outside the read-only transaction
 * (it is how a brand-new company gets its sample data).
 */
export async function withTenantRead<T>(
  config: DbConfig,
  orgId: string,
  prepare: (client: PoolClient) => Promise<void>,
  work: (db: Db) => Promise<T>,
): Promise<T> {
  const { app, staging } = schemaNames(config);
  const tenant = assertSafeId("company id", orgId);
  const pool = new Pool({ connectionString: config.NEON_URL, max: 1 });
  // A connection that drops while idle emits an error event; with no listener it would crash the request.
  pool.on("error", (error: Error) => console.error("idle connection error", error.message));
  const client = await pool.connect();
  try {
    await prepare(client);
    await client.query("BEGIN READ ONLY");
    try {
      await client.query("SELECT set_config('search_path', $1, true), set_config('app.tenant_id', $2, true)", [
        `${app}, ${staging}`,
        tenant,
      ]);
      const result = await work({ query: async (sql, params) => (await client.query(sql, params as unknown[])).rows });
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    client.release();
    await pool.end();
  }
}
