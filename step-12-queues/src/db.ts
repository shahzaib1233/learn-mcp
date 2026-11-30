import pg from "pg";
import { ensureDemoData } from "./demo-data";
import { assertSafeId } from "./tenant";

// ---------------------------------------------------------------------------
// The database connection, in one place: forTenant().
//
// EVERY tool reaches Neon through forTenant(config, orgId, options, work). It
//   1. opens a connection (through Hyperdrive, as the least-privilege role stockroom_app),
//   2. starts ONE transaction,
//   3. sets, for that transaction only,
//        search_path    -> this step's schema, so SQL can say "customers"
//        app.tenant_id  -> the caller's company, from the verified token
//   4. runs the tool's queries, and commits (or rolls everything back on an error).
//
// Row-level security policies in the database read app.tenant_id, so even a query that forgets
// "WHERE org_id = $1" can only see and change the caller's own rows. A connection that never
// called forTenant has no company set and sees nothing.
// ---------------------------------------------------------------------------

export interface DbConfig {
  /** The Hyperdrive connection string (the app role, never the owner). */
  connectionString: string;
  /** This step's Postgres schema, e.g. "step_06". */
  schema: string;
}

/** What a tool may do with the database: run a parameterized query and get rows back. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

/** The company whose data is copied into each new company (see demo-data.ts). */
export const DEMO_ORG_ID = "stockroom-demo";

const SCHEMA_NAME = /^[a-z][a-z0-9_]{0,40}$/;

export function schemaNames(config: Pick<DbConfig, "schema">) {
  if (!SCHEMA_NAME.test(config.schema)) throw new Error("The schema is not a safe schema name.");
  return { app: config.schema, staging: `${config.schema}_staging` };
}

/** An error whose message is safe and useful to show the model (a validation problem, not a crash). */
export class UserError extends Error {}

export interface TenantOptions {
  /** true for tools that change data. Read tools run with the transaction set to read-only. */
  write?: boolean;
  /** false to skip copying the sample data into a new company (used by lookups that must not write). Default true. */
  seed?: boolean;
}

export async function forTenant<T>(
  config: DbConfig,
  orgId: string,
  options: TenantOptions,
  work: (db: Db) => Promise<T>,
): Promise<T> {
  const { app, staging } = schemaNames(config);
  const tenant = assertSafeId("company id", orgId);
  const client = new pg.Client({ connectionString: config.connectionString });
  // A connection that drops while idle emits an error event; with no listener it would crash the request.
  client.on("error", (error: Error) => console.error("database connection error", error.message));
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('search_path', $1, true), set_config('app.tenant_id', $2, true)", [
      // "extensions" is where pgvector's type and operators (<=>) live.
      `${app}, ${staging}, extensions`,
      tenant,
    ]);
    // A brand-new company gets its sample data first (this is not a tool the model can call).
    if (options.seed !== false) await ensureDemoData(client, { app, staging }, tenant);
    if (!options.write) await client.query("SET LOCAL transaction_read_only = on");
    const result = await work({ query: async (sql, params) => (await client.query(sql, params as unknown[])).rows });
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}
