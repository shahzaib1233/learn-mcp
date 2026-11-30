import { env } from "cloudflare:workers";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { QUESTION_NAMES } from "../src/sales";
import { newConnection, type Connection } from "./helpers";

// These tests talk to the real Neon database, in the TEST schema (step_12_test).
const vars = env as unknown as Record<string, string>;
const config = { connectionString: vars.APP_DATABASE_URL!, schema: "step_12_test" };

/** Run SQL as the database OWNER (this is how a test changes data behind the server's back). */
async function sql(text: string, params: unknown[] = []) {
  const client = new pg.Client({ connectionString: vars.OWNER_DATABASE_URL });
  client.on("error", () => {});
  await client.connect();
  try {
    return (await client.query(text, params)).rows;
  } finally {
    await client.end();
  }
}

let alice: Connection;
beforeAll(async () => {
  alice = await newConnection("alice");
});

const structured = (reply: any) => {
  expect(reply.result.isError, JSON.stringify(reply.result)).toBeFalsy();
  return reply.result.structuredContent;
};

describe("tools", () => {
  it("offers the sales tools and the admin member list", async () => {
    const { tools } = (await alice.rpc("tools/list")).body.result;
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "get_company_playbook",
      "get_company_settings",
      "get_import_status",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_customers",
      "list_my_companies",
      "list_orders",
      "list_products",
      "open_order_form",
      "remove_member",
      "search_sales_policy",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "view_draft",
    ]);
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(60);
      expect(tool.outputSchema).toBeDefined();
      expect(tool.annotations.openWorldHint).toBe(false);
      // Only these tools write.
      const writes = ["create_order", "update_company_settings", "invite_member", "remove_member", "add_policy_document", "update_company_playbook", "add_to_draft", "clear_draft", "submit_draft", "bulk_import_orders"];
      expect(tool.annotations.readOnlyHint, tool.name).toBe(!writes.includes(tool.name));
    }
  });

  it("describes the schema: five tables, their keys, and the rows in the caller's company", async () => {
    const result = structured(await alice.callTool("describe_schema"));
    expect(result.tables.map((t: { name: string }) => t.name)).toEqual(["categories", "customers", "products", "orders", "order_items"]);
    const byName = Object.fromEntries(result.tables.map((t: { name: string }) => [t.name, t]));
    expect(byName.customers.rowsInYourCompany).toBe(25);
    expect(byName.products.rowsInYourCompany).toBe(24);
    expect(byName.orders.rowsInYourCompany).toBe(320);
    expect(byName.order_items.rowsInYourCompany).toBe(635);
    expect(byName.order_items.columns.map((c: { name: string }) => c.name)).toContain("unit_price");
    // Every foreign key includes org_id, so a row cannot point at another company's row.
    const foreignKeys = byName.order_items.constraints.filter((c: string) => c.startsWith("FOREIGN KEY"));
    expect(foreignKeys.length).toBe(2);
    for (const key of foreignKeys) expect(key).toContain("(org_id,");
    expect(result.stagingTables).toEqual(expect.arrayContaining(["flat_sales", "sales_1nf", "order_header_2nf", "order_line_2nf"]));
  });

  it("answers every one of the ten named questions with rows and columns", async () => {
    expect(QUESTION_NAMES).toHaveLength(10);
    for (const question of QUESTION_NAMES) {
      const result = structured(await alice.callTool("answer_business_question", { question }));
      expect(result.question).toBe(question);
      expect(result.rows.length, question).toBeGreaterThan(0);
      expect(result.columns.length, question).toBeGreaterThan(0);
      expect(result.rows.length).toBeLessThanOrEqual(10);
    }
  }, 240_000);

  it("gives plausible answers", async () => {
    const monthly = structured(await alice.callTool("answer_business_question", { question: "monthly_revenue", months: 12, limit: 50 }));
    expect(monthly.rows.length).toBe(12);
    const total = monthly.rows.reduce((sum: number, r: { revenue: number }) => sum + r.revenue, 0);
    expect(total).toBeGreaterThan(5000);
    expect(monthly.rows.map((r: { month: string }) => r.month)).toEqual([...monthly.rows.map((r: { month: string }) => r.month)].sort());

    const top = structured(await alice.callTool("answer_business_question", { question: "top_products", limit: 3 }));
    expect(top.rows).toHaveLength(3);
    expect(top.rows[0].revenue).toBeGreaterThanOrEqual(top.rows[1].revenue);
    expect(top.rows[1].revenue).toBeGreaterThanOrEqual(top.rows[2].revenue);

    const repeat = structured(await alice.callTool("answer_business_question", { question: "repeat_customers", limit: 50 }));
    for (const row of repeat.rows) expect(row.orders).toBeGreaterThan(1);

    const narrow = structured(await alice.callTool("answer_business_question", { question: "orders_per_month", months: 1 }));
    expect(narrow.rows.length).toBeLessThanOrEqual(2);
  });

  it("rejects questions outside the list, bad numbers and SQL", async () => {
    for (const args of [
      { question: "drop_everything" },
      { question: "top_products", limit: 500 },
      { question: "top_products", limit: 0 },
      { question: "top_products", months: 99 },
      { question: "top_products", months: 1.5 },
      {},
    ]) {
      const reply = await alice.callTool("answer_business_question", args);
      expect(reply.error ?? (reply.result?.isError ? reply.result : null), JSON.stringify(args)).toBeTruthy();
    }
    // Extra fields (such as an attempt to pass SQL) are not part of the schema and never reach a query.
    const sneaky = await alice.callTool("answer_business_question", { question: "top_products", sql: "DROP TABLE customers" });
    expect((await alice.callTool("describe_schema")).result.structuredContent.tables[1].rowsInYourCompany).toBe(25);
    expect(sneaky.result?.isError).toBeFalsy();
  });

  it("shows what is wrong with the spreadsheet", async () => {
    const cities = structured(await alice.callTool("compare_designs", { comparison: "customer_cities" }));
    expect(cities.flat.rows).toHaveLength(3);
    expect(cities.normalized.rows).toHaveLength(3);
    for (const row of cities.flat.rows) expect(row.cities_in_spreadsheet).toHaveLength(2);
    expect(cities.anomaly).toContain("UPDATE ANOMALY");

    const prices = structured(await alice.callTool("compare_designs", { comparison: "product_prices" }));
    expect(prices.flat.rows.length).toBeGreaterThan(0);
    for (const row of prices.flat.rows) expect(row.prices_in_spreadsheet.length).toBeGreaterThan(1);
    expect(prices.normalized.rows.length).toBe(prices.flat.rows.length);

    const revenue = structured(await alice.callTool("compare_designs", { comparison: "total_revenue" }));
    expect(revenue.flat.rows[0].rows_with_several_products_in_one_cell).toBe(3);
    expect(revenue.normalized.rows[0].revenue).toBeGreaterThan(revenue.flat.rows[0].revenue_from_usable_rows);
    expect(revenue.anomaly).toContain("FIRST NORMAL FORM");
  });
});

describe("the migrations", () => {
  it("leave consistent data: every order line belongs to an order and a product", async () => {
    const [{ orphans }] = await sql(
      `SELECT count(*)::int AS orphans FROM step_12_test.order_items i
       LEFT JOIN step_12_test.orders o USING (org_id, order_id)
       LEFT JOIN step_12_test.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
       WHERE o.order_id IS NULL OR p.product_id IS NULL`,
    );
    expect(orphans).toBe(0);
  });

  it("enforce the rules with constraints", async () => {
    const attempts = [
      `INSERT INTO step_12_test.customers (org_id, customer_id, name, email, city) VALUES ('t', 1, 'A', 'not-an-email', 'X')`,
      `INSERT INTO step_12_test.products (org_id, product_id, category_id, name, list_price) VALUES ('t', 1, 1, 'P', 1)`,
      `INSERT INTO step_12_test.orders (org_id, order_id, customer_id, order_date) VALUES ('t', 1, 99, now())`,
      `INSERT INTO step_12_test.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ('stockroom-demo', 1, 1, 1, 0, 1)`,
      `INSERT INTO step_12_test.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ('stockroom-demo', 1, 99, 1, 1, -5)`,
    ];
    for (const attempt of attempts) await expect(sql(attempt), attempt).rejects.toThrow();
  });

  it("split the legacy rows with several products in one cell (first normal form)", async () => {
    const [{ many }] = await sql(`SELECT count(*)::int AS many FROM step_12_test_staging.flat_sales WHERE org_id = 'stockroom-demo' AND product_name LIKE '%; %'`);
    expect(many).toBe(3);
    const [{ remaining }] = await sql(`SELECT count(*)::int AS remaining FROM step_12_test_staging.sales_1nf WHERE product_name LIKE '%;%'`);
    expect(remaining).toBe(0);
  });

  it("keep the price paid on each sale when the list price changed (a copy on purpose)", async () => {
    const rows = await sql(
      `SELECT p.name, p.list_price::float8 AS price_today, min(i.unit_price)::float8 AS lowest, max(i.unit_price)::float8 AS highest
       FROM step_12_test.products p JOIN step_12_test.order_items i USING (org_id, product_id)
       WHERE p.org_id = 'stockroom-demo' GROUP BY p.name, p.list_price HAVING min(i.unit_price) <> max(i.unit_price)`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.price_today).toBe(row.highest);
  });
});

describe("tenant isolation", () => {
  it("gives each company its own copy of the sample data, once", async () => {
    const bob = await newConnection("bob");
    // The model often sends several calls at once; two first calls must not copy twice.
    await Promise.all([bob.callTool("describe_schema"), bob.callTool("describe_schema"), bob.callTool("describe_schema")]);
    const [{ customers }] = await sql(`SELECT count(*)::int AS customers FROM step_12_test.customers WHERE org_id = $1`, [bob.orgId]);
    const [{ items }] = await sql(`SELECT count(*)::int AS items FROM step_12_test.order_items WHERE org_id = $1`, [bob.orgId]);
    expect(customers).toBe(25);
    expect(items).toBe(635);
  });

  it("never mixes one company's numbers into another's", async () => {
    const carol = await newConnection("carol");
    const dave = await newConnection("dave");
    const total = async (c: Connection) =>
      structured(await c.callTool("answer_business_question", { question: "monthly_revenue", months: 24, limit: 50 })).rows.reduce(
        (sum: number, r: { revenue: number }) => sum + r.revenue,
        0,
      );
    const before = await total(dave);
    expect(await total(carol)).toBeCloseTo(before, 2);

    // Behind the server's back, make every one of Carol's order lines 100 times bigger.
    await sql(`UPDATE step_12_test.order_items SET quantity = quantity * 100 WHERE org_id = $1`, [carol.orgId]);
    expect(await total(carol)).toBeGreaterThan(before * 50);
    // Dave, and the demo company, still see the original numbers.
    expect(await total(dave)).toBeCloseTo(before, 2);
    const [{ demo }] = await sql(
      `SELECT sum(quantity * unit_price)::float8 AS demo FROM step_12_test.order_items WHERE org_id = 'stockroom-demo'`,
    );
    expect(demo).toBeCloseTo(before, 0);
  });

  it("keeps the spreadsheet comparison and the schema counts per company", async () => {
    const erin = await newConnection("erin");
    const frank = await newConnection("frank");
    // Erin's first call copies the sample data; then, behind the server's back, her order lines are removed.
    await erin.callTool("describe_schema");
    await sql(`DELETE FROM step_12_test.order_items WHERE org_id = $1`, [erin.orgId]);
    const erins = structured(await erin.callTool("describe_schema"));
    const franks = structured(await frank.callTool("describe_schema"));
    expect(erins.tables.find((t: { name: string }) => t.name === "order_items").rowsInYourCompany).toBe(0);
    expect(franks.tables.find((t: { name: string }) => t.name === "order_items").rowsInYourCompany).toBe(635);
  });

  it("takes the company only from the sign-in: no tool input names one", async () => {
    const { tools } = (await alice.rpc("tools/list")).body.result;
    for (const tool of tools) {
      for (const name of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(name.toLowerCase(), `${tool.name}.${name}`).not.toMatch(/org|company|tenant|user|owner|account|schema|table|sql/);
      }
    }
  });
});

describe("the database connection (forTenant)", () => {
  it("is read-only for read tools, and writes for write tools", async () => {
    await expect(
      forTenant(config, alice.orgId, {}, (db) =>
        db.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 999, 'X', 'x@x.example', 'Y')`, [alice.orgId]),
      ),
    ).rejects.toThrow(/read-only/i);
    await forTenant(config, alice.orgId, { write: true }, async (db) => {
      await db.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 998, 'Temp', 'temp@x.example', 'Y')`, [alice.orgId]);
      throw new Error("roll back");
    }).catch(() => {});
    // The failed write transaction left nothing behind.
    const rows = await sql(`SELECT 1 FROM step_12_test.customers WHERE org_id = $1 AND customer_id = 998`, [alice.orgId]);
    expect(rows).toHaveLength(0);
  });

  it("sets the company and the schema for the transaction only", async () => {
    const seen = await forTenant(config, alice.orgId, {}, (db) =>
      db.query<{ tenant: string; path: string }>(`SELECT current_setting('app.tenant_id') AS tenant, current_setting('search_path') AS path`),
    );
    expect(seen[0]).toEqual({ tenant: alice.orgId, path: "step_12_test, step_12_test_staging, extensions" });
  });

  it("refuses an unsafe schema name or company id", async () => {
    await expect(forTenant({ ...config, schema: "x; DROP SCHEMA public" }, alice.orgId, {}, async () => 1)).rejects.toThrow();
    await expect(forTenant(config, "a'; DROP TABLE customers; --", {}, async () => 1)).rejects.toThrow();
  });

  it("keeps connection details out of what the model sees", async () => {
    const reply = await alice.rpc("tools/call", { name: "answer_business_question", arguments: { question: "top_products" } });
    expect(JSON.stringify(reply.body)).not.toMatch(/postgres|neon.tech|password|sslmode|stockroom_app/i);
  });
});
