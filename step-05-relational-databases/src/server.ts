import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { withTenantRead, type DbConfig } from "./db";
import { ensureDemoData } from "./demo-data";
import { listMembers, listMembersInput, memberSchema } from "./members";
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
  /** The Neon connection string and this step's schema. */
  db: DbConfig;
  /** The auth database (D1). Only the admin-only member list reads it. */
  authDb: D1Database;
  /** Who is calling: company, user and current role. Never taken from tool input. */
  identity: Identity;
}

/**
 * Build a fresh MCP server for ONE request, for ONE signed-in person. The tools
 * close over `identity`, so they can only reach that person's company.
 */
export function createServer({ db, authDb, identity }: ServerDeps): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-05", version: "1.0.0" });

  // Run read-only work against the caller's company (a new company gets sample data first).
  const read = <T>(work: Parameters<typeof withTenantRead<T>>[3]) =>
    withTenantRead(db, identity.orgId, (client) => ensureDemoData(client, db, identity.orgId), work);

  // A database failure must not leak connection details or SQL to the model.
  const guarded = async <T>(run: () => Promise<T>) => {
    try {
      return await run();
    } catch (error) {
      console.error("database error", error instanceof Error ? error.message : error);
      return fail("The database could not answer right now. Try again in a moment.");
    }
  };

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Show the sales database design: each table with its columns, types, keys and how many rows your company has, plus notes on the normal forms. Use this first when the user asks what data exists, how it is organized or why it is designed this way, and before choosing a question for answer_business_question. Takes no input.",
      inputSchema: z.object({}),
      outputSchema: describeOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      guarded(async () => {
        const result = await read((q) => describeSchema(q, db, identity.orgId));
        const lines = result.tables.map((t) => `- ${t.name} (${t.rowsInYourCompany} rows): ${t.columns.map((c) => c.name).join(", ")}`);
        return ok(`Sales database (schema ${result.schema}):\n${lines.join("\n")}`, result);
      }),
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one named sales question from the company data: monthly_revenue, orders_per_month, average_order_value, top_products, slowest_products, revenue_by_category, best_customers, revenue_by_city, new_customers_per_month or repeat_customers. Pick the closest name for what the user asked. 'months' looks back from the company's last order (default 12) and 'limit' caps the rows (default 10). The tool runs a fixed query: it cannot answer questions outside this list, and you cannot give it SQL.",
      inputSchema: answerInput,
      outputSchema: answerOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      guarded(async () => {
        const result = await read((q) => answerQuestion(q, identity.orgId, input));
        if (result.rows.length === 0) {
          return ok(`${result.title}: no rows in the last ${input.months} month(s).`, result);
        }
        const header = result.columns.join(" | ");
        const body = result.rows.map((row) => result.columns.map((c) => String(row[c])).join(" | "));
        return ok(`${result.title} (last ${input.months} months):\n${header}\n${body.join("\n")}`, result);
      }),
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the database design",
      description:
        "Ask the same question of the original flat spreadsheet and of the normalized tables, and explain what goes wrong in the spreadsheet. comparison: customer_cities (a customer with two cities), product_prices (a product with several prices) or total_revenue (rows with several products in one cell). Use it when the user asks why the old spreadsheet gave odd or conflicting answers, or why normalization matters.",
      inputSchema: compareInput,
      outputSchema: compareOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      guarded(async () => {
        const result = await read((q) => compareDesigns(q, identity.orgId, input));
        return ok(
          `${result.question}\nSpreadsheet: ${result.flat.rows.length} row(s). Database: ${result.normalized.rows.length} row(s).\n${result.anomaly}`,
          result,
        );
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
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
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
