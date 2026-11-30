import { env } from "cloudflare:workers";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { newConnection, type Connection } from "./helpers";

const vars = env as unknown as Record<string, string>;

/** Run SQL as the database OWNER: how a test changes or checks data behind the server's back. */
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

const result = (reply: any) => {
  expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
  return reply.result.structuredContent;
};
const failed = (reply: any) => reply.error ?? (reply.result?.isError ? reply.result : null);

let alice: Connection;
beforeAll(async () => {
  alice = await newConnection("alice");
  await alice.callTool("describe_schema"); // first call copies the sample data
});

describe("list_customers and list_products", () => {
  it("find ids by part of a name or by category", async () => {
    const customers = result(await alice.callTool("list_customers", { search: "foods" }));
    expect(customers.customers.map((c: { name: string }) => c.name)).toEqual(["Karachi Foods"]);
    expect(customers.customers[0]).toMatchObject({ customerId: expect.any(Number), city: expect.any(String) });
    const beverages = result(await alice.callTool("list_products", { category: "Beverages", limit: 50 }));
    expect(beverages.products).toHaveLength(4);
    const tea = result(await alice.callTool("list_products", { search: "TEA" }));
    expect(tea.products.length).toBe(2);
  });

  it("treats % and _ in a search as plain text, not wildcards", async () => {
    const none = result(await alice.callTool("list_customers", { search: "%" }));
    expect(none.customers).toEqual([]);
    expect((await alice.callTool("list_customers", { search: "_" })).result.structuredContent.customers).toEqual([]);
  });

  it("limit the number of rows", async () => {
    expect(result(await alice.callTool("list_customers", { limit: 5 })).customers).toHaveLength(5);
    expect(failed(await alice.callTool("list_customers", { limit: 500 }))).toBeTruthy();
  });
});

describe("list_orders", () => {
  it("pages through every order, newest first, with no gaps and no repeats", async () => {
    const seen: number[] = [];
    const dates: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = result(await alice.callTool("list_orders", { limit: 50, cursor }));
      pages += 1;
      for (const order of page.orders) {
        seen.push(order.orderId);
        dates.push(order.orderDate);
      }
      cursor = page.nextCursor;
    } while (cursor && pages < 10);
    expect(pages).toBe(7); // 320 orders, 50 per page
    expect(seen).toHaveLength(320);
    expect(new Set(seen).size).toBe(320);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it("filters by date range, customer and product", async () => {
    const march = result(await alice.callTool("list_orders", { from: "2026-03-01", to: "2026-03-31", limit: 50 }));
    expect(march.orders.length).toBeGreaterThan(0);
    for (const order of march.orders) expect(order.orderDate.startsWith("2026-03")).toBe(true);

    const first = result(await alice.callTool("list_orders", { limit: 1 })).orders[0];
    const byCustomer = result(await alice.callTool("list_orders", { customerId: first.customerId, limit: 50 }));
    for (const order of byCustomer.orders) expect(order.customerId).toBe(first.customerId);

    const [item] = await sql(`SELECT product_id FROM step_10_test.order_items WHERE org_id = $1 AND order_id = $2 LIMIT 1`, [alice.orgId, first.orderId]);
    const byProduct = result(await alice.callTool("list_orders", { productId: item.product_id, limit: 50 }));
    expect(byProduct.orders.map((o: { orderId: number }) => o.orderId)).toContain(first.orderId);
    const expected = await sql(`SELECT count(DISTINCT order_id)::int AS n FROM step_10_test.order_items WHERE org_id = $1 AND product_id = $2`, [alice.orgId, item.product_id]);
    expect(byProduct.orders.length).toBe(Math.min(50, expected[0].n));
  });

  it("totals each order correctly", async () => {
    const order = result(await alice.callTool("list_orders", { limit: 1 })).orders[0];
    const [row] = await sql(`SELECT round(sum(quantity * unit_price), 2)::float8 AS total, count(*)::int AS items FROM step_10_test.order_items WHERE org_id = $1 AND order_id = $2`, [alice.orgId, order.orderId]);
    expect(order.total).toBe(row.total);
    expect(order.items).toBe(row.items);
  });

  it("refuses a made-up cursor, a bad date and a bad limit, with a message that says what to do", async () => {
    const cursor = await alice.callTool("list_orders", { cursor: "not-a-cursor" });
    expect(cursor.result.isError).toBe(true);
    expect(cursor.result.content[0].text).toContain("without a cursor");
    for (const args of [{ from: "yesterday" }, { to: "2026-13-45x" }, { limit: 0 }, { limit: 51 }, { customerId: -1 }]) {
      expect(failed(await alice.callTool("list_orders", args)), JSON.stringify(args)).toBeTruthy();
    }
  });
});

describe("get_sales_summary", () => {
  it("totals by month, product and customer, and reports the revenue of the whole period", async () => {
    const [{ total }] = await sql(
      `SELECT round(sum(i.quantity * i.unit_price), 2)::float8 AS total FROM step_10_test.orders o JOIN step_10_test.order_items i USING (org_id, order_id)
       WHERE o.org_id = $1 AND o.order_date > (SELECT max(order_date) FROM step_10_test.orders WHERE org_id = $1) - interval '12 months'`,
      [alice.orgId],
    );
    for (const by of ["month", "product", "customer"]) {
      const summary = result(await alice.callTool("get_sales_summary", { by }));
      expect(summary.by).toBe(by);
      expect(summary.rows.length).toBeGreaterThan(0);
      expect(summary.totalRevenue).toBe(total);
    }
    const monthly = result(await alice.callTool("get_sales_summary", { by: "month", limit: 50 }));
    const sum = monthly.rows.reduce((s: number, r: { revenue: number }) => s + r.revenue, 0);
    expect(sum).toBeCloseTo(total, 1);
    // A "top 3" shows only 3 rows, but the total still covers everything.
    const top = result(await alice.callTool("get_sales_summary", { by: "product", limit: 3 }));
    expect(top.rows).toHaveLength(3);
    expect(top.totalRevenue).toBe(total);
  });
});

describe("create_order", () => {
  it("records an order and its lines in one go, copying the current price", async () => {
    const [product] = result(await alice.callTool("list_products", { search: "Black Tea" })).products;
    const [customer] = result(await alice.callTool("list_customers", { search: "Indus" })).customers;
    const created = result(
      await alice.callTool("create_order", { customerId: customer.customerId, items: [{ productId: product.productId, quantity: 3 }], orderDate: "2026-11-30" }),
    );
    expect(created.orderId).toBe(321);
    expect(created.customer).toBe("Indus Mart");
    expect(created.lines).toHaveLength(1);
    expect(created.lines[0]).toMatchObject({ lineNo: 1, productId: product.productId, quantity: 3, unitPrice: product.price });
    expect(created.total).toBeCloseTo(product.price * 3, 2);

    // It is really in the database, and shows up as the newest order.
    const rows = await sql(`SELECT quantity, unit_price::float8 AS price FROM step_10_test.order_items WHERE org_id = $1 AND order_id = 321`, [alice.orgId]);
    expect(rows).toEqual([{ quantity: 3, price: product.price }]);
    const newest = result(await alice.callTool("list_orders", { limit: 1 })).orders[0];
    expect(newest.orderId).toBe(321);

    // Raising the list price later does not change what this customer paid (the copy kept on purpose).
    await sql(`UPDATE step_10_test.products SET list_price = list_price + 100 WHERE org_id = $1 AND product_id = $2`, [alice.orgId, product.productId]);
    const [after] = await sql(`SELECT unit_price::float8 AS price FROM step_10_test.order_items WHERE org_id = $1 AND order_id = 321`, [alice.orgId]);
    expect(after.price).toBe(product.price);
  });

  it("is all or nothing: one bad line means no order at all", async () => {
    const [{ before }] = await sql(`SELECT count(*)::int AS before FROM step_10_test.orders WHERE org_id = $1`, [alice.orgId]);
    const reply = await alice.callTool("create_order", { customerId: 1, items: [{ productId: 1, quantity: 1 }, { productId: 99999, quantity: 1 }] });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("list_products");
    const [{ after }] = await sql(`SELECT count(*)::int AS after FROM step_10_test.orders WHERE org_id = $1`, [alice.orgId]);
    expect(after).toBe(before);
    const [{ lines }] = await sql(`SELECT count(*)::int AS lines FROM step_10_test.order_items WHERE org_id = $1 AND order_id > 321`, [alice.orgId]);
    expect(lines).toBe(0);
  });

  it("refuses bad input with a clear message", async () => {
    const unknown = await alice.callTool("create_order", { customerId: 99999, items: [{ productId: 1, quantity: 1 }] });
    expect(unknown.result.isError).toBe(true);
    expect(unknown.result.content[0].text).toContain("list_customers");
    const notADay = await alice.callTool("create_order", { customerId: 1, items: [{ productId: 1, quantity: 1 }], orderDate: "2026-02-31" });
    expect(notADay.result.isError).toBe(true);
    expect(notADay.result.content[0].text).toContain("not a real date");
    for (const args of [
      { customerId: 1, items: [] },
      { customerId: 1, items: Array.from({ length: 21 }, (_, i) => ({ productId: i + 1, quantity: 1 })) },
      { customerId: 1, items: [{ productId: 1, quantity: 1 }, { productId: 1, quantity: 2 }] },
      { customerId: 1, items: [{ productId: 1, quantity: 0 }] },
      { customerId: 1, items: [{ productId: 1, quantity: 1001 }] },
      { customerId: 1.5, items: [{ productId: 1, quantity: 1 }] },
      { customerId: 1, items: [{ productId: 1, quantity: 1 }], orderDate: "30/11/2026" },
      { items: [{ productId: 1, quantity: 1 }] },
    ]) {
      expect(failed(await alice.callTool("create_order", args)), JSON.stringify(args).slice(0, 80)).toBeTruthy();
    }
  });

  it("gives two orders created at the same time two different numbers", async () => {
    const [a, b] = await Promise.all([
      alice.callTool("create_order", { customerId: 2, items: [{ productId: 2, quantity: 1 }], orderDate: "2026-11-30" }),
      alice.callTool("create_order", { customerId: 3, items: [{ productId: 3, quantity: 2 }], orderDate: "2026-11-30" }),
    ]);
    const ids = [result(a).orderId, result(b).orderId];
    expect(new Set(ids).size).toBe(2);
  });

  it("writes only into the caller's own company, and answers 'not found' the same for another company's ids", async () => {
    const bob = await newConnection("bob");
    await bob.callTool("describe_schema");
    // A customer that exists ONLY in Alice's company.
    await sql(`INSERT INTO step_10_test.customers (org_id, customer_id, name, email, city) VALUES ($1, 777, 'Alice Only Ltd', 'only@alice.example', 'Karachi')`, [alice.orgId]);
    const missing = await bob.callTool("create_order", { customerId: 888, items: [{ productId: 1, quantity: 1 }] });
    const other = await bob.callTool("create_order", { customerId: 777, items: [{ productId: 1, quantity: 1 }] });
    // The model cannot tell "does not exist" from "belongs to someone else".
    expect(other.result.content[0].text.replace("777", "N")).toBe(missing.result.content[0].text.replace("888", "N"));
    expect(JSON.stringify(other)).not.toContain("Alice Only");
    // Bob's own order lands in Bob's company.
    const created = result(await bob.callTool("create_order", { customerId: 1, items: [{ productId: 1, quantity: 1 }] }));
    const rows = await sql(`SELECT org_id FROM step_10_test.orders WHERE order_id = $1 AND org_id IN ($2, $3) ORDER BY org_id`, [created.orderId, alice.orgId, bob.orgId]);
    expect(rows.map((r) => r.org_id)).toContain(bob.orgId);
  });

  it("never touches the demo company's data", async () => {
    const [{ n }] = await sql(`SELECT count(*)::int AS n FROM step_10_test.orders WHERE org_id = 'stockroom-demo'`);
    expect(n).toBe(320);
  });
});
