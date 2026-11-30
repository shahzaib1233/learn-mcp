import { env } from "cloudflare:workers";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { newConnection, type Connection } from "./helpers";

// ---------------------------------------------------------------------------
// The data matrix (book lesson 19.12): act as ONE company against EVERY table and tool, and check
// that nothing of another company is visible or writable. The matrix is a function that returns a list
// of findings, so the same function can be pointed at deliberately broken tables to prove it notices.
// ---------------------------------------------------------------------------

const vars = env as unknown as Record<string, string>;
const config = { connectionString: vars.APP_DATABASE_URL!, schema: "step_10_test" };
const SCHEMAS = ["step_10_test", "step_10_test_staging"];

async function connectAs(url: string) {
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  return client;
}

/** Run `fn` as the app role inside a transaction that is always rolled back, with the company set (or not). */
async function asApp<T>(tenant: string | null, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = await connectAs(vars.APP_DATABASE_URL!);
  try {
    await client.query("BEGIN");
    if (tenant) await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
}

const owner = async <T>(fn: (client: pg.Client) => Promise<T>, url: string = vars.OWNER_DATABASE_URL!) => {
  const client = await connectAs(url);
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
};

/** Every table with an org_id column in the given schemas. */
async function tenantTables(schemas: string[]): Promise<string[]> {
  return owner(async (c) => {
    const { rows } = await c.query(
      `SELECT c.table_schema || '.' || c.table_name AS name
       FROM information_schema.columns c
       JOIN information_schema.tables t USING (table_schema, table_name)
       WHERE c.column_name = 'org_id' AND t.table_type = 'BASE TABLE' AND c.table_schema = ANY($1::text[])
       ORDER BY 1`,
      [schemas],
    );
    return rows.map((r) => r.name as string);
  });
}

/** Act as company A against every table. Returns what is wrong (an empty list means all good). */
async function runMatrix(tables: string[], companyA: string, companyB: string): Promise<string[]> {
  const findings: string[] = [];
  // One connection and one transaction for the whole matrix; each check runs in a savepoint that is rolled back,
  // so nothing is kept and a refused statement (an error) does not spoil the next check.
  const client = await connectAs(vars.APP_DATABASE_URL!);
  try {
    await client.query("BEGIN; SAVEPOINT check_point");
    const check = async <T>(company: string, run: () => Promise<T>): Promise<T> => {
      // One round trip: undo the last check, start a new one, and set the company (a safe id, so it can be inlined).
      if (!/^[A-Za-z0-9_-]*$/.test(company)) throw new Error("unsafe company id");
      await client.query(`ROLLBACK TO SAVEPOINT check_point; SELECT set_config('app.tenant_id', '${company}', true)`);
      return run();
    };
    // A statement that may be refused by row-level security or by missing privileges (both 42501).
    const attempt = (company: string, sql: string, params: unknown[]) =>
      check(company, async () => {
        try {
          return (await client.query(sql, params)).rowCount ?? 0;
        } catch (error) {
          return (error as { code?: string }).code === "42501" ? 0 : -1;
        }
      });

    for (const table of tables) {
      // 1. With no company, nothing may be visible. (The empty string is a company no row has.)
      const none = await check("", async () => (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
      if (none > 0) findings.push(`${table}: ${none} row(s) visible with no company set`);

      // 2. As A, no other company's rows may be visible.
      const other = await check(companyA, async () =>
        (await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id <> $1`, [companyA])).rows[0].n,
      );
      if (other > 0) findings.push(`${table}: sees ${other} row(s) of another company`);

      // 3. As A, another company's rows may not be changed or deleted.
      const updated = await attempt(companyA, `UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [companyB]);
      if (updated) findings.push(`${table}: can UPDATE ${updated} row(s) of another company`);
      const deleted = await attempt(companyA, `DELETE FROM ${table} WHERE org_id = $1`, [companyB]);
      if (deleted) findings.push(`${table}: can DELETE ${deleted} row(s) of another company`);

      // 4. A row may not be moved into another company (UPDATE ... WITH CHECK).
      const moved = await attempt(companyA, `UPDATE ${table} SET org_id = $2 WHERE org_id = $1`, [companyA, companyB]);
      if (moved) findings.push(`${table}: can MOVE rows into another company`);

      // 5. A row may not be inserted for another company (INSERT ... WITH CHECK). The row has only org_id, so if it
      // gets past the policy it can only then fail on a constraint (code 23502), which means security let it through.
      const inserted = await check(companyA, async () => {
        try {
          await client.query(`INSERT INTO ${table} (org_id) VALUES ($1)`, [companyB]);
          return true;
        } catch (error) {
          return (error as { code?: string }).code !== "42501";
        }
      });
      if (inserted) findings.push(`${table}: can INSERT rows for another company`);
    }
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
  return findings;
}

/** Structural checks on the schema and the role (book lesson 19.10). */
async function structuralFindings(schemas: string[], url?: string): Promise<string[]> {
  return owner(async (c) => {
    const findings: string[] = [];
    const q = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows;

    const role = (await q(`SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolcanlogin FROM pg_roles WHERE rolname = 'stockroom_app'`))[0];
    if (!role) return ["the stockroom_app role does not exist"];
    if (role.rolsuper) findings.push("the app role is a superuser");
    if (role.rolbypassrls) findings.push("the app role has BYPASSRLS");
    if (role.rolcreatedb || role.rolcreaterole) findings.push("the app role can create databases or roles");

    for (const row of await q(
      `SELECT n.nspname || '.' || c.relname AS name, c.relrowsecurity AS on, c.relforcerowsecurity AS forced
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = ANY($1::text[]) AND c.relkind = 'r' AND c.relname <> 'schema_migrations'`,
      [schemas],
    )) {
      if (!row.on) findings.push(`${row.name}: row-level security is OFF`);
      if (!row.forced) findings.push(`${row.name}: row-level security is not FORCED`);
      for (const privilege of ["TRUNCATE", "REFERENCES", "TRIGGER"]) {
        if ((await q(`SELECT has_table_privilege('stockroom_app', $1, $2) AS yes`, [row.name, privilege]))[0].yes) {
          findings.push(`${row.name}: the app role has ${privilege}`);
        }
      }
    }
    for (const row of await q(
      `SELECT n.nspname || '.' || c.relname AS name, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = ANY($1::text[]) AND c.relkind IN ('v', 'm')`,
      [schemas],
    )) {
      findings.push(`${row.name}: a ${row.relkind === "m" ? "materialized view" : "view"} (can bypass row-level security)`);
    }
    for (const row of await q(
      `SELECT n.nspname || '.' || p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = ANY($1::text[]) AND p.prosecdef`,
      [schemas],
    )) {
      findings.push(`${row.name}: a SECURITY DEFINER function`);
    }
    for (const schema of schemas) {
      if ((await q(`SELECT has_schema_privilege('stockroom_app', $1, 'CREATE') AS yes`, [schema]))[0].yes) {
        findings.push(`${schema}: the app role can create objects`);
      }
    }
    return findings;
  }, url);
}

let alice: Connection;
let bob: Connection;
const BOB_MARKER = "BOB-SECRET-CUSTOMER";

beforeAll(async () => {
  alice = await newConnection("alice");
  bob = await newConnection("bob");
  // Both companies get their sample data on their first call.
  await Promise.all([alice.callTool("describe_schema"), bob.callTool("describe_schema")]);
  // Behind the server's back, make one of Bob's rows recognisable.
  await owner((c) => c.query(`UPDATE step_10_test.customers SET name = $2 WHERE org_id = $1 AND customer_id = 1`, [bob.orgId, BOB_MARKER]));
});

describe("the data matrix on the real schema", () => {
  it("finds every business table (and the spreadsheet tables)", async () => {
    const tables = await tenantTables(SCHEMAS);
    expect(tables).toEqual(
      expect.arrayContaining([
        "step_10_test.customers",
        "step_10_test.categories",
        "step_10_test.products",
        "step_10_test.orders",
        "step_10_test.order_items",
        "step_10_test_staging.flat_sales",
        "step_10_test_staging.sales_1nf",
        "step_10_test_staging.order_header_2nf",
        "step_10_test_staging.order_line_2nf",
      ]),
    );
  });

  it("shows company A nothing of company B, and lets A write nothing into B, on every table", async () => {
    expect(await runMatrix(await tenantTables(SCHEMAS), alice.orgId, bob.orgId)).toEqual([]);
  }, 240_000);

  it("and the same the other way round (B against A)", async () => {
    expect(await runMatrix(await tenantTables(SCHEMAS), bob.orgId, alice.orgId)).toEqual([]);
  }, 240_000);

  it("passes the structural checks: forced RLS, no views, no SECURITY DEFINER, no TRUNCATE, no bypass", async () => {
    expect(await structuralFindings(SCHEMAS)).toEqual([]);
  });

  it("passes the same structural checks on the DEDICATED (enterprise) database", async () => {
    expect(await structuralFindings(SCHEMAS, vars.ENTERPRISE_OWNER_URL!)).toEqual([]);
  });

  it("sees nothing at all when no company is set (a query that skipped forTenant)", async () => {
    const counts = await asApp(null, async (c) => (await c.query(`SELECT (SELECT count(*) FROM step_10_test.orders)::int AS orders, (SELECT count(*) FROM step_10_test.customers)::int AS customers`)).rows[0]);
    expect(counts).toEqual({ orders: 0, customers: 0 });
  });

  it("keeps the demo company's rows hidden, except while a company is being seeded", async () => {
    const plain = await asApp(alice.orgId, async (c) => (await c.query(`SELECT count(*)::int AS n FROM step_10_test.orders WHERE org_id = 'stockroom-demo'`)).rows[0].n);
    expect(plain).toBe(0);
    const seeding = await asApp(alice.orgId, async (c) => {
      await c.query("SELECT set_config('app.seeding', 'on', true)");
      return (await c.query(`SELECT count(*)::int AS n FROM step_10_test.orders WHERE org_id = 'stockroom-demo'`)).rows[0].n;
    });
    expect(seeding).toBe(320);
    // ... and even then the demo rows cannot be changed.
    const changed = await asApp(alice.orgId, async (c) => {
      await c.query("SELECT set_config('app.seeding', 'on', true)");
      return (await c.query(`UPDATE step_10_test.orders SET order_date = order_date WHERE org_id = 'stockroom-demo'`)).rowCount;
    });
    expect(changed).toBe(0);
  });

  it("cannot change the schema or empty a table", async () => {
    for (const statement of [
      "TRUNCATE step_10_test.orders",
      "DROP TABLE step_10_test.orders",
      "ALTER TABLE step_10_test.orders DISABLE ROW LEVEL SECURITY",
      "CREATE TABLE step_10_test.sneaky (x int)",
      "CREATE POLICY wide_open ON step_10_test.orders USING (true)",
      "ALTER ROLE stockroom_app BYPASSRLS",
      "SET ROLE neondb_owner",
    ]) {
      await expect(asApp(alice.orgId, (c) => c.query(statement)), statement).rejects.toThrow();
    }
  });
});

describe("the matrix catches planted bugs", () => {
  // Three deliberately broken tables, made by the owner in a scratch schema and removed afterwards.
  const BUGS = "step_10_test_bugs";
  beforeAll(async () => {
    await owner(async (c) => {
      await c.query(`DROP SCHEMA IF EXISTS ${BUGS} CASCADE`);
      await c.query(`CREATE SCHEMA ${BUGS}`);
      await c.query(`GRANT USAGE ON SCHEMA ${BUGS} TO stockroom_app`);
      for (const table of ["no_rls", "open_policy", "open_insert"]) {
        await c.query(`CREATE TABLE ${BUGS}.${table} (org_id text NOT NULL, note text NOT NULL)`);
        await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${BUGS}.${table} TO stockroom_app`);
        await c.query(`INSERT INTO ${BUGS}.${table} VALUES ($1, 'a'), ($2, 'b')`, [alice.orgId, bob.orgId]);
      }
      // Bug 1: a tool with no WHERE clause is safe only because of RLS. This table forgot RLS entirely.
      // Bug 2: a policy that says USING (true).
      await c.query(`ALTER TABLE ${BUGS}.open_policy ENABLE ROW LEVEL SECURITY`);
      await c.query(`ALTER TABLE ${BUGS}.open_policy FORCE ROW LEVEL SECURITY`);
      await c.query(`CREATE POLICY p ON ${BUGS}.open_policy FOR ALL TO stockroom_app USING (true) WITH CHECK (true)`);
      // Bug 3: reads are isolated, but the INSERT policy has WITH CHECK (true), so rows can be written into another company.
      await c.query(`ALTER TABLE ${BUGS}.open_insert ENABLE ROW LEVEL SECURITY`);
      await c.query(`ALTER TABLE ${BUGS}.open_insert FORCE ROW LEVEL SECURITY`);
      await c.query(`CREATE POLICY r ON ${BUGS}.open_insert FOR SELECT TO stockroom_app USING (org_id = current_setting('app.tenant_id', true))`);
      await c.query(`CREATE POLICY i ON ${BUGS}.open_insert FOR INSERT TO stockroom_app WITH CHECK (true)`);
      await c.query(`CREATE POLICY u ON ${BUGS}.open_insert FOR UPDATE TO stockroom_app USING (org_id = current_setting('app.tenant_id', true))`);
      await c.query(`CREATE POLICY d ON ${BUGS}.open_insert FOR DELETE TO stockroom_app USING (org_id = current_setting('app.tenant_id', true))`);
    });
  });
  afterAll(async () => {
    await owner((c) => c.query(`DROP SCHEMA IF EXISTS ${BUGS} CASCADE`));
  });

  it("reports a table with no row-level security", async () => {
    const findings = await runMatrix([`${BUGS}.no_rls`], alice.orgId, bob.orgId);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.join("\n")).toMatch(/visible with no company set|sees \d+ row/);
  });

  it("reports a policy that says USING (true)", async () => {
    const findings = await runMatrix([`${BUGS}.open_policy`], alice.orgId, bob.orgId);
    expect(findings.join("\n")).toMatch(/sees \d+ row\(s\) of another company/);
  });

  it("reports an INSERT policy with WITH CHECK (true)", async () => {
    const findings = await runMatrix([`${BUGS}.open_insert`], alice.orgId, bob.orgId);
    expect(findings).toEqual([`${BUGS}.open_insert: can INSERT rows for another company`]);
  });

  it("reports the structural problems of a view and a SECURITY DEFINER function", async () => {
    await owner(async (c) => {
      await c.query(`CREATE VIEW ${BUGS}.leaky AS SELECT * FROM ${BUGS}.no_rls`);
      await c.query(`CREATE FUNCTION ${BUGS}.everything() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM ${BUGS}.no_rls'`);
    });
    const findings = await structuralFindings([BUGS]);
    expect(findings.join("\n")).toMatch(/a view/);
    expect(findings.join("\n")).toMatch(/SECURITY DEFINER/);
    expect(findings.join("\n")).toMatch(/row-level security is OFF/);
  });
});

describe("the matrix at the tool level", () => {
  const allReadCalls = (c: Connection) => [
    c.callTool("describe_schema"),
    c.callTool("list_customers", { limit: 50 }),
    c.callTool("list_products", { limit: 50 }),
    c.callTool("list_orders", { limit: 50 }),
    c.callTool("get_sales_summary", { by: "customer", months: 24, limit: 50 }),
    c.callTool("answer_business_question", { question: "best_customers", months: 24, limit: 50 }),
    c.callTool("answer_business_question", { question: "repeat_customers", months: 24, limit: 50 }),
    c.callTool("compare_designs", { comparison: "customer_cities" }),
  ];

  it("never shows Bob's recognisable row to Alice, from any tool", async () => {
    for (const reply of await Promise.all(allReadCalls(alice))) {
      expect(JSON.stringify(reply)).not.toContain(BOB_MARKER);
    }
  });

  it("does show it to Bob (so the test above proves something)", async () => {
    const reply = await bob.callTool("list_customers", { limit: 50 });
    expect(JSON.stringify(reply)).toContain(BOB_MARKER);
  });

  it("is safe even if a tool forgets its WHERE clause, because the database filters", async () => {
    const result = await forTenant(config, alice.orgId, {}, async (db) => ({
      orders: (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders`))[0]!.n,
      names: await db.query<{ name: string }>(`SELECT name FROM customers`),
    }));
    expect(result.orders).toBe(320); // not 640 or 960
    expect(JSON.stringify(result.names)).not.toContain(BOB_MARKER);
  });

  it("is not fooled by a query that tries to name another company", async () => {
    const rows = await forTenant(config, alice.orgId, {}, (db) => db.query(`SELECT * FROM customers WHERE org_id = $1`, [bob.orgId]));
    expect(rows).toEqual([]);
  });
});
