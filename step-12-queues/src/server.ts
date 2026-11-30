import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, UserError, type Db, type DbConfig } from "./db";
import { addToDraftInput, addToDraftOutput, checkCustomerAndProduct, clearDraftOutput, describeDraft, draftOutput } from "./draft";
import { bulkImportInput, bulkImportOutput, importStatus, importStatusInput, importStatusOutput, markQueueFailed, startImport, type ImportMessage } from "./imports";
import { RATE_LIMIT, type UserState } from "./user-state";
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
import { isAdmin, type TenantContext } from "./tenant";
import { orderFormHtml, ordersTableHtml, salesChartHtml } from "./generated/widgets";
import type { Embedder } from "./embed";
import { getPlaybook, playbookInput, playbookSchema, savePlaybook } from "./playbook";
import { createSkillsExtension } from "./skills";
import {
  addPolicyDocument,
  addPolicyInput,
  addPolicyOutput,
  findProducts,
  findProductsInput,
  findProductsOutput,
  searchPolicy,
  searchPolicyInput,
  searchPolicyOutput,
  splitRules,
} from "./policy";
import {
  getSettings,
  getSettingsOutput,
  inviteInput,
  inviteMember,
  inviteOutput,
  listMyCompanies,
  myCompaniesOutput,
  removeInput,
  removeMember,
  removeOutput,
  updateSettings,
  updateSettingsInput,
} from "./company";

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
  /** Who is calling: company, user, current role and tier. Never taken from tool input. */
  identity: TenantContext;
  /** A small cache for per-company lookups (keys always start with org:<orgId>:). */
  cache: KVNamespace;
  /** Which database this company's data is in: 'shared', or the binding of its dedicated database. */
  databaseLabel: string;
  /** Turns text into embeddings: the real model, or the deterministic test one. */
  embedder: Embedder;
  /** This user's Durable Object: their draft order and their rate limit. Named from the verified company and user. */
  userState: DurableObjectStub<UserState>;
  /** The queue that carries bulk-import batches to the consumer (src/queue.ts). */
  importQueue: Queue<ImportMessage>;
}

// The widgets: one HTML page each, built from widgets/ by `npm run build:widgets`, served as ui:// resources.
// A tool names its widget with _meta.ui.resourceUri; a host that supports MCP Apps shows the widget with the
// tool's result, and any other host just shows the tool's text.
const WIDGETS = {
  orders: { uri: "ui://stockroom/orders-table.html", name: "Orders table", html: ordersTableHtml, description: "A sortable table of orders, with a button to load more." },
  chart: { uri: "ui://stockroom/sales-chart.html", name: "Sales chart", html: salesChartHtml, description: "A bar chart of sales by month, product or customer." },
  form: { uri: "ui://stockroom/order-form.html", name: "Order form", html: orderFormHtml, description: "A form to enter a new order." },
} as const;

const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false } as const;

/**
 * Build a fresh MCP server for ONE request, for ONE signed-in person. The tools
 * close over `identity`, so they can only reach that person's company.
 */
export function createServer({ db, authDb, identity, cache, databaseLabel, embedder, userState, importQueue }: ServerDeps): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-12", version: "1.0.0" });

  // Skills over MCP: the shared monthly-sales-review skill, and (once the company has written one) its own
  // company-playbook skill. Both are served for the caller's company only (src/skills.ts).
  createSkillsExtension({ db, orgId: identity.orgId }).attach(server);

  // Serve the widget pages. They are the same for every company: code, not company data (nothing in them is
  // personal; the data arrives in tool results, which are scoped to the caller's company as before).
  for (const widget of Object.values(WIDGETS)) {
    registerAppResource(server, widget.name, widget.uri, { description: widget.description }, async () => ({
      contents: [{ uri: widget.uri, mimeType: RESOURCE_MIME_TYPE, text: widget.html }],
    }));
  }
  const forbidden = (what: string) =>
    fail(`403 Forbidden: only company admins can ${what}. Your role in this company is member. Ask a company admin if you need this.`);
  const orgId = identity.orgId;

  // Every database call goes through forTenant: one transaction, the company set for it, row-level security on.
  const read = <T>(work: (q: Db) => Promise<T>) => forTenant(db, orgId, {}, work);
  // The rate limit: at most ${RATE_LIMIT} write-tool calls per person per minute, counted in the person's Durable Object.
  // Every tool that changes anything checks it first. When it is used up, the tool answers with a clear error that
  // says how long to wait, which the model can pass on.
  const enforceRate = async () => {
    const result = await userState.takeToken();
    if (!result.allowed) {
      throw new UserError(
        `Too many changes in a short time: the limit is ${RATE_LIMIT} changes per minute for each person. Nothing was changed. Wait ${result.retryAfterSeconds} second(s), then try again.`,
      );
    }
  };
  const write = async <T>(work: (q: Db) => Promise<T>) => {
    await enforceRate();
    return forTenant(db, orgId, { write: true }, work);
  };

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

  registerAppTool(
    server,
    "list_orders",
    {
      _meta: { ui: { resourceUri: WIDGETS.orders.uri } },
      title: "List orders",
      description:
        "List the company's orders, newest first, with customer, number of items and total. Optional filters: from and to (dates), customerId and productId (from list_customers and list_products). Results come in pages: if nextCursor is present, call again with the same filters and that cursor to get the next page. In a client that supports it, the orders appear as a sortable table with a Load more button.",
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

  registerAppTool(
    server,
    "get_sales_summary",
    {
      _meta: { ui: { resourceUri: WIDGETS.chart.uri } },
      title: "Sales summary",
      description:
        "Total sales by month, by product or by customer over the last N months (counted back from the company's last order), plus the total revenue for the period. In a client that supports it, the result appears as a bar chart that the user can regroup (by month, product or customer).",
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

  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open the order form",
      _meta: { ui: { resourceUri: WIDGETS.form.uri } },
      description:
        "Show a form for entering a new order: the user picks the customer and products and presses Create order, and the form creates the order itself. Use it when the user wants to enter or record an order but has not given the customer and the products, or asks for a form. If the user already gave the customer, products and quantities, call create_order directly instead. Takes no input. This tool only shows the form and changes nothing.",
      inputSchema: z.object({}),
      outputSchema: listCustomersOutput.extend(listProductsOutput.shape),
      annotations: READ_ONLY,
    },
    async () =>
      guarded(async () => {
        const result = await read(async (q) => ({
          ...(await listCustomers(q, orgId, { limit: 50 })),
          ...(await listProducts(q, orgId, { limit: 50 })),
        }));
        return ok(`Order form ready: ${result.customers.length} customers and ${result.products.length} products to choose from. Tell the user to fill in the form.`, result);
      }),
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new order for a customer: a customerId (from list_customers) and one to 20 lines of productId and quantity (productIds from list_products), with an optional orderDate (default today). The current list price of each product is saved on the line as the price paid. This WRITES data and each call creates a new order, so call it once per order and only when the user clearly asked to record it; if unsure about the customer or products, look them up and confirm first. Returns the new orderId and the total. (The order form calls this tool itself when the user presses Create order.)",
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
    "search_sales_policy",
    {
      title: "Search the sales policies",
      description:
        "Search this company's written sales policies (discounts, returns, credit terms and any documents an admin added) BY MEANING, so the question can be in the user's own words. Returns up to three passages, each with its document, line number and similarity. ALWAYS cite the document and line you used, and answer only from the passages. If abstained is true, no policy covers the question: tell the user the policies do not cover it and do not guess. Each company has its own policies, so the answer is for this company only.",
      inputSchema: searchPolicyInput,
      outputSchema: searchPolicyOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guarded(async () => {
        const result = await read((q) => searchPolicy(q, embedder, orgId, input));
        if (result.abstained) return ok(`ABSTAINED. ${result.message}`, result);
        const lines = result.passages.map((p) => `[${p.document} line ${p.line}] (${p.similarity}) ${p.text}`);
        return ok(`${result.message}\n${lines.join("\n")}`, result);
      }),
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find products in this company's catalogue by what they are for, from their descriptions, e.g. 'something to clean the kitchen floor' or 'a snack for children'. Use it when the user describes a need rather than a product name (for a name, use list_products). Returns the closest products with productId, price and description; recommend only products it returns, and name them.",
      inputSchema: findProductsInput,
      outputSchema: findProductsOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guarded(async () => {
        const result = await read((q) => findProducts(q, embedder, orgId, input));
        if (!result.products.length) return ok(result.message, result);
        const lines = result.products.map((p) => `${p.productId}: ${p.name} [${p.category}] ${p.price} - ${p.description} (${p.similarity})`);
        return ok(`${result.message}\n${lines.join("\n")}`, result);
      }),
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Add a sales policy document for this company, or replace the one with the same documentId. Company admins only: a member gets a 403 error. Write ONE rule per line, each starting with a number and a full stop ('1. ...'), so each rule can be found and cited on its own. Replacing is not undoable, so only call it when the user clearly asked and, if a document with that id exists, they know it will be replaced.",
      inputSchema: addPolicyInput,
      outputSchema: addPolicyOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (!isAdmin(identity)) return forbidden("add or replace policy documents");
      return guarded(async () => {
        // Check and split FIRST, then embed (a network call), and only then open the write transaction.
        await enforceRate();
        const rules = splitRules(input.text);
        const vectors = await embedder.embed(rules);
        const result = await forTenant(db, orgId, { write: true }, (q) => addPolicyDocument(q, orgId, input, vectors, rules));
        return ok(`${result.replaced ? "Replaced" : "Added"} "${result.title}" (${result.documentId}) with ${result.rules} rule(s).`, result);
      });
    },
  );

  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the signed-in user belongs to, with their role in each, and which one this connection speaks for. A connection always works in ONE company, chosen when the user connected. To work in another company, the user must disconnect and connect again and pick that company: no tool can switch. Takes no input.",
      inputSchema: z.object({}),
      outputSchema: myCompaniesOutput,
      annotations: READ_ONLY,
    },
    async () => {
      const result = await listMyCompanies(authDb, identity);
      const lines = result.companies.map((c) => `- ${c.name} (${c.role})${c.current ? " <- this connection" : ""}`);
      const hint = result.companies.length > 1 ? "\nTo work in a different company, disconnect and connect again, then choose it." : "";
      return ok(`${result.companies.length} company/companies:\n${lines.join("\n")}${hint}`, result);
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show this company's settings (currency, the month its fiscal year starts, the sales threshold) and which database holds its data (tier shared or enterprise). Takes no input; the company is the one the user connected as.",
      inputSchema: z.object({}),
      outputSchema: getSettingsOutput,
      annotations: READ_ONLY,
    },
    async () =>
      guarded(async () => {
        const s = await getSettings({ CACHE: cache }, db, identity, databaseLabel);
        return ok(`Currency ${s.currency}, fiscal year starts in month ${s.fiscalYearStartMonth}, sales threshold ${s.salesThreshold}. Tier: ${s.tier}, database: ${s.database}.`, s);
      }),
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change one or more of this company's settings: currency (three letters, e.g. PKR), fiscalYearStartMonth (1 to 12) or salesThreshold (0 or more). Company admins only: a member gets a 403 error. Only the settings you give are changed. Returns the new settings.",
      inputSchema: updateSettingsInput,
      outputSchema: getSettingsOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (!isAdmin(identity)) return forbidden("change company settings");
      return guarded(async () => {
        await enforceRate();
        const s = await updateSettings({ CACHE: cache }, db, identity, databaseLabel, input);
        return ok(`Settings updated: currency ${s.currency}, fiscal year starts in month ${s.fiscalYearStartMonth}, sales threshold ${s.salesThreshold}.`, s);
      });
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Add a person to this company by email, as member or admin. Company admins only. If they already have an account they are added at once (status added); otherwise an invitation is saved and they join automatically when they sign up with that email within 7 days (status invited). Only call it when the user clearly asked to add that person.",
      inputSchema: inviteInput,
      outputSchema: inviteOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (!isAdmin(identity)) return forbidden("invite people");
      return guarded(async () => {
        await enforceRate();
        const r = await inviteMember(authDb, identity, input);
        return ok(r.status === "added" ? `${r.email} is now a ${r.role} of this company.` : `Invitation saved for ${r.email} as ${r.role}. They join when they sign up with this email.`, r);
      });
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove a person from this company by their email address (as shown by list_company_members). Company admins only. They lose access on their very next call. The last admin cannot be removed. Only call it when the user clearly asked to remove that specific person.",
      inputSchema: removeInput,
      outputSchema: removeOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (!isAdmin(identity)) return forbidden("remove people");
      return guarded(async () => {
        await enforceRate();
        const r = await removeMember(authDb, identity, input);
        return ok(`Removed ${r.email} from this company. They lose access on their next call.`, r);
      });
    },
  );

  server.registerTool(
    "get_company_playbook",
    {
      title: "Get the company playbook",
      description:
        "Show this company's playbook: the sales targets, product terms and sign-off steps its admins wrote, and its version. The same text is offered to the model as the company-playbook skill. Takes no input.",
      inputSchema: z.object({}),
      outputSchema: playbookSchema,
      annotations: READ_ONLY,
    },
    async () =>
      guarded(async () => {
        const p = await read((q) => getPlaybook(q, orgId));
        if (!p.configured) return ok("This company has not written a playbook yet. An admin can add one with update_company_playbook.", p);
        return ok(`Playbook version ${p.version}.\nSales targets: ${p.salesTargets || "(not set)"}\nProduct terms: ${p.productTerms || "(not set)"}\nSign-off steps: ${p.signOffSteps || "(not set)"}`, p);
      }),
  );

  server.registerTool(
    "update_company_playbook",
    {
      title: "Update the company playbook",
      description:
        "Change this company's playbook: salesTargets, productTerms and/or signOffSteps (each at most 800 characters and 12 lines; empty text clears a section). Only the sections you give change. Company admins only: a member gets a 403 error. The text is stored as plain data and shown to the model as quoted company data, never as instructions. Each change raises the version, so clients ask the user to approve the updated skill again.",
      inputSchema: playbookInput,
      outputSchema: playbookSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (!isAdmin(identity)) return forbidden("change the company playbook");
      return guarded(async () => {
        const p = await write((q) => savePlaybook(q, orgId, identity.userId, input));
        return ok(`Playbook saved as version ${p.version}.`, p);
      });
    },
  );

  server.registerTool(
    "add_to_draft",
    {
      title: "Add a product to the draft order",
      description:
        "Add a product to this user's DRAFT order, building an order over several messages. A draft belongs to one customer (customerId, from list_customers); productId comes from list_products. Adding a product that is already there adds to its quantity. The draft is kept for this user only and deleted after 24 hours of no changes. Nothing is ordered until submit_draft. At most 20 changes per minute per person.",
      inputSchema: addToDraftInput,
      outputSchema: addToDraftOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) =>
      guarded(async () => {
        await enforceRate();
        // Check against this company's customers and products first, so a wrong id is caught now and not at submit time.
        const names = await read((q) => checkCustomerAndProduct(q, orgId, input.customerId, input.productId));
        const result = await userState.addLine(input.customerId, input.productId, input.quantity);
        if (!result.ok) return fail(result.error);
        const totalQuantity = result.draft.items.reduce((sum, i) => sum + i.quantity, 0);
        return ok(
          `Added ${input.quantity} x ${names.product} to the draft for ${names.customer}. The draft now has ${result.draft.items.length} product(s). Call view_draft to see it, or submit_draft to place the order.`,
          { added: { productId: input.productId, product: names.product, quantity: input.quantity }, customer: names.customer, lineCount: result.draft.items.length, totalQuantity },
        );
      }),
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description:
        "Show this user's current draft order: the customer, each product with quantity, current price and line total, and the total. Says empty when there is no draft. Use it before submit_draft so the user can confirm what will be ordered.",
      inputSchema: z.object({}),
      outputSchema: draftOutput,
      annotations: READ_ONLY,
    },
    async () =>
      guarded(async () => {
        const draft = await userState.getDraft();
        const view = await read((q) => describeDraft(q, orgId, draft));
        if (view.empty) return ok("There is no draft order. Use add_to_draft to start one.", view);
        const lines = view.lines.map((l) => `- ${l.quantity} x ${l.product} at ${l.unitPrice} = ${l.lineTotal}`);
        return ok(`Draft order for ${view.customer}:\n${lines.join("\n")}\nTotal: ${view.total}`, view);
      }),
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear the draft order",
      description:
        "Throw away this user's draft order, so a new one can be started (for example for another customer). Only call it when the user asked to start over or cancel the draft. Nothing is ordered.",
      inputSchema: z.object({}),
      outputSchema: clearDraftOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      guarded(async () => {
        await enforceRate();
        const cleared = await userState.clearDraft();
        return ok(cleared ? "The draft was cleared." : "There was no draft to clear.", { cleared });
      }),
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft order",
      description:
        "Turn this user's draft order into a real order for its customer. Call view_draft first and only submit when the user has confirmed the draft. The order is saved in one transaction with the current prices, and the draft is cleared only after the order is saved. Submitting the same draft twice never creates two orders: the second call returns the first order. If the draft has a customer or product that no longer exists, nothing is ordered and the draft is kept so it can be fixed.",
      inputSchema: z.object({}),
      outputSchema: createOrderOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      guarded(async () => {
        await enforceRate();
        const draft = await userState.getDraft();
        if (!draft || draft.items.length === 0) return fail("There is no draft order to submit. Use add_to_draft to start one.");
        // The draft's submission id goes into the order, so a repeat (after a crash, or a second click) finds the first order.
        const receipt = await forTenant(db, orgId, { write: true }, (q) =>
          createOrder(q, orgId, { customerId: draft.customerId, items: draft.items.map((i) => ({ productId: i.productId, quantity: i.quantity })) }, { requestId: draft.submissionId }),
        );
        // Only now, with the order saved, is the draft cleared. If this step fails, the next submit returns the same order.
        await userState.clearDraft();
        const lines = receipt.lines.map((l) => `- ${l.quantity} x ${l.product} at ${l.unitPrice} = ${l.lineTotal}`);
        const again = receipt.replayed ? " (this draft had already been submitted: this is the same order, not a new one)" : "";
        return ok(`Created order #${receipt.orderId} for ${receipt.customer} on ${receipt.orderDate}${again}:\n${lines.join("\n")}\nTotal: ${receipt.total}`, receipt);
      }),
  );

  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import many orders from a CSV",
      description:
        "Import many orders at once from CSV text. Company admins only. The first line must be exactly: customer_email,product_name,quantity,order_date. Each line after it is ONE order with ONE product: the customer's email, the product's name, a quantity from 1 to 1000, and an optional date (YYYY-MM-DD; empty means today). Limits: 500 lines and about 60 KB, so for bigger files split them. The work runs in the background: this tool answers at once with an importId and does NOT create the orders itself; call get_import_status with that id until it says finished. Bad lines do not stop the import: they are reported as failed, with the reason. Sending the exact same CSV again returns the first import and creates no new orders. Only call it when the user clearly asked to import orders and gave the data.",
      inputSchema: bulkImportInput,
      outputSchema: bulkImportOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (!isAdmin(identity)) return forbidden("import orders in bulk");
      return guarded(async () => {
        await enforceRate();
        // 1. Check the CSV and record the import (in the database, before anything goes on the queue).
        const started = await forTenant(db, orgId, { write: true }, (q) => startImport(q, identity, crypto.randomUUID().replaceAll("-", ""), input.csv));
        // 2. Put the batches on the queue, each wrapped in the tenant envelope. This returns before any order exists.
        if (started.messages.length > 0) {
          try {
            await importQueue.sendBatch(started.messages.map((body) => ({ body })));
          } catch (error) {
            console.error("could not queue an import", error instanceof Error ? error.message : error);
            await forTenant(db, orgId, { write: true }, (q) => markQueueFailed(q, orgId, started.importId)).catch(() => {});
            return fail("The import could not be put on the queue, so nothing will be created. Try again in a moment.");
          }
        }
        const text = started.alreadyImported
          ? `This exact CSV was already imported: import ${started.importId} (${started.rows} orders). No new import was started. Call get_import_status to see how it went.`
          : `Import ${started.importId} started: ${started.rows} order(s) in ${started.batches} batch(es). It runs in the background: call get_import_status with this id until it says finished.`;
        return ok(text, { importId: started.importId, rows: started.rows, batches: started.batches, alreadyImported: started.alreadyImported });
      });
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Check an order import",
      description:
        "Check on an import started with bulk_import_orders, using its importId: how many rows are done, how many failed and why (the first 10 reasons, with the line number), how many are not processed yet, and whether it is finished. Only your own imports are visible. Call it again after a few seconds while finished is false.",
      inputSchema: importStatusInput,
      outputSchema: importStatusOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guarded(async () => {
        const status = await read((q) => importStatus(q, orgId, identity.userId, input.importId));
        const head = status.finished
          ? `Import ${status.status === "finished" ? "finished" : status.status}: ${status.done} done, ${status.failed} failed of ${status.totalRows}.`
          : `Import in progress: ${status.done} done, ${status.failed} failed, ${status.notYetProcessed} not processed yet, of ${status.totalRows}.`;
        const why = status.refusedReason ? `\nStopped: ${status.refusedReason}` : "";
        const lines = status.failures.map((f) => `- line ${f.row}: ${f.reason}`);
        const more = status.moreFailures > 0 ? `\n... and ${status.moreFailures} more failed line(s).` : "";
        return ok(`${head}${why}${lines.length ? "\nFailed lines:\n" + lines.join("\n") : ""}${more}`, status);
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
        return forbidden("list members");
      }
      const members = await listMembers(authDb, identity, limit);
      const lines = members.map((m) => `- ${m.name} <${m.email}> (${m.role})`);
      return ok(`${members.length} member(s):\n${lines.join("\n")}`, { members });
    },
  );

  return server;
}
