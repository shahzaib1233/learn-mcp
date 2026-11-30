import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, UserError, type Db, type DbConfig } from "./db";
import { listMembers, listMembersInput, memberSchema } from "./members";
import {
  createOrder,
  createOrderInput,
  createOrderOutput,
  listCustomers,
  listCustomersInput,
  listCustomersOutput,
  listOrders,
  listOrdersInput,
  listOrdersOutput,
  listProducts,
  listProductsInput,
  listProductsOutput,
  salesSummary,
  summaryInput,
  summaryOutput,
} from "./orders";
import { answerInput, answerOutput, answerQuestion, compareDesigns, compareInput, compareOutput } from "./sales";
import { describeOutput, describeSchema } from "./schema-info";
import { isAdmin, type Identity } from "./tenant";

// Tool results: a short text summary for people and the model, plus
// structuredContent that matches the tool's outputSchema.
function ok<T extends Record<string, unknown>>(text: string, structuredContent: T) {
  return { content: [{ type: "text" as const, text }], structuredContent };
}

// Errors are returned (isError: true), not thrown, and say what to do next,
// so the model can recover instead of giving up.
function fail(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

/** What a request is allowed to touch. Built by src/index.ts after the token was verified. */
export interface ServerDeps {
  /** The Hyperdrive connection string and this step's schema. */
  db: DbConfig;
  /** The auth database (D1). Only the admin-only member list reads it. */
  authDb: D1Database;
  /** Who is calling: company, user and current role. Never taken from tool input. */
  identity: Identity;
}

const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false } as const;

/**
 * Build a fresh MCP server for ONE request, for ONE signed-in person. The tools
 * close over `identity`, so they can only reach that person's company.
 */
export function createServer({ db, authDb, identity }: ServerDeps): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-06", version: "1.0.0" });
  const orgId = identity.orgId;

  // Every database call goes through forTenant: one transaction, the company set for it, row-level security on.
  const read = <T>(work: (q: Db) => Promise<T>) => forTenant(db, orgId, {}, work);
  const write = <T>(work: (q: Db) => Promise<T>) => forTenant(db, orgId, { write: true }, work);

  // A validation problem becomes a clear message for the model. Anything else is logged and
  // answered with a plain message, so connection details and SQL never reach the model.
  const guarded = async <T>(run: () => Promise<T>) => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof UserError) return fail(error.message);
      console.error("database error", error instanceof Error ? error.message : error);
      return fail("The database could not answer right now. Try again in a moment.");
    }
  };

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Show the sales database design: each table with its columns, types, keys and how many rows your company has, plus notes on the normal forms. Use this first when the user asks what data exists, how it is organized or why it is designed this way. Takes no input.",
      inputSchema: z.object({}),
      outputSchema: describeOutput,
      annotations: READ_ONLY,
    },
    async () =>
      guarded(async () => {
        const result = await read((q) => describeSchema(q, db, orgId));
        const lines = result.tables.map((t) => `- ${t.name} (${t.rowsInYourCompany} rows): ${t.columns.map((c) => c.name).join(", ")}`);
        return ok(`Sales database (schema ${result.schema}):\n${lines.join("\n")}`, result);
      }),
  );

  server.registerTool(
    "list_customers",
    {
      title: "Find customers",
      description:
        "List the company's customers with their customerId, name, email and city, optionally filtered by part of the name. Use it to find the customerId that list_orders and create_order need.",
      inputSchema: listCustomersInput,
      outputSchema: listCustomersOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guarded(async () => {
        const result = await read((q) => listCustomers(q, orgId, input));
        if (!result.customers.length) return ok("No customers match. Try a shorter search, or no search to list them all.", result);
        return ok(result.customers.map((c) => `${c.customerId}: ${c.name} (${c.city})`).join("\n"), result);
      }),
  );

  server.registerTool(
    "list_products",
    {
      title: "Find products",
      description:
        "List the company's products with their productId, category and current price, optionally filtered by part of the name or by category. Use it to find the productId that list_orders and create_order need.",
      inputSchema: listProductsInput,
      outputSchema: listProductsOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guarded(async () => {
        const result = await read((q) => listProducts(q, orgId, input));
        if (!result.products.length) return ok("No products match. Try a shorter search, or no filter to list them all.", result);
        return ok(result.products.map((p) => `${p.productId}: ${p.name} [${p.category}] ${p.price}`).join("\n"), result);
      }),
  );

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the company's orders, newest first, with customer, number of items and total. Optional filters: from and to (dates), customerId and productId (from list_customers and list_products). Results come in pages: if nextCursor is present, call again with the same filters and that cursor to get the next page. For totals over time use get_sales_summary instead of paging through everything.",
      inputSchema: listOrdersInput,
      outputSchema: listOrdersOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guarded(async () => {
        const result = await read((q) => listOrders(q, orgId, input));
        if (!result.orders.length) return ok("No orders match these filters.", result);
        const lines = result.orders.map((o) => `#${o.orderId} ${o.orderDate} ${o.customer}: ${o.items} item(s), ${o.total}`);
        const more = result.nextCursor ? "\nMore orders exist: call list_orders again with nextCursor." : "";
        return ok(`${result.orders.length} order(s):\n${lines.join("\n")}${more}`, result);
      }),
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Sales summary",
      description:
        "Total sales by month, by product or by customer over the last N months (counted back from the company's last order), plus the total revenue for the period. Use it for questions like 'how are sales trending' or 'who are the biggest customers'. For other named questions use answer_business_question.",
      inputSchema: summaryInput,
      outputSchema: summaryOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guarded(async () => {
        const result = await read((q) => salesSummary(q, orgId, input));
        const body = result.rows.map((row) => result.columns.map((c) => String(row[c])).join(" | "));
        return ok(`Sales by ${input.by}, last ${input.months} months (total revenue ${result.totalRevenue}):\n${result.columns.join(" | ")}\n${body.join("\n")}`, result);
      }),
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one named sales question from the company data: monthly_revenue, orders_per_month, average_order_value, top_products, slowest_products, revenue_by_category, best_customers, revenue_by_city, new_customers_per_month or repeat_customers. 'months' looks back from the company's last order (default 12) and 'limit' caps the rows (default 10). The tool runs a fixed query: it cannot answer questions outside this list, and you cannot give it SQL.",
      inputSchema: answerInput,
      outputSchema: answerOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guarded(async () => {
        const result = await read((q) => answerQuestion(q, orgId, input));
        if (result.rows.length === 0) return ok(`${result.title}: no rows in the last ${input.months} month(s).`, result);
        const body = result.rows.map((row) => result.columns.map((c) => String(row[c])).join(" | "));
        return ok(`${result.title} (last ${input.months} months):\n${result.columns.join(" | ")}\n${body.join("\n")}`, result);
      }),
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the database design",
      description:
        "Ask the same question of the original flat spreadsheet and of the normalized tables, and explain what goes wrong in the spreadsheet. comparison: customer_cities, product_prices or total_revenue. Use it when the user asks why the old spreadsheet gave odd or conflicting answers, or why normalization matters.",
      inputSchema: compareInput,
      outputSchema: compareOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guarded(async () => {
        const result = await read((q) => compareDesigns(q, orgId, input));
        return ok(`${result.question}\nSpreadsheet: ${result.flat.rows.length} row(s). Database: ${result.normalized.rows.length} row(s).\n${result.anomaly}`, result);
      }),
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new order for a customer: a customerId (from list_customers) and one to 20 lines of productId and quantity (productIds from list_products), with an optional orderDate (default today). The current list price of each product is saved on the line as the price paid. This WRITES data and each call creates a new order, so call it once per order and only when the user clearly asked to record it; if unsure about the customer or products, look them up and confirm first. Returns the new orderId and the total.",
      inputSchema: createOrderInput,
      outputSchema: createOrderOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) =>
      guarded(async () => {
        const result = await write((q) => createOrder(q, orgId, input));
        const lines = result.lines.map((l) => `- ${l.quantity} x ${l.product} at ${l.unitPrice} = ${l.lineTotal}`);
        return ok(`Created order #${result.orderId} for ${result.customer} on ${result.orderDate}:\n${lines.join("\n")}\nTotal: ${result.total}`, result);
      }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's own company with their name, email and role (member or admin). Admins only: a member gets a 403 error. Takes no company or user id, because the company always comes from the user's sign-in.",
      inputSchema: listMembersInput,
      outputSchema: z.object({ members: z.array(memberSchema) }),
      annotations: READ_ONLY,
    },
    async ({ limit }) => {
      // The role was looked up in the membership table for THIS request (src/index.ts).
      if (!isAdmin(identity)) {
        return fail(
          "403 Forbidden: only company admins can list members. Your role in this company is member. Ask a company admin if you need this.",
        );
      }
      const members = await listMembers(authDb, identity, limit);
      const lines = members.map((m) => `- ${m.name} <${m.email}> (${m.role})`);
      return ok(`${members.length} member(s):\n${lines.join("\n")}`, { members });
    },
  );

  return server;
}
