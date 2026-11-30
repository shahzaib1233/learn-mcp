import { z } from "zod";
import type { Db } from "./db";

// ---------------------------------------------------------------------------
// The business questions the model can ask. Each one is a FIXED query written and reviewed
// here. The model only picks a name and fills in small, validated numbers, so it can never
// run SQL of its own. Every query starts from "WHERE org_id = $1": the company comes from the
// verified sign-in, never from the model.
//
// "Recent" questions look back from the date of the company's LAST order, not from today,
// so the answers do not change as the calendar moves.
// ---------------------------------------------------------------------------

export const QUESTION_NAMES = [
  "monthly_revenue",
  "orders_per_month",
  "average_order_value",
  "top_products",
  "slowest_products",
  "revenue_by_category",
  "best_customers",
  "revenue_by_city",
  "new_customers_per_month",
  "repeat_customers",
] as const;
export type QuestionName = (typeof QUESTION_NAMES)[number];

// The date the "last N months" window ends on: the company's most recent order.
const WINDOW = `o.order_date > (SELECT max(order_date) FROM orders WHERE org_id = $1) - make_interval(months => $2::int)`;
const LINE_REVENUE = `i.quantity * i.unit_price`;

interface Question {
  title: string;
  /** Parameters: $1 company, $2 months, $3 limit. */
  sql: string;
}

const QUESTIONS: Record<QuestionName, Question> = {
  monthly_revenue: {
    title: "Revenue and number of orders per month",
    sql: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                 round(sum(${LINE_REVENUE}), 2)::float8 AS revenue,
                 count(DISTINCT o.order_id)::int AS orders
          FROM orders o JOIN order_items i USING (org_id, order_id)
          WHERE o.org_id = $1 AND ${WINDOW}
          GROUP BY 1 ORDER BY 1 LIMIT $3`,
  },
  orders_per_month: {
    title: "Number of orders per month",
    sql: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month, count(*)::int AS orders
          FROM orders o
          WHERE o.org_id = $1 AND ${WINDOW}
          GROUP BY 1 ORDER BY 1 LIMIT $3`,
  },
  average_order_value: {
    title: "Average order value per month",
    sql: `SELECT month, round(avg(order_total), 2)::float8 AS average_order_value, count(*)::int AS orders
          FROM (
            SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month, sum(${LINE_REVENUE}) AS order_total
            FROM orders o JOIN order_items i USING (org_id, order_id)
            WHERE o.org_id = $1 AND ${WINDOW}
            GROUP BY o.order_id, 1
          ) t
          GROUP BY month ORDER BY month LIMIT $3`,
  },
  top_products: {
    title: "Best-selling products by revenue",
    sql: `SELECT p.name AS product, c.name AS category,
                 sum(i.quantity)::int AS units, round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
          FROM orders o
          JOIN order_items i USING (org_id, order_id)
          JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
          JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE o.org_id = $1 AND ${WINDOW}
          GROUP BY p.name, c.name ORDER BY revenue DESC, product LIMIT $3`,
  },
  slowest_products: {
    title: "Slowest-selling products by revenue (including products with no sales)",
    sql: `SELECT p.name AS product, c.name AS category,
                 coalesce(sum(i.quantity), 0)::int AS units,
                 coalesce(round(sum(${LINE_REVENUE}), 2), 0)::float8 AS revenue
          FROM products p
          JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
          LEFT JOIN (
            SELECT i.* FROM order_items i JOIN orders o USING (org_id, order_id)
            WHERE o.org_id = $1 AND ${WINDOW}
          ) i ON i.org_id = p.org_id AND i.product_id = p.product_id
          WHERE p.org_id = $1
          GROUP BY p.name, c.name ORDER BY revenue ASC, product LIMIT $3`,
  },
  revenue_by_category: {
    title: "Revenue by product category",
    sql: `SELECT c.name AS category, sum(i.quantity)::int AS units, round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
          FROM orders o
          JOIN order_items i USING (org_id, order_id)
          JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
          JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE o.org_id = $1 AND ${WINDOW}
          GROUP BY c.name ORDER BY revenue DESC LIMIT $3`,
  },
  best_customers: {
    title: "Best customers by revenue",
    sql: `SELECT cu.name AS customer, cu.city, count(DISTINCT o.order_id)::int AS orders,
                 round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
          FROM orders o
          JOIN order_items i USING (org_id, order_id)
          JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
          WHERE o.org_id = $1 AND ${WINDOW}
          GROUP BY cu.name, cu.city ORDER BY revenue DESC, customer LIMIT $3`,
  },
  revenue_by_city: {
    title: "Revenue by customer city (each customer's current city)",
    sql: `SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers,
                 round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
          FROM orders o
          JOIN order_items i USING (org_id, order_id)
          JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
          WHERE o.org_id = $1 AND ${WINDOW}
          GROUP BY cu.city ORDER BY revenue DESC, city LIMIT $3`,
  },
  new_customers_per_month: {
    title: "New customers per month (month of their first order)",
    sql: `SELECT to_char(date_trunc('month', first_order), 'YYYY-MM') AS month, count(*)::int AS new_customers
          FROM (
            SELECT customer_id, min(order_date) AS first_order FROM orders WHERE org_id = $1 GROUP BY customer_id
          ) f
          WHERE first_order > (SELECT max(order_date) FROM orders WHERE org_id = $1) - make_interval(months => $2::int)
          GROUP BY 1 ORDER BY 1 LIMIT $3`,
  },
  repeat_customers: {
    title: "Customers who ordered more than once",
    sql: `SELECT cu.name AS customer, cu.city, count(*)::int AS orders,
                 min(o.order_date)::text AS first_order, max(o.order_date)::text AS last_order
          FROM orders o JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
          WHERE o.org_id = $1 AND ${WINDOW}
          GROUP BY cu.name, cu.city HAVING count(*) > 1
          ORDER BY orders DESC, customer LIMIT $3`,
  },
};

export const answerInput = z.object({
  question: z.enum(QUESTION_NAMES).describe("Which business question to answer"),
  months: z.number().int().min(1).max(24).default(12).describe("Look back this many months from the last order (1 to 24)"),
  limit: z.number().int().min(1).max(50).default(10).describe("Most rows to return (1 to 50)"),
});

export const answerOutput = z.object({
  question: z.enum(QUESTION_NAMES),
  title: z.string(),
  months: z.number(),
  columns: z.array(z.string()),
  rows: z.array(z.record(z.string(), z.unknown())),
});

export async function answerQuestion(db: Db, orgId: string, input: z.infer<typeof answerInput>) {
  const question = QUESTIONS[input.question];
  const rows = await db.query(question.sql, [orgId, input.months, input.limit]);
  return {
    question: input.question,
    title: question.title,
    months: input.months,
    columns: rows[0] ? Object.keys(rows[0]) : [],
    rows,
  };
}

// ---------------------------------------------------------------------------
// compare_designs: the same question asked of the old flat spreadsheet and of the normalized
// tables, with what goes wrong in the flat one.
// ---------------------------------------------------------------------------

export const COMPARISONS = ["customer_cities", "product_prices", "total_revenue"] as const;

export const compareInput = z.object({
  comparison: z.enum(COMPARISONS).describe("Which question to ask of both designs"),
});

export const compareOutput = z.object({
  comparison: z.enum(COMPARISONS),
  question: z.string(),
  flat: z.object({ source: z.string(), rows: z.array(z.record(z.string(), z.unknown())) }),
  normalized: z.object({ source: z.string(), rows: z.array(z.record(z.string(), z.unknown())) }),
  anomaly: z.string(),
});

// Rows where a spreadsheet cell holds several products ('Tea; Rice') cannot be used as numbers.
const MANY_IN_CELL = `product_name LIKE '%; %'`;

export async function compareDesigns(db: Db, orgId: string, input: z.infer<typeof compareInput>) {
  if (input.comparison === "customer_cities") {
    const flat = await db.query(
      `SELECT customer_name AS customer, array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities_in_spreadsheet,
              count(*)::int AS rows
       FROM flat_sales WHERE org_id = $1
       GROUP BY customer_name HAVING count(DISTINCT customer_city) > 1 ORDER BY customer_name`,
      [orgId],
    );
    const normalized = await db.query(
      `SELECT c.name AS customer, c.city AS the_one_city FROM customers c
       WHERE c.org_id = $1 AND c.name = ANY($2::text[]) ORDER BY c.name`,
      [orgId, flat.map((row) => String(row.customer))],
    );
    return {
      comparison: input.comparison,
      question: "Which city does each customer live in?",
      flat: { source: "flat_sales (one row per order line)", rows: flat },
      normalized: { source: "customers (one row per customer)", rows: normalized },
      anomaly:
        flat.length > 0
          ? `UPDATE ANOMALY: ${flat.length} customer(s) appear with more than one city in the spreadsheet, because the city is repeated on every order line and was only updated on some. In the customers table each customer has exactly one city.`
          : "No customer has more than one city in the spreadsheet.",
    };
  }

  if (input.comparison === "product_prices") {
    const flat = await db.query(
      `SELECT product_name AS product, array_agg(DISTINCT product_price ORDER BY product_price) AS prices_in_spreadsheet
       FROM flat_sales WHERE org_id = $1 AND NOT (${MANY_IN_CELL})
       GROUP BY product_name HAVING count(DISTINCT product_price) > 1 ORDER BY product_name LIMIT 20`,
      [orgId],
    );
    const normalized = await db.query(
      `SELECT p.name AS product, p.list_price AS price_today,
              min(i.unit_price)::float8 AS lowest_price_paid, max(i.unit_price)::float8 AS highest_price_paid
       FROM products p JOIN order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
       WHERE p.org_id = $1 AND p.name = ANY($2::text[])
       GROUP BY p.name, p.list_price ORDER BY p.name`,
      [orgId, flat.map((row) => String(row.product))],
    );
    return {
      comparison: input.comparison,
      question: "What does each product cost?",
      flat: { source: "flat_sales (price repeated on every line)", rows: flat },
      normalized: { source: "products (price today) and order_items (the price actually paid)", rows: normalized },
      anomaly:
        "The spreadsheet has several prices for the same product and no way to say which one is current. The products table keeps ONE current list price, and order_items.unit_price keeps the price paid on each sale (a copy kept on purpose, so old orders do not change when the price does).",
    };
  }

  const flat = await db.query(
    `SELECT round(sum(product_price::numeric * quantity::int) FILTER (WHERE NOT (${MANY_IN_CELL})), 2)::float8 AS revenue_from_usable_rows,
            count(*) FILTER (WHERE ${MANY_IN_CELL})::int AS rows_with_several_products_in_one_cell,
            count(*)::int AS rows
     FROM flat_sales WHERE org_id = $1`,
    [orgId],
  );
  const normalized = await db.query(
    `SELECT round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue, count(*)::int AS order_lines
     FROM order_items i WHERE i.org_id = $1`,
    [orgId],
  );
  const missing = Number(flat[0]?.rows_with_several_products_in_one_cell ?? 0);
  return {
    comparison: input.comparison,
    question: "What is the total revenue?",
    flat: { source: "flat_sales", rows: flat },
    normalized: { source: "order_items (one product per row)", rows: normalized },
    anomaly:
      missing > 0
        ? `FIRST NORMAL FORM: ${missing} spreadsheet row(s) hold several products in one cell ('Tea; Rice'), so their price and quantity cannot be multiplied and the spreadsheet total is too low. After splitting them into one row per product, the total is complete.`
        : "Every spreadsheet row holds one product, so both totals agree.",
  };
}
