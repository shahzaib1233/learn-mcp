import { forTenant, type DbConfig } from "./db";
import { tenantKey, type Tier } from "./tenant";

// ---------------------------------------------------------------------------
// The tenant router: given a company, which database holds its data?
//
//   shared      -> the shared Hyperdrive config (HYPERDRIVE). Many companies, one database, kept apart by
//                  row-level security.
//   enterprise  -> a Hyperdrive config of its own (e.g. HYPERDRIVE_ENTERPRISE), pointing at a database that
//                  holds only that company.
//
// The answer comes from the `tenants` table in the shared database (a company with no row is shared), cached
// in Workers KV for a minute under org:<orgId>:tier. Tools never see any of this: they get a database config
// and call forTenant(), the same way for every tier.
// ---------------------------------------------------------------------------

/** The Hyperdrive bindings a company's row may name. Anything else is refused (fail closed). */
export const ENTERPRISE_BINDINGS = ["HYPERDRIVE_ENTERPRISE"] as const;
type EnterpriseBinding = (typeof ENTERPRISE_BINDINGS)[number];

const TIER_CACHE_SECONDS = 60;

export interface TenantDatabase {
  tier: Tier;
  /** What to connect to for this company. */
  config: DbConfig;
  /** A label for people and tests ("shared", or the binding name of the dedicated database). Not a secret. */
  label: string;
}

export interface RouterEnv {
  HYPERDRIVE: Hyperdrive;
  HYPERDRIVE_ENTERPRISE: Hyperdrive;
  DB_SCHEMA: string;
  CACHE: KVNamespace;
}

interface TenantRow {
  tier: Tier;
  binding: EnterpriseBinding | null;
}

function parseRow(value: unknown): TenantRow | null {
  if (typeof value !== "object" || value === null) return null;
  const { tier, binding } = value as { tier?: unknown; binding?: unknown };
  if (tier === "shared") return { tier, binding: null };
  if (tier === "enterprise" && ENTERPRISE_BINDINGS.includes(binding as EnterpriseBinding)) {
    return { tier, binding: binding as EnterpriseBinding };
  }
  return null;
}

async function lookup(env: RouterEnv, orgId: string): Promise<TenantRow> {
  const key = tenantKey({ orgId }, "tier");
  const cached = parseRow(await env.CACHE.get(key, "json"));
  if (cached) return cached;

  const shared: DbConfig = { connectionString: env.HYPERDRIVE.connectionString, schema: env.DB_SCHEMA };
  // A lookup must not copy sample data into the shared database for a company that lives elsewhere.
  const rows = await forTenant(shared, orgId, { seed: false }, (db) =>
    db.query<{ tier: string; database_binding: string | null }>(`SELECT tier, database_binding FROM tenants WHERE org_id = $1`, [orgId]),
  );
  const row = rows[0] ? parseRow({ tier: rows[0].tier, binding: rows[0].database_binding }) : { tier: "shared" as const, binding: null };
  // A row that names a binding we do not know is a mistake or an attack: refuse to guess a database.
  if (!row) throw new Error("This company is assigned to a database the server does not know.");
  await env.CACHE.put(key, JSON.stringify(row), { expirationTtl: TIER_CACHE_SECONDS });
  return row;
}

export async function routeTenant(env: RouterEnv, orgId: string): Promise<TenantDatabase> {
  const row = await lookup(env, orgId);
  if (row.tier === "enterprise" && row.binding) {
    return {
      tier: "enterprise",
      config: { connectionString: env[row.binding].connectionString, schema: env.DB_SCHEMA },
      label: row.binding,
    };
  }
  return { tier: "shared", config: { connectionString: env.HYPERDRIVE.connectionString, schema: env.DB_SCHEMA }, label: "shared" };
}
