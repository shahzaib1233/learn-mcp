import { env } from "cloudflare:workers";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { connect, newConnection, send, signUp, type Connection } from "../../test/helpers";

// ---------------------------------------------------------------------------
// The cross-tenant suite. Two companies on DIFFERENT tiers:
//   Alice  a shared-tier company (the shared database, protected by row-level security)
//   Eve    an enterprise-tier company (a dedicated database of its own)
// and a third person, Mallory, who belongs to neither. Every attempt to reach across must fail.
// ---------------------------------------------------------------------------

const vars = env as unknown as Record<string, string>;

async function query<T = Record<string, any>>(url: string, text: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  try {
    return (await client.query(text, params)).rows as T[];
  } finally {
    await client.end();
  }
}
/** SQL as the OWNER of the shared test database / the dedicated test database. */
const shared = <T = Record<string, any>>(text: string, params: unknown[] = []) => query<T>(vars.OWNER_DATABASE_URL!, text, params);
const dedicated = <T = Record<string, any>>(text: string, params: unknown[] = []) => query<T>(vars.ENTERPRISE_OWNER_URL!, text, params);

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

let alice: Connection; // shared tier
let eve: Connection; // enterprise tier (dedicated database)

beforeAll(async () => {
  alice = await newConnection("alice");
  eve = await newConnection("eve");
  // An operator moves Eve's company to the enterprise tier BEFORE its first data call.
  await shared(`INSERT INTO step_09_test.tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')`, [eve.orgId]);
  await Promise.all([alice.callTool("describe_schema"), eve.callTool("describe_schema")]);
}, 120_000);

describe("routing: each company's queries reach the database for its tier", () => {
  it("sends the shared company to the shared database and the enterprise company to its own", async () => {
    expect(ok(await alice.callTool("describe_schema")).database).toBe("neondb");
    expect(ok(await eve.callTool("describe_schema")).database).toBe("stockroom_enterprise_test");
    expect(ok(await alice.callTool("get_company_settings"))).toMatchObject({ tier: "shared", database: "shared" });
    expect(ok(await eve.callTool("get_company_settings"))).toMatchObject({ tier: "enterprise", database: "HYPERDRIVE_ENTERPRISE" });
  });

  it("really keeps Eve's rows only in her dedicated database, and Alice's only in the shared one", async () => {
    const count = (db: typeof shared, org: string) => db<{ n: number }>(`SELECT count(*)::int AS n FROM step_09_test.customers WHERE org_id = $1`, [org]);
    expect((await count(dedicated, eve.orgId))[0]!.n).toBe(25);
    expect((await count(shared, eve.orgId))[0]!.n).toBe(0);
    expect((await count(shared, alice.orgId))[0]!.n).toBe(25);
    expect((await count(dedicated, alice.orgId))[0]!.n).toBe(0);
  });

  it("gives tools the same behaviour on both tiers (they do not know which they use)", async () => {
    const total = async (c: Connection) =>
      ok(await c.callTool("get_sales_summary", { by: "month", months: 24 })).totalRevenue as number;
    expect(await total(eve)).toBe(await total(alice));
    const created = ok(await eve.callTool("create_order", { customerId: 1, items: [{ productId: 1, quantity: 2 }] }));
    expect(created.orderId).toBe(321);
    expect((await dedicated(`SELECT 1 FROM step_09_test.orders WHERE org_id = $1 AND order_id = 321`, [eve.orgId])).length).toBe(1);
    expect((await shared(`SELECT 1 FROM step_09_test.orders WHERE org_id = $1 AND order_id = 321`, [eve.orgId])).length).toBe(0);
  });

  it("keeps an enterprise company's policies and their embeddings in its own database", async () => {
    ok(await eve.callTool("add_policy_document", { documentId: "vault", title: "Vault", text: "1. The quarterly audit of the dedicated vault happens in March." }));
    const found = ok(await eve.callTool("search_sales_policy", { question: "when is the quarterly audit of the vault" }));
    expect(found.passages[0]).toMatchObject({ document: "vault", line: 1 });
    expect((await dedicated(`SELECT 1 FROM step_09_test.policy_passages WHERE org_id = $1 AND document_id = 'vault'`, [eve.orgId])).length).toBe(1);
    expect((await shared(`SELECT 1 FROM step_09_test.policy_passages WHERE org_id = $1`, [eve.orgId])).length).toBe(0);
    expect(JSON.stringify(await alice.callTool("search_sales_policy", { question: "when is the quarterly audit of the vault" }))).not.toContain("vault");
  });

  it("fails closed when a company is assigned to a database the server does not know", async () => {
    const zed = await newConnection("zed");
    await shared(`INSERT INTO step_09_test.tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE')`, [zed.orgId]);
    const reply = await zed.rpc("tools/call", { name: "describe_schema", arguments: {} });
    expect(reply.status).toBe(503);
    expect(JSON.stringify(reply.body)).not.toMatch(/postgres|neon|password/i);
  });
});

describe("cross-tenant attempts: every one must fail", () => {
  it("guessed order ids: the same number is a different order in each company", async () => {
    const mine = ok(await alice.callTool("list_orders", { limit: 50 })).orders.map((o: any) => o.orderId);
    const hers = ok(await eve.callTool("list_orders", { limit: 50 })).orders.map((o: any) => o.orderId);
    // Both companies have orders numbered 1 to 320, but each sees only its own rows: change Eve's and Alice's do not move.
    await dedicated(`UPDATE step_09_test.orders SET order_date = '2001-01-01' WHERE org_id = $1 AND order_id = 5`, [eve.orgId]);
    const after = ok(await alice.callTool("list_orders", { limit: 50 })).orders.map((o: any) => o.orderId);
    expect(after).toEqual(mine);
    expect(hers.length).toBe(50);
  });

  it("an id that exists only in the other company looks exactly like one that exists nowhere", async () => {
    await dedicated(`INSERT INTO step_09_test.customers (org_id, customer_id, name, email, city) VALUES ($1, 777, 'Eve Only Ltd', 'only@eve.example', 'Karachi')`, [eve.orgId]);
    const fromAlice = await alice.callTool("create_order", { customerId: 777, items: [{ productId: 1, quantity: 1 }] });
    const nowhere = await alice.callTool("create_order", { customerId: 888, items: [{ productId: 1, quantity: 1 }] });
    expect(fromAlice.result.isError).toBe(true);
    expect(fromAlice.result.content[0].text.replace("777", "N")).toBe(nowhere.result.content[0].text.replace("888", "N"));
    expect(JSON.stringify(fromAlice)).not.toContain("Eve Only");
    // Eve, of course, can use it.
    expect(ok(await eve.callTool("list_customers", { search: "Eve Only" })).customers).toHaveLength(1);
    expect(ok(await alice.callTool("list_customers", { search: "Eve Only" })).customers).toHaveLength(0);
  });

  it("resource and prompt URIs: the only resources are the widget pages (code, not company data); there are no prompts", async () => {
    const listed = (await alice.rpc("resources/list")).body.result.resources.map((r: any) => r.uri).sort();
    expect(listed).toEqual(["ui://stockroom/order-form.html", "ui://stockroom/orders-table.html", "ui://stockroom/sales-chart.html"]);
    // Guessing another address, such as a note or an order, finds nothing.
    for (const uri of ["note://000000000000", "order://5", "ui://stockroom/orders-table.html/../x"]) {
      expect((await alice.rpc("resources/read", { uri })).body.error, uri).toBeTruthy();
    }
    for (const method of ["prompts/list", "prompts/get"]) {
      const reply = await alice.rpc(method, method === "prompts/get" ? { name: "summarize_notes" } : {});
      expect(reply.body.error ?? reply.body.result?.prompts ?? [], method).toBeTruthy();
      expect(reply.body.result?.prompts ?? []).toEqual([]);
    }
  });

  it("KV keys: each company's cached settings live under its own prefix, and no tool takes a key", async () => {
    await alice.callTool("get_company_settings");
    await eve.callTool("get_company_settings");
    const mine = await env.CACHE.list({ prefix: `org:${alice.orgId}:` });
    const hers = await env.CACHE.list({ prefix: `org:${eve.orgId}:` });
    expect(mine.keys.map((k) => k.name).sort()).toEqual([`org:${alice.orgId}:settings`, `org:${alice.orgId}:tier`]);
    expect(hers.keys.map((k) => k.name).sort()).toEqual([`org:${eve.orgId}:settings`, `org:${eve.orgId}:tier`]);
    // A prefix that is only the START of another company's id cannot be built: ids are checked and the ":" ends the id.
    const everything = await env.CACHE.list({ prefix: "org:" });
    for (const key of everything.keys) expect(key.name).toMatch(/^org:[A-Za-z0-9_-]+:[a-z]+/);
    const { tools } = (await alice.rpc("tools/list")).body.result;
    for (const tool of tools) {
      for (const name of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(name.toLowerCase(), `${tool.name}.${name}`).not.toMatch(/org|company|tenant|user(?!id)|owner|account|schema|table|sql|key|binding|database/);
      }
    }
  });

  it("a tool with its WHERE clause removed still sees only its own company (row-level security)", async () => {
    // In the shared database, Alice's company and the demo rows are all that exist for her, whatever the query says.
    const { forTenant } = await import("../../src/db");
    const config = { connectionString: vars.APP_DATABASE_URL!, schema: "step_09_test" };
    const orgs = await forTenant(config, alice.orgId, {}, (db) => db.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM orders`));
    expect(orgs).toEqual([{ org_id: alice.orgId }]);
    // In the dedicated database the same is true, and Alice's rows are not there at all.
    const dedicatedConfig = { connectionString: vars.ENTERPRISE_APP_URL!, schema: "step_09_test" };
    const eveOrgs = await forTenant(dedicatedConfig, eve.orgId, {}, (db) => db.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM orders`));
    expect(eveOrgs).toEqual([{ org_id: eve.orgId }]);
    const noCompany = await forTenant(dedicatedConfig, alice.orgId, { seed: false }, (db) => db.query(`SELECT * FROM orders`));
    expect(noCompany).toEqual([]);
  });

  it("switching to a company you do not belong to is refused at connect time, and no tool switches", async () => {
    const mallory = await signUp("Mallory", `mallory-${crypto.randomUUID().slice(0, 8)}@example.com`);
    // Mallory belongs only to her own company: pretending to choose Eve's fails (and so does Alice's).
    const attempt = await send("/api/auth/organization/set-active", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost" },
      body: JSON.stringify({ organizationId: eve.orgId }),
      cookie: mallory.cookie,
    });
    expect(attempt.status).toBeGreaterThanOrEqual(400);
    // Asking for Eve's company at connect time does not work either: Mallory belongs to one company, so that is the one her token names.
    const connection = await connect(mallory, { companyId: eve.orgId });
    expect(connection.orgId).not.toBe(eve.orgId);
    expect(connection.orgId).not.toBe(alice.orgId);
    // A token speaks for ONE company: list_my_companies says which, and tells the user to reconnect for another.
    const mine = ok(await alice.callTool("list_my_companies"));
    expect(mine.current).toBe(alice.orgId);
    expect(mine.companies.filter((c: any) => c.current)).toHaveLength(1);
    expect(JSON.stringify(mine)).not.toContain(eve.orgId);
    const text = (await alice.callTool("list_my_companies")).result.content[0].text;
    expect(text).not.toMatch(/switch to|set company/i);
  });

  it("a member of two companies sees both in list_my_companies, but each connection works in one", async () => {
    const bob = await signUp("Bob", `bob-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(alice.orgId, bob.userId, "member");
    const atAlices = await connect(bob, { companyId: alice.orgId });
    const listed = ok(await atAlices.callTool("list_my_companies"));
    expect(listed.companies).toHaveLength(2);
    expect(listed.companies.find((c: any) => c.current).id).toBe(alice.orgId);
    expect(listed.companies.find((c: any) => c.current).role).toBe("member");
    expect(JSON.stringify(await atAlices.callTool("list_my_companies"))).toContain("disconnect and connect again");
  });

  it("access after removal: a removed member is refused on the very next call, on both tiers", async () => {
    for (const company of [alice, eve]) {
      const person = await signUp("Leaver", `leaver-${crypto.randomUUID().slice(0, 8)}@example.com`);
      await addToCompany(company.orgId, person.userId, "member");
      const conn = await connect(person, { companyId: company.orgId });
      expect(ok(await conn.callTool("list_orders", { limit: 1 })).orders).toHaveLength(1);
      // The company's admin removes them with the tool.
      const removed = ok(await company.callTool("remove_member", { email: person.email }));
      expect(removed).toEqual({ email: person.email, removed: true });
      const after = await conn.rpc("tools/call", { name: "list_orders", arguments: {} });
      expect(after.status).toBe(403);
      expect((await conn.rpc("tools/list")).status).toBe(403);
    }
  });
});

describe("company tools", () => {
  it("lists my companies, with the role in each", async () => {
    const mine = ok(await alice.callTool("list_my_companies"));
    expect(mine.companies).toEqual([{ id: alice.orgId, name: expect.stringContaining("company"), role: "admin", current: true }]);
  });

  it("reads default settings, changes them as an admin, and clears the cache on update", async () => {
    const first = ok(await alice.callTool("get_company_settings"));
    expect(first).toMatchObject({ currency: "USD", fiscalYearStartMonth: 1, salesThreshold: 0 });
    expect(ok(await alice.callTool("get_company_settings")).source).toBe("cache");

    const updated = ok(await alice.callTool("update_company_settings", { currency: "PKR", fiscalYearStartMonth: 7 }));
    // The update cleared the cached copy, so this read came from the database ...
    expect(updated).toMatchObject({ currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 0, source: "database" });
    // ... and the next one from the cache again, with the NEW values.
    expect(ok(await alice.callTool("get_company_settings"))).toMatchObject({ currency: "PKR", fiscalYearStartMonth: 7, source: "cache" });
    // Only the settings that were given changed.
    const more = ok(await alice.callTool("update_company_settings", { salesThreshold: 500 }));
    expect(more).toMatchObject({ currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 500 });
    // Stored in the database, as the right company.
    const [row] = await shared<{ currency: string }>(`SELECT currency FROM step_09_test.company_settings WHERE org_id = $1`, [alice.orgId]);
    expect(row!.currency).toBe("PKR");
  });

  it("keeps each company's settings apart, including on the dedicated database", async () => {
    await eve.callTool("update_company_settings", { currency: "EUR" });
    expect(ok(await eve.callTool("get_company_settings")).currency).toBe("EUR");
    expect(ok(await alice.callTool("get_company_settings")).currency).toBe("PKR");
    expect((await dedicated(`SELECT 1 FROM step_09_test.company_settings WHERE org_id = $1`, [eve.orgId])).length).toBe(1);
    expect((await shared(`SELECT 1 FROM step_09_test.company_settings WHERE org_id = $1`, [eve.orgId])).length).toBe(0);
  });

  it("rejects bad settings", async () => {
    for (const args of [{}, { currency: "pkr" }, { currency: "DOLLARS" }, { fiscalYearStartMonth: 13 }, { fiscalYearStartMonth: 0 }, { salesThreshold: -1 }, { salesThreshold: "lots" }]) {
      expect(refused(await alice.callTool("update_company_settings", args)), JSON.stringify(args)).toBe(true);
    }
  });

  it("refuses the admin tools to a member with a 403-style error, and changes nothing", async () => {
    const bob = await signUp("Bob", `bob-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(alice.orgId, bob.userId, "member");
    const member = await connect(bob, { companyId: alice.orgId });
    for (const [tool, args] of [
      ["update_company_settings", { currency: "JPY" }],
      ["invite_member", { email: "new@example.com" }],
      ["remove_member", { email: alice.person.email }],
      ["list_company_members", {}],
    ] as const) {
      const reply = await member.callTool(tool, args);
      expect(reply.result.isError, tool).toBe(true);
      expect(reply.result.content[0].text, tool).toContain("403");
    }
    expect(ok(await alice.callTool("get_company_settings")).currency).not.toBe("JPY");
    // The admin is still there.
    expect(ok(await alice.callTool("list_company_members")).members.length).toBeGreaterThan(0);
  });

  it("invites a person who has no account yet: they join the company when they sign up with that email", async () => {
    const email = `newhire-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const invited = ok(await alice.callTool("invite_member", { email, role: "member" }));
    expect(invited).toEqual({ email, role: "member", status: "invited" });
    const person = await signUp("New Hire", email);
    const memberships = await env.AUTH_DB.prepare('SELECT "organizationId" AS org, "role" FROM "member" WHERE "userId" = ?1 ORDER BY "createdAt"').bind(person.userId).all();
    expect(memberships.results.map((r: any) => [r.org, r.role])).toContainEqual([alice.orgId, "member"]);
    expect(memberships.results).toHaveLength(2); // their own company, and Alice's
    // The invitation is used up: signing up does not add them twice.
    const left = await env.AUTH_DB.prepare('SELECT "status" FROM "invitation" WHERE "email" = ?1').bind(email).all();
    expect(left.results.map((r: any) => r.status)).toEqual(["accepted"]);
  });

  it("adds a person who already has an account straight away, and refuses a double add", async () => {
    const email = `existing-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const person = await signUp("Existing", email);
    expect(ok(await alice.callTool("invite_member", { email, role: "admin" })).status).toBe("added");
    const roles = (await env.AUTH_DB.prepare('SELECT "role" FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2').bind(person.userId, alice.orgId).first()) as any;
    expect(roles.role).toBe("admin");
    const again = await alice.callTool("invite_member", { email });
    expect(again.result.isError).toBe(true);
    expect(again.result.content[0].text).toContain("already");
  });

  it("does not use an expired invitation", async () => {
    const email = `late-${crypto.randomUUID().slice(0, 8)}@example.com`;
    ok(await alice.callTool("invite_member", { email }));
    await env.AUTH_DB.prepare('UPDATE "invitation" SET "expiresAt" = ?1 WHERE "email" = ?2').bind(new Date(Date.now() - 1000).toISOString(), email).run();
    const person = await signUp("Late", email);
    const count = await env.AUTH_DB.prepare('SELECT count(*) AS n FROM "member" WHERE "userId" = ?1').bind(person.userId).first<{ n: number }>();
    expect(count!.n).toBe(1);
  });

  it("rejects a bad email or role", async () => {
    for (const args of [{ email: "not-an-email" }, { email: "a@b.example", role: "owner" }, { email: "x".repeat(300) + "@b.example" }, {}]) {
      expect(refused(await alice.callTool("invite_member", args)), JSON.stringify(args).slice(0, 60)).toBe(true);
    }
  });

  it("removes a member, but never the last admin, and gives one answer for people it does not know", async () => {
    const solo = await newConnection("solo");
    const last = await solo.callTool("remove_member", { email: solo.person.email });
    expect(last.result.isError).toBe(true);
    expect(last.result.content[0].text).toContain("at least one admin");
    // A person who exists, but in another company, looks the same as one who does not exist at all.
    const other = await solo.callTool("remove_member", { email: alice.person.email });
    const nobody = await solo.callTool("remove_member", { email: "nobody@example.com" });
    expect(other.result.isError).toBe(true);
    expect(other.result.content[0].text.replace(alice.person.email, "X")).toBe(nobody.result.content[0].text.replace("nobody@example.com", "X"));
    // Alice's company is untouched.
    const stillThere = await env.AUTH_DB.prepare('SELECT 1 AS x FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2').bind(alice.person.userId, alice.orgId).first();
    expect(stillThere).toBeTruthy();
    // An admin can be removed when another admin remains.
    const second = await signUp("Second Admin", `second-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(solo.orgId, second.userId, "admin");
    expect(ok(await solo.callTool("remove_member", { email: second.email })).removed).toBe(true);
  });
});
