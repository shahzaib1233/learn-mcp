// Applies the numbered SQL files in db/migrations/ to Neon, in order, once each.
//
//   npm run migrate                       -> schema "step_09" (the one the Worker uses)
//   npm run migrate -- --schema step_09_x -> another schema, e.g. a throwaway one to try things
//
// How it works: each file runs inside its own transaction, and its name is recorded in
// <schema>.schema_migrations, so running the script again does nothing for files that already ran.
// The placeholders {{app}} and {{staging}} in the SQL become <schema> and <schema>_staging.
// Needs the Neon connection string in NEON_URL (environment variable, or a line in .dev.vars).

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const MIGRATIONS_DIR = fileURLToPath(new URL("../db/migrations", import.meta.url).href);
const SCHEMA_NAME = /^[a-z][a-z0-9_]{0,40}$/;

export function readDevVar(name: string, file = ".dev.vars"): string | undefined {
  if (process.env[name]) return process.env[name];
  if (!existsSync(file)) return undefined;
  const line = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .find((l) => l.startsWith(`${name}=`));
  return line?.slice(name.length + 1).trim();
}

export interface MigrateOptions {
  connectionString: string;
  /** The Postgres schema for this run, e.g. "step_09". The staging schema is "<schema>_staging". */
  schema: string;
  /** Print what ran. */
  log?: (message: string) => void;
}

export async function migrate({ connectionString, schema, log = () => {} }: MigrateOptions): Promise<string[]> {
  // The schema name is pasted into SQL, so it must be boring.
  if (!SCHEMA_NAME.test(schema)) throw new Error(`Unsafe schema name: ${schema}`);
  const staging = `${schema}_staging`;
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();

  const client = new pg.Client({ connectionString });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${schema}.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    // Two runs at once would fight over the same tables, so take a lock for this schema.
    await client.query("SELECT pg_advisory_lock(hashtext($1))", [`migrate:${schema}`]);
    const done = new Set((await client.query(`SELECT name FROM ${schema}.schema_migrations`)).rows.map((r) => r.name));
    for (const file of files) {
      if (done.has(file)) {
        log(`skip   ${file}`);
        continue;
      }
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8").replaceAll("{{staging}}", staging).replaceAll("{{app}}", schema);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(`INSERT INTO ${schema}.schema_migrations (name) VALUES ($1)`, [file]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${(error as Error).message}`);
      }
      applied.push(file);
      log(`apply  ${file}`);
    }
  } finally {
    await client.end();
  }
  return applied;
}

// Run from the command line.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const flag = process.argv.indexOf("--schema");
  const schema = flag > -1 ? process.argv[flag + 1]! : "step_09";
  const connectionString = readDevVar("NEON_URL");
  if (!connectionString) {
    console.error("NEON_URL is not set. Put it in .dev.vars (see .dev.vars.example).");
    process.exit(1);
  }
  migrate({ connectionString, schema, log: console.log }).then(
    (applied) => console.log(applied.length ? `Done: ${applied.length} migration(s) applied to ${schema}.` : `${schema} is up to date.`),
    (error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
}
