import { env } from "cloudflare:workers";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { connect, newConnection, signUp, type Connection } from "./helpers";

const vars = env as unknown as Record<string, string>;

/** SQL as the database OWNER (how a test looks behind the server's back). */
async function sql<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: vars.OWNER_DATABASE_URL });
  client.on("error", () => {});
  await client.connect();
  try {
    return (await client.query(text, params)).rows as T[];
  } finally {
    await client.end();
  }
}

async function addToCompany(orgId: string, userId: string, role: "member" | "admin") {
  await env.AUTH_DB.prepare('INSERT INTO "member" ("id","organizationId","userId","role","createdAt") VALUES (?1,?2,?3,?4,?5)')
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

const ok = (reply: any) => {
  expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
  return reply.result.structuredContent;
};
const refused = (reply: any) => Boolean(reply.error ?? reply.result?.isError);

let alice: Connection;
let eve: Connection;

beforeAll(async () => {
  alice = await newConnection("alice");
  eve = await newConnection("eve");
  await Promise.all([alice.callTool("describe_schema"), eve.callTool("describe_schema")]);
}, 120_000);

describe("the new tools", () => {
  it("are listed, with the right annotations", async () => {
    const { tools } = (await alice.rpc("tools/list")).body.result;
    const byName = Object.fromEntries(tools.map((t: any) => [t.name, t]));
    expect(byName.search_sales_policy.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(byName.find_products.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(byName.add_policy_document.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
    expect(byName.search_sales_policy.description).toMatch(/cite/i);
    expect(byName.search_sales_policy.description).toMatch(/abstained/);
    expect(byName.find_products.description).toMatch(/name them|recommend only/i);
  });
});

describe("search_sales_policy: cites or abstains", () => {
  it("answers in the user's own words and cites the document and line", async () => {
    const result = ok(await alice.callTool("search_sales_policy", { question: "How much money off can a salesperson give without asking anyone?" }));
    expect(result.abstained).toBe(false);
    expect(result.passages.length).toBeGreaterThan(0);
    expect(result.passages.length).toBeLessThanOrEqual(3);
    expect(result.passages[0]).toMatchObject({ document: "discounts", line: 1, title: "Discount policy" });
    expect(result.passages[0].text).toContain("10%");
    for (const p of result.passages) {
      expect(p.similarity).toBeGreaterThanOrEqual(0.15);
      expect(p.similarity).toBeLessThanOrEqual(1);
    }
    // Most similar first.
    const sims = result.passages.map((p: any) => p.similarity);
    expect(sims).toEqual([...sims].sort((a, b) => b - a));
    // The text a human sees also carries the citation.
    const text = (await alice.callTool("search_sales_policy", { question: "late fee on an unpaid invoice" })).result.content[0].text;
    expect(text).toMatch(/\[credit-terms line 3\]/);
  });

  it("abstains when the policies do not cover the question, and says not to guess", async () => {
    const result = ok(await alice.callTool("search_sales_policy", { question: "What is the weather like in Karachi today?" }));
    expect(result.abstained).toBe(true);
    expect(result.passages).toEqual([]);
    expect(result.message).toMatch(/do not cover/i);
    expect(result.message).toMatch(/do not guess/i);
    const text = (await alice.callTool("search_sales_policy", { question: "Who won the cricket match last night?" })).result.content[0].text;
    expect(text).toContain("ABSTAINED");
  });

  it("rejects an empty, tiny or huge question", async () => {
    for (const question of ["", "ab", "x".repeat(501)]) {
      expect(refused(await alice.callTool("search_sales_policy", { question })), question.slice(0, 10)).toBe(true);
    }
  });

  it("takes no company, user or filter input", async () => {
    const { tools } = (await alice.rpc("tools/list")).body.result;
    for (const name of ["search_sales_policy", "find_products", "add_policy_document"]) {
      const tool = tools.find((t: any) => t.name === name);
      for (const prop of Object.keys(tool.inputSchema.properties)) expect(prop).not.toMatch(/org|company|tenant|user|owner|schema|table|sql|where|filter/i);
    }
  });
});

describe("each company has its own policies", () => {
  it("gives a new company a copy of the sample policies, with their embeddings, and products with theirs", async () => {
    const [{ n: passages }] = await sql(`SELECT count(*)::int AS n FROM step_11_test.policy_passages WHERE org_id = $1`, [alice.orgId]);
    const [{ n: embedded }] = await sql(`SELECT count(embedding)::int AS n FROM step_11_test.products WHERE org_id = $1`, [alice.orgId]);
    expect(passages).toBe(16);
    expect(embedded).toBe(24);
  });

  it("lets an admin replace a document, so the same question gets that company's own rule", async () => {
    const ask = (c: Connection) => c.callTool("search_sales_policy", { question: "What is the biggest discount a rep can give without asking anyone?" });
    expect(ok(await ask(alice)).passages[0].text).toContain("10%");
    expect(ok(await ask(eve)).passages[0].text).toContain("10%");

    const added = ok(
      await eve.callTool("add_policy_document", {
        documentId: "discounts",
        title: "Discount policy (Eve)",
        text: "1. Sales reps may give a discount of up to 5% on any order without approval.\n2. A discount above 5% needs written approval from the sales manager.\n3. No discount above 10% is ever allowed.",
      }),
    );
    expect(added).toEqual({ documentId: "discounts", title: "Discount policy (Eve)", rules: 3, replaced: true });

    const evesAnswer = ok(await ask(eve));
    expect(evesAnswer.passages[0]).toMatchObject({ document: "discounts", line: 1, title: "Discount policy (Eve)" });
    expect(evesAnswer.passages[0].text).toContain("5%");
    // The old version is gone for Eve ...
    const [{ n }] = await sql(`SELECT count(*)::int AS n FROM step_11_test.policy_passages WHERE org_id = $1 AND document_id = 'discounts'`, [eve.orgId]);
    expect(n).toBe(3);
    // ... and Alice still gets HER rule (10%), as does the sample company.
    expect(ok(await ask(alice)).passages[0].text).toContain("10%");
    const [{ m }] = await sql(`SELECT count(*)::int AS m FROM step_11_test.policy_passages WHERE org_id = 'stockroom-demo' AND document_id = 'discounts'`);
    expect(m).toBe(6);
  });

  it("never returns another company's passage, even for a question that matches it exactly", async () => {
    ok(
      await eve.callTool("add_policy_document", {
        documentId: "eve-secret",
        title: "Eve secret",
        text: "1. The zebra password for the Eve warehouse door is purple elephant seventeen.",
      }),
    );
    const question = "What is the zebra password for the Eve warehouse door?";
    expect(ok(await eve.callTool("search_sales_policy", { question })).passages[0].text).toContain("purple elephant");
    const alices = await alice.callTool("search_sales_policy", { question });
    expect(JSON.stringify(alices)).not.toMatch(/purple elephant|Eve secret|zebra password/i);
    // Directly in the database too: the row is Eve's and only Eve's.
    const rows = await sql(`SELECT org_id FROM step_11_test.policy_passages WHERE content LIKE '%purple elephant%'`);
    expect(rows.map((r) => r.org_id)).toEqual([eve.orgId]);
  });
});

describe("find_products", () => {
  it("finds products by what they are for, from their descriptions", async () => {
    const result = ok(await alice.callTool("find_products", { query: "liquid for mopping the floor" }));
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.products[0]).toMatchObject({ name: "Floor Cleaner 1L", category: "Household", productId: expect.any(Number) });
    expect(result.products[0].description).toContain("floors");
    const snack = ok(await alice.callTool("find_products", { query: "a salty snack for the till", limit: 3 }));
    expect(snack.products.length).toBeLessThanOrEqual(3);
    expect(snack.products.map((p: any) => p.name)).toContain("Salted Chips 12-pack");
  });

  it("says so when nothing is close enough", async () => {
    const result = ok(await alice.callTool("find_products", { query: "tractor engine spare parts" }));
    expect(result.products).toEqual([]);
    expect(result.message).toMatch(/nothing in the catalogue/i);
  });

  it("searches only the caller's own products", async () => {
    await sql(
      `UPDATE step_11_test.products SET name = 'EVE-ONLY Floor Polish', description = 'liquid for mopping the floor and polishing it' WHERE org_id = $1 AND product_id = 8`,
      [eve.orgId],
    );
    const query = "liquid for mopping the floor and polishing it";
    // The embedding in the row is still the old description's, but the name is Eve's. Alice must never see Eve's name.
    expect(JSON.stringify(await alice.callTool("find_products", { query }))).not.toContain("EVE-ONLY");
    expect(JSON.stringify(await eve.callTool("find_products", { query, limit: 10 }))).toContain("EVE-ONLY");
  });
});

describe("add_policy_document", () => {
  it("is for admins only: a member gets a 403-style error and nothing changes", async () => {
    const bob = await signUp("Bob", `bob-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(alice.orgId, bob.userId, "member");
    const member = await connect(bob, { companyId: alice.orgId });
    const reply = await member.callTool("add_policy_document", { documentId: "oops", title: "Oops", text: "1. Everything is free." });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("403");
    const [{ n }] = await sql(`SELECT count(*)::int AS n FROM step_11_test.policy_documents WHERE org_id = $1 AND document_id = 'oops'`, [alice.orgId]);
    expect(n).toBe(0);
  });

  it("adds a new document, one passage per numbered rule", async () => {
    const added = ok(await alice.callTool("add_policy_document", { documentId: "shipping", title: "Shipping", text: "1. Orders over 2,000 ship free.\n2) Delivery takes three working days.\n\n3. Customers pay for express delivery." }));
    expect(added).toEqual({ documentId: "shipping", title: "Shipping", rules: 3, replaced: false });
    const found = ok(await alice.callTool("search_sales_policy", { question: "how many working days does delivery take" }));
    expect(found.passages[0]).toMatchObject({ document: "shipping", line: 2 });
  });

  it("explains what to fix: no numbers, mixed lines, too many rules, rules too long, bad ids", async () => {
    const cases: [any, RegExp][] = [
      [{ documentId: "plain", title: "Plain", text: "Just a paragraph with no numbers at all." }, /no numbered rules/i],
      [{ documentId: "mixed", title: "Mixed", text: "1. A real rule.\nA line without a number." }, /do not start with a number/i],
      [{ documentId: "many", title: "Many", text: Array.from({ length: 51 }, (_, i) => `${i + 1}. Rule ${i + 1}.`).join("\n") }, /most allowed is 50/i],
      [{ documentId: "long", title: "Long", text: `1. ${"x".repeat(601)}` }, /longer than 600/i],
    ];
    for (const [args, message] of cases) {
      const reply = await alice.callTool("add_policy_document", args);
      expect(reply.result.isError, args.documentId).toBe(true);
      expect(reply.result.content[0].text).toMatch(message);
    }
    for (const args of [
      { documentId: "Bad Id", title: "t", text: "1. ok rule" },
      { documentId: "x".repeat(41), title: "t", text: "1. ok rule" },
      { documentId: "ok", title: "", text: "1. ok rule" },
      { documentId: "ok", title: "t", text: "x".repeat(8001) },
    ]) {
      expect(refused(await alice.callTool("add_policy_document", args)), JSON.stringify(args).slice(0, 50)).toBe(true);
    }
    // None of the failed attempts left anything behind.
    const ids = await sql(`SELECT document_id FROM step_11_test.policy_documents WHERE org_id = $1 AND document_id IN ('plain','mixed','many','long')`, [alice.orgId]);
    expect(ids).toEqual([]);
  });

  it("replaces a document completely, so no old rule survives", async () => {
    ok(await alice.callTool("add_policy_document", { documentId: "temp", title: "Temp", text: "1. Alpha rule.\n2. Beta rule.\n3. Gamma rule." }));
    const again = ok(await alice.callTool("add_policy_document", { documentId: "temp", title: "Temp v2", text: "1. Delta rule." }));
    expect(again).toMatchObject({ rules: 1, replaced: true });
    const rows = await sql(`SELECT line, content FROM step_11_test.policy_passages WHERE org_id = $1 AND document_id = 'temp'`, [alice.orgId]);
    expect(rows).toEqual([{ line: 1, content: "Delta rule." }]);
  });

  it("stores embeddings of exactly 1,024 numbers", async () => {
    const rows = await sql<{ dims: number }>(
      `SELECT DISTINCT extensions.vector_dims(embedding) AS dims FROM step_11_test.policy_passages WHERE org_id = $1`,
      [alice.orgId],
    );
    expect(rows).toEqual([{ dims: 1024 }]);
  });
});
