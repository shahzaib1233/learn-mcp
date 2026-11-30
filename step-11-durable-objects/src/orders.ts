import { z } from "zod";
import { UserError, type Db } from "./db";
import { answerQuestion } from "./sales";

// ---------------------------------------------------------------------------
// The production data tools: look things up, page through orders, summarize, and record a new order.
// All SQL here is fixed and parameterized. The company is $1 in every query and comes from the verified
// sign-in; row-level security (db/migrations/0005) enforces it again inside the database.
// ---------------------------------------------------------------------------

// --- lookups: the model needs ids before it can list or create orders -----------------------------

export const listCustomersInput = z.object({
  search: z.string().trim().min(1).max(50).optional().describe("Part of the customer name to look for, e.g. 'foods'"),
  limit: z.number().int().min(1).max(50).default(20).describe("Most customers to return (1 to 50)"),
});
export const customerRow = z.object({ customerId: z.number(), name: z.string(), email: z.string(), city: z.string() });
export const listCustomersOutput = z.object({ customers: z.array(customerRow) });

/** Escape % and _ so a search for "50%" matches the text, not "anything". */
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function listCustomers(db: Db, orgId: string, input: z.infer<typeof listCustomersInput>) {
  const rows = await db.query<{ customer_id: number; name: string; email: string; city: string }>(
    `SELECT customer_id, name, email, city FROM customers
     WHERE org_id = $1 AND ($2::text IS NULL OR name ILIKE $2)
     ORDER BY name LIMIT $3`,
    [orgId, input.search ? likePattern(input.search) : null, input.limit],
  );
  return { customers: rows.map((r) => ({ customerId: r.customer_id, name: r.name, email: r.email, city: r.city })) };
}

export const listProductsInput = z.object({
  search: z.string().trim().min(1).max(50).optional().describe("Part of the product name to look for, e.g. 'tea'"),
  category: z.string().trim().min(1).max(50).optional().describe("Exact category name, e.g. 'Beverages'"),
  limit: z.number().int().min(1).max(50).default(20).describe("Most products to return (1 to 50)"),
});
export const productRow = z.object({ productId: z.number(), name: z.string(), category: z.string(), price: z.number() });
export const listProductsOutput = z.object({ products: z.array(productRow) });

export async function listProducts(db: Db, orgId: string, input: z.infer<typeof listProductsInput>) {
  const rows = await db.query<{ product_id: number; name: string; category: string; price: number }>(
    `SELECT p.product_id, p.name, c.name AS category, p.list_price::float8 AS price
     FROM products p JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND ($2::text IS NULL OR p.name ILIKE $2) AND ($3::text IS NULL OR c.name = $3)
     ORDER BY p.name LIMIT $4`,
    [orgId, input.search ? likePattern(input.search) : null, input.category ?? null, input.limit],
  );
  return { products: rows.map((r) => ({ productId: r.product_id, name: r.name, category: r.category, price: r.price })) };
}

// --- list_orders: filters and cursor pagination ----------------------------------------------------

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-03-31").describe("A date as YYYY-MM-DD");

export const listOrdersInput = z.object({
  from: isoDate.optional().describe("Only orders on or after this date"),
  to: isoDate.optional().describe("Only orders on or before this date"),
  customerId: z.number().int().positive().optional().describe("Only this customer's orders (from list_customers)"),
  productId: z.number().int().positive().optional().describe("Only orders containing this product (from list_products)"),
  limit: z.number().int().min(1).max(50).default(20).describe("Orders per page (1 to 50)"),
  cursor: z.string().max(200).optional().describe("The nextCursor from the previous page, to get the next page"),
});

export const orderSummary = z.object({
  orderId: z.number(),
  orderDate: z.string(),
  customerId: z.number(),
  customer: z.string(),
  items: z.number(),
  total: z.number(),
});
export const listOrdersOutput = z.object({ orders: z.array(orderSummary), nextCursor: z.string().optional() });

// The cursor is just a position in the sort order (newest first): the date and id of the last order seen.
// It carries no authority: the company filter and row-level security still apply on the next page.
const cursorSchema = z.object({ d: isoDate, id: z.number().int() });
const encodeCursor = (d: string, id: number) => btoa(JSON.stringify({ d, id })).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
function decodeCursor(cursor: string): { d: string; id: number } {
  try {
    const json = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
    return cursorSchema.parse(JSON.parse(json));
  } catch {
    throw new UserError("That cursor is not valid. Call list_orders again without a cursor to start from the first page.");
  }
}

export async function listOrders(db: Db, orgId: string, input: z.infer<typeof listOrdersInput>) {
  const after = input.cursor ? decodeCursor(input.cursor) : undefined;
  const rows = await db.query<{ order_id: number; order_date: string; customer_id: number; customer: string; items: number; total: number }>(
    `SELECT o.order_id, o.order_date::text AS order_date, o.customer_id, c.name AS customer,
            count(*)::int AS items, round(sum(i.quantity * i.unit_price), 2)::float8 AS total
     FROM orders o
     JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE o.org_id = $1
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)
       AND ($4::int IS NULL OR o.customer_id = $4::int)
       AND ($5::int IS NULL OR EXISTS (
             SELECT 1 FROM order_items x WHERE x.org_id = o.org_id AND x.order_id = o.order_id AND x.product_id = $5::int))
       AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::int))
     GROUP BY o.order_id, o.order_date, o.customer_id, c.name
     ORDER BY o.order_date DESC, o.order_id DESC
     LIMIT $8`,
    [orgId, input.from ?? null, input.to ?? null, input.customerId ?? null, input.productId ?? null, after?.d ?? null, after?.id ?? null, input.limit + 1],
  );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    orders: page.map((r) => ({
      orderId: r.order_id,
      orderDate: r.order_date,
      customerId: r.customer_id,
      customer: r.customer,
      items: r.items,
      total: r.total,
    })),
    nextCursor: rows.length > input.limit && last ? encodeCursor(last.order_date, last.order_id) : undefined,
  };
}

// --- get_sales_summary -------------------------------------------------------------------------------

export const summaryInput = z.object({
  by: z.enum(["month", "product", "customer"]).describe("What to total sales by"),
  months: z.number().int().min(1).max(24).default(12).describe("Look back this many months from the last order (1 to 24)"),
  limit: z.number().int().min(1).max(50).default(12).describe("Most rows to return (1 to 50)"),
});
export const summaryOutput = z.object({
  by: z.enum(["month", "product", "customer"]),
  months: z.number(),
  columns: z.array(z.string()),
  rows: z.array(z.record(z.string(), z.unknown())),
  totalRevenue: z.number().describe("Revenue of ALL orders in the period, not only the rows shown"),
});

const SUMMARY_QUESTION = { month: "monthly_revenue", product: "top_products", customer: "best_customers" } as const;

export async function salesSummary(db: Db, orgId: string, input: z.infer<typeof summaryInput>) {
  const answer = await answerQuestion(db, orgId, { question: SUMMARY_QUESTION[input.by], months: input.months, limit: input.limit });
  const [{ total }] = await db.query<{ total: number }>(
    `SELECT coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
     FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE o.org_id = $1
       AND o.order_date > (SELECT max(order_date) FROM orders WHERE org_id = $1) - make_interval(months => $2::int)`,
    [orgId, input.months],
  );
  return { by: input.by, months: input.months, columns: answer.columns, rows: answer.rows, totalRevenue: total };
}

// --- create_order: validated, in one transaction -------------------------------------------------------

export const createOrderInput = z.object({
  customerId: z.number().int().positive().describe("The customer placing the order (find it with list_customers)"),
  items: z
    .array(
      z.object({
        productId: z.number().int().positive().describe("The product (find it with list_products)"),
        quantity: z.number().int().min(1).max(1000).describe("How many (1 to 1000)"),
      }),
    )
    .min(1)
    .max(20)
    .refine((items) => new Set(items.map((i) => i.productId)).size === items.length, "List each product only once and add up its quantity.")
    .describe("The order lines (1 to 20), one per product"),
  orderDate: isoDate.optional().describe("The order date; defaults to today"),
});

export const createOrderOutput = z.object({
  orderId: z.number(),
  orderDate: z.string(),
  customer: z.string(),
  lines: z.array(z.object({ lineNo: z.number(), productId: z.number(), product: z.string(), quantity: z.number(), unitPrice: z.number(), lineTotal: z.number() })),
  total: z.number(),
  replayed: z.boolean().optional().describe("true when this request had already created the order, and no second one was made"),
});

/**
 * Create an order. `requestId` (used by submit_draft, never from tool input) makes the call safe to repeat: if an order for
 * this company already has that request id, it is returned as it is and no second order is made.
 */
export async function createOrder(db: Db, orgId: string, input: z.infer<typeof createOrderInput>, options: { requestId?: string } = {}) {
  // One order at a time per company, so two orders created together cannot get the same number.
  // The lock lasts until the transaction ends.
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`order:${orgId}`]);

  if (options.requestId) {
    const [done] = await db.query<{ order_id: number; order_date: string; customer: string }>(
      `SELECT o.order_id, o.order_date::text AS order_date, c.name AS customer FROM orders o
       JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
       WHERE o.org_id = $1 AND o.request_id = $2`,
      [orgId, options.requestId],
    );
    if (done) {
      const items = await db.query<{ line_no: number; product_id: number; product: string; quantity: number; unit_price: number }>(
        `SELECT i.line_no, i.product_id, p.name AS product, i.quantity, i.unit_price::float8 AS unit_price FROM order_items i
         JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id WHERE i.org_id = $1 AND i.order_id = $2 ORDER BY i.line_no`,
        [orgId, done.order_id],
      );
      const lines = items.map((l) => ({ lineNo: l.line_no, productId: l.product_id, product: l.product, quantity: l.quantity, unitPrice: l.unit_price, lineTotal: Math.round(l.unit_price * l.quantity * 100) / 100 }));
      return { orderId: done.order_id, orderDate: done.order_date, customer: done.customer, lines, total: Math.round(lines.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100, replayed: true };
    }
  }

  const [customer] = await db.query<{ name: string }>(`SELECT name FROM customers WHERE org_id = $1 AND customer_id = $2`, [orgId, input.customerId]);
  // The same message whether the customer does not exist or belongs to another company: the model
  // learns nothing about other companies' ids.
  if (!customer) throw new UserError(`There is no customer ${input.customerId}. Call list_customers to find the right customerId.`);

  const products = await db.query<{ product_id: number; name: string; list_price: number }>(
    `SELECT product_id, name, list_price::float8 AS list_price FROM products WHERE org_id = $1 AND product_id = ANY($2::int[])`,
    [orgId, input.items.map((i) => i.productId)],
  );
  const byId = new Map(products.map((p) => [p.product_id, p]));
  const missing = input.items.filter((i) => !byId.has(i.productId)).map((i) => i.productId);
  if (missing.length) throw new UserError(`There is no product ${missing.join(", ")}. Call list_products to find the right productId.`);

  const orderDate = input.orderDate ?? new Date().toISOString().slice(0, 10);
  // A date like 2026-02-31 matches the pattern but is not a day on the calendar (and Postgres would
  // abort the whole transaction on it), so check it here first.
  const parsed = new Date(`${orderDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== orderDate) {
    throw new UserError(`${orderDate} is not a real date. Use YYYY-MM-DD.`);
  }
  const [{ next }] = await db.query<{ next: number }>(`SELECT coalesce(max(order_id), 0) + 1 AS next FROM orders WHERE org_id = $1`, [orgId]);

  await db.query(`INSERT INTO orders (org_id, order_id, customer_id, order_date, request_id) VALUES ($1, $2, $3, $4::date, $5)`, [orgId, next, input.customerId, orderDate, options.requestId ?? null]);
  const lines = [];
  for (const [index, item] of input.items.entries()) {
    const product = byId.get(item.productId)!;
    // The current list price is COPIED into the line: the price paid stays fixed when the list price changes.
    await db.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5, $6)`,
      [orgId, next, index + 1, item.productId, item.quantity, product.list_price],
    );
    lines.push({
      lineNo: index + 1,
      productId: item.productId,
      product: product.name,
      quantity: item.quantity,
      unitPrice: product.list_price,
      lineTotal: Math.round(product.list_price * item.quantity * 100) / 100,
    });
  }
  const total = Math.round(lines.reduce((sum, l) => sum + l.lineTotal, 0) * 100) / 100;
  return { orderId: next, orderDate, customer: customer.name, lines, total };
}
