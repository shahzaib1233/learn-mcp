import { env } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index";
import { retryDelay } from "../src/queue";
import { forTenant } from "../src/db";
import { startImport, type ImportMessage } from "../src/imports";
import { connect, newConnection, signUp, type Connection } from "./helpers";

const vars = env as unknown as Record<string, string>;
const HEADER = "customer_email,product_name,quantity,order_date";

async function owner<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T[]> {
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
const failedText = (reply: any) => (reply.result?.isError ? (reply.result.content[0].text as string) : null);

/** Deliver messages to the consumer by hand, as the queue would, and say what the consumer did with each. */
async function deliver(queue: string, bodies: unknown[], attempts = 1) {
  const batch = createMessageBatch(queue, bodies.map((body, i) => ({ id: `m${i}-${crypto.randomUUID().slice(0, 6)}`, timestamp: new Date(), body, attempts })));
  const ctx = createExecutionContext();
  await worker.queue!(batch as never, env as never, ctx as never);
  return getQueueResult(batch, ctx);
}

/** Wait for an import to finish (the queue runs it in the background), asking get_import_status as a person would. */
async function waitFinished(c: Connection, importId: string, maxMs = 150_000) {
  const stop = Date.now() + maxMs;
  let last: any;
  while (Date.now() < stop) {
    last = ok(await c.callTool("get_import_status", { importId }));
    if (last.finished) return last;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`The import did not finish in time: ${JSON.stringify(last)}`);
}

const row = (email: string, product: string, quantity: string | number, date = "") => `${email},${product},${quantity},${date}`;
const csv = (...rows: string[]) => [HEADER, ...rows].join("\n");

let alice: Connection; // admin of her company
let eve: Connection;
let aliceCustomer: string;
beforeAll(async () => {
  alice = await newConnection("alice");
  eve = await newConnection("eve");
  await Promise.all([alice.callTool("describe_schema"), eve.callTool("describe_schema")]);
  aliceCustomer = (await owner<{ email: string }>(`SELECT email FROM step_12_test.customers WHERE org_id = $1 AND customer_id = 1`, [alice.orgId]))[0]!.email;
}, 180_000);

describe("the tools", () => {
  it("are listed with honest annotations", async () => {
    const { tools } = (await alice.rpc("tools/list")).body.result;
    const byName = Object.fromEntries(tools.map((t: any) => [t.name, t]));
    expect(byName.bulk_import_orders.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    expect(byName.get_import_status.annotations.readOnlyHint).toBe(true);
    expect(byName.bulk_import_orders.description).toMatch(/background/);
    expect(byName.bulk_import_orders.description).toMatch(/get_import_status/);
    expect(byName.bulk_import_orders.description).toMatch(/header must be|first line must be exactly/i);
  });

  it("let only admins import: a member gets a 403-style error and nothing is recorded", async () => {
    const bob = await signUp("Bob", `bob-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(alice.orgId, bob.userId, "member");
    const member = await connect(bob, { companyId: alice.orgId });
    const reply = await member.callTool("bulk_import_orders", { csv: csv(row(aliceCustomer, "Black Tea 450g", 1)) });
    expect(failedText(reply)).toContain("403");
    const [{ n }] = await owner(`SELECT count(*)::int AS n FROM step_12_test.imports WHERE org_id = $1`, [alice.orgId]);
    expect(n).toBe(0);
  });

  it("refuse a bad CSV before anything is queued, saying what to fix", async () => {
    const cases: [string, RegExp][] = [
      ["customer,product,qty\nx,y,1\n", /header must be exactly/],
      [`${HEADER}\n`, /no orders/],
      ["            \n\n", /too short|empty/],
      [`${HEADER}\na@b.co,"Tea,1,\n`, /never closed/],
      [csv(...Array.from({ length: 501 }, (_, i) => row(`c${i}@x.co`, "Tea", 1))), /501 orders; the most allowed is 500/],
    ];
    for (const [text, message] of cases) {
      const reply = await alice.callTool("bulk_import_orders", { csv: text });
      const problem = failedText(reply) ?? JSON.stringify(reply.error ?? "");
      expect(problem, text.slice(0, 30)).toMatch(message);
    }
    const [{ n }] = await owner(`SELECT count(*)::int AS n FROM step_12_test.imports WHERE org_id = $1`, [alice.orgId]);
    expect(n).toBe(0);
  });

  it("refuse a status request for an id that is not one of yours, the same as one that does not exist", async () => {
    const nowhere = failedText(await alice.callTool("get_import_status", { importId: "0".repeat(32) }));
    expect(nowhere).toContain("You have no import");
    const bad = await alice.callTool("get_import_status", { importId: "not-an-id" });
    expect(bad.error ?? (bad.result?.isError ? 1 : null)).toBeTruthy();
  });
});

describe("an import, start to finish (the real queue)", () => {
  let importId: string;
  const emailOf = (n: number) => `n${n}@x.co`;

  it("answers at once with an id, and creates no order until the queue has run", async () => {
    const [{ before }] = await owner(`SELECT count(*)::int AS before FROM step_12_test.orders WHERE org_id = $1`, [alice.orgId]);
    const started = ok(
      await alice.callTool("bulk_import_orders", {
        csv: csv(
          row(aliceCustomer, "Black Tea 450g", 3, "2026-11-01"),
          row(aliceCustomer, "Sugar 1kg", 2),
          row("nobody@nowhere.example", "Sugar 1kg", 1),
          row(aliceCustomer, "Unicorn Food", 1),
          row(aliceCustomer, "Sugar 1kg", 0),
          row("not-an-email", "Sugar 1kg", 1),
          row(aliceCustomer, "Sugar 1kg", 1, "2026-02-31"),
          `${aliceCustomer},Sugar 1kg`,
        ),
      }),
    );
    importId = started.importId;
    expect(started).toMatchObject({ rows: 8, batches: 1, alreadyImported: false });
    expect(importId).toMatch(/^[a-f0-9]{32}$/);
    // The tool answered before the orders were made: whatever the count is now, the import row exists and is not finished by magic.
    const [{ rowsKnown }] = await owner(`SELECT count(*)::int AS "rowsKnown" FROM step_12_test.imports WHERE org_id = $1 AND import_id = $2`, [alice.orgId, importId]);
    expect(rowsKnown).toBe(1);
    expect(before).toBe(320);
  });

  it("finishes in the background and reports what was done and what failed, with the reason for each", async () => {
    const status = await waitFinished(alice, importId);
    expect(status).toMatchObject({ status: "finished", finished: true, totalRows: 8, done: 2, failed: 6, notYetProcessed: 0 });
    const reasons = Object.fromEntries(status.failures.map((f: any) => [f.row, f.reason as string]));
    expect(reasons[3]).toContain("no customer with the email nobody@nowhere.example");
    expect(reasons[4]).toContain('no product named "Unicorn Food"');
    expect(reasons[5]).toContain("whole number from 1 to 1000");
    expect(reasons[6]).toContain("not an email address");
    expect(reasons[7]).toContain("not a real date");
    expect(reasons[8]).toContain("2 fields; every line needs 4");
    expect(status.moreFailures).toBe(0);
    expect((await alice.callTool("get_import_status", { importId })).result.content[0].text).toContain("Import finished: 2 done, 6 failed of 8.");
  });

  it("made the two good orders properly: current prices, the given date or today, in this company only", async () => {
    const orders = await owner(
      `SELECT o.order_id, o.order_date::text AS date, o.request_id, i.quantity, i.unit_price::float8 AS price, p.name, p.list_price::float8 AS list
       FROM step_12_test.orders o JOIN step_12_test.order_items i USING (org_id, order_id) JOIN step_12_test.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
       WHERE o.org_id = $1 AND o.request_id LIKE $2 ORDER BY o.order_id`,
      [alice.orgId, `i${importId}r%`],
    );
    expect(orders.map((o) => [o.name, o.quantity, o.date === "2026-11-01" ? "given" : "today"])).toEqual([["Black Tea 450g", 3, "given"], ["Sugar 1kg", 2, "today"]]);
    for (const o of orders) expect(o.price).toBe(o.list);
    expect(orders.map((o) => o.order_id)).toEqual([321, 322]);
    expect(orders[0]!.request_id).toBe(`i${importId}r1`);
    const [{ n }] = await owner(`SELECT count(*)::int AS n FROM step_12_test.orders WHERE org_id = $1`, [alice.orgId]);
    expect(n).toBe(322);
  });

  it("returns the first import when the very same CSV is sent again, and makes no new orders", async () => {
    const again = ok(
      await alice.callTool("bulk_import_orders", {
        csv: csv(
          row(aliceCustomer, "Black Tea 450g", 3, "2026-11-01"),
          row(aliceCustomer, "Sugar 1kg", 2),
          row("nobody@nowhere.example", "Sugar 1kg", 1),
          row(aliceCustomer, "Unicorn Food", 1),
          row(aliceCustomer, "Sugar 1kg", 0),
          row("not-an-email", "Sugar 1kg", 1),
          row(aliceCustomer, "Sugar 1kg", 1, "2026-02-31"),
          `${aliceCustomer},Sugar 1kg`,
        ).replaceAll("\n", "\r\n"),
      }),
    );
    expect(again).toMatchObject({ importId, alreadyImported: true, rows: 8 });
    const [{ n }] = await owner(`SELECT count(*)::int AS n FROM step_12_test.orders WHERE org_id = $1`, [alice.orgId]);
    expect(n).toBe(322);
  });

  it("splits a big file into batches of 50 and counts every row exactly once", async () => {
    const lines = Array.from({ length: 120 }, (_, i) => row(aliceCustomer, "Sugar 1kg", (i % 5) + 1, `2026-10-${String((i % 28) + 1).padStart(2, "0")}`));
    const started = ok(await alice.callTool("bulk_import_orders", { csv: csv(...lines) }));
    expect(started).toMatchObject({ rows: 120, batches: 3 });
    const status = await waitFinished(alice, started.importId);
    expect(status).toMatchObject({ totalRows: 120, done: 120, failed: 0, finished: true });
    const rows = await owner(`SELECT count(*)::int AS n, count(DISTINCT row_number)::int AS d FROM step_12_test.import_rows WHERE org_id = $1 AND import_id = $2`, [alice.orgId, started.importId]);
    expect(rows[0]).toEqual({ n: 120, d: 120 });
    // Every order number is unique and the numbering has no gaps (the company's orders are numbered one after another).
    const ids = await owner(`SELECT min(order_id)::int AS lo, max(order_id)::int AS hi, count(*)::int AS n FROM step_12_test.orders WHERE org_id = $1`, [alice.orgId]);
    expect(ids[0]).toEqual({ lo: 1, hi: 442, n: 442 });
  });

  it("summarizes many failures instead of listing them all", async () => {
    const lines = Array.from({ length: 25 }, (_, i) => row(`ghost${i}@nowhere.example`, "Sugar 1kg", 1));
    const started = ok(await alice.callTool("bulk_import_orders", { csv: csv(...lines) }));
    const status = await waitFinished(alice, started.importId);
    expect(status).toMatchObject({ done: 0, failed: 25 });
    expect(status.failures).toHaveLength(10);
    expect(status.moreFailures).toBe(15);
    const text = (await alice.callTool("get_import_status", { importId: started.importId })).result.content[0].text as string;
    expect(text).toContain("and 15 more failed line(s)");
    expect(text.length).toBeLessThan(2500);
  });

  it("keeps imports apart: another company never sees the status, or the orders", async () => {
    expect(failedText(await eve.callTool("get_import_status", { importId }))).toContain("You have no import");
    const [{ n }] = await owner(`SELECT count(*)::int AS n FROM step_12_test.orders WHERE org_id = $1`, [eve.orgId]);
    expect(n).toBe(320);
  });

  it("shows only your own imports, even to another admin of the same company", async () => {
    const dan = await signUp("Dan", `dan-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(alice.orgId, dan.userId, "admin");
    const other = await connect(dan, { companyId: alice.orgId });
    expect(failedText(await other.callTool("get_import_status", { importId }))).toContain("You have no import");
  });
});

describe("the consumer, one message at a time", () => {
  let carol: Connection;
  let message: ImportMessage;
  let customerEmail: string;

  /** Record an import and get its message, as the tool would, without putting it on the real queue. */
  async function prepare(who: Connection, rows: string[]) {
    const config = { connectionString: vars.APP_DATABASE_URL!, schema: "step_12_test" };
    const ctx = { orgId: who.orgId, userId: who.person.userId, role: "admin" as const, tier: "shared" as const };
    const started = await forTenant(config, who.orgId, { write: true }, (q) => startImport(q, ctx, crypto.randomUUID().replaceAll("-", ""), csv(...rows)));
    return started;
  }

  beforeAll(async () => {
    carol = await newConnection("carol");
    await carol.callTool("describe_schema");
    customerEmail = (await owner<{ email: string }>(`SELECT email FROM step_12_test.customers WHERE org_id = $1 AND customer_id = 3`, [carol.orgId]))[0]!.email;
  }, 120_000);

  it("puts every message in the tenant envelope: company, user and request, and nothing else", async () => {
    const started = await prepare(carol, [row(customerEmail, "Sugar 1kg", 1), row(customerEmail, "Sugar 1kg", 2)]);
    expect(started.messages).toHaveLength(1);
    message = started.messages[0]!;
    expect(message.envelope).toEqual({ orgId: carol.orgId, userId: carol.person.userId, requestId: expect.stringMatching(/^[a-f0-9]{32}$/) });
    expect(Object.keys(message.envelope).sort()).toEqual(["orgId", "requestId", "userId"]);
    expect(JSON.stringify(message)).not.toMatch(/role|token|password|secret/i);
  });

  it("does a batch once, and does nothing the second time it is delivered (at-least-once delivery)", async () => {
    const first = await deliver("order-imports", [message]);
    expect(first.explicitAcks).toHaveLength(1);
    expect(first.retryMessages).toHaveLength(0);
    const count = async () => (await owner(`SELECT count(*)::int AS n FROM step_12_test.orders WHERE org_id = $1 AND request_id LIKE $2`, [carol.orgId, `i${message.importId}r%`]))[0]!.n;
    expect(await count()).toBe(2);
    const [{ total }] = await owner(`SELECT count(*)::int AS total FROM step_12_test.orders WHERE org_id = $1`, [carol.orgId]);

    const second = await deliver("order-imports", [message]);
    expect(second.explicitAcks).toHaveLength(1);
    expect(await count()).toBe(2);
    const [{ total: after }] = await owner(`SELECT count(*)::int AS total FROM step_12_test.orders WHERE org_id = $1`, [carol.orgId]);
    expect(after).toBe(total);
    const [{ rows }] = await owner(`SELECT count(*)::int AS rows FROM step_12_test.import_rows WHERE org_id = $1 AND import_id = $2`, [carol.orgId, message.importId]);
    expect(rows).toBe(2);
  });

  it("handles the same message twice at the same moment without making a duplicate", async () => {
    const started = await prepare(carol, [row(customerEmail, "Sugar 1kg", 3), row(customerEmail, "Sugar 1kg", 4), row(customerEmail, "Sugar 1kg", 5)]);
    const [a, b] = await Promise.all([deliver("order-imports", [started.messages[0]]), deliver("order-imports", [started.messages[0]])]);
    expect(a.explicitAcks.length + a.retryMessages.length).toBe(1);
    expect(b.explicitAcks.length + b.retryMessages.length).toBe(1);
    const [{ n }] = await owner(`SELECT count(*)::int AS n FROM step_12_test.orders WHERE org_id = $1 AND request_id LIKE $2`, [carol.orgId, `i${started.importId}r%`]);
    expect(n).toBe(3);
  });

  it("drops a message that is not our shape, with no retry and no change", async () => {
    const [{ before }] = await owner(`SELECT count(*)::int AS before FROM step_12_test.orders`);
    const result = await deliver("order-imports", ["just text", null, {}, { ...message, rows: [] }, { ...message, extra: "field" }.rows ? { envelope: message.envelope, importId: "short", batch: 0, rows: message.rows } : null, { ...message, envelope: { ...message.envelope, role: "admin" } }]);
    expect(result.explicitAcks).toHaveLength(6);
    expect(result.retryMessages).toHaveLength(0);
    const [{ after }] = await owner(`SELECT count(*)::int AS after FROM step_12_test.orders`);
    expect(after).toBe(before);
  });

  it("drops a message whose envelope names a company or a person that does not own the import", async () => {
    const started = await prepare(carol, [row(customerEmail, "Sugar 1kg", 11)]);
    const [{ before }] = await owner(`SELECT count(*)::int AS before FROM step_12_test.orders WHERE org_id = $1`, [carol.orgId]);
    const forged = [
      { ...started.messages[0]!, envelope: { ...started.messages[0]!.envelope, userId: "someone-else" } },
      { ...started.messages[0]!, envelope: { ...started.messages[0]!.envelope, orgId: alice.orgId } },
      { ...started.messages[0]!, importId: "f".repeat(32) },
    ];
    const result = await deliver("order-imports", forged);
    expect(result.explicitAcks).toHaveLength(3);
    const [{ after }] = await owner(`SELECT count(*)::int AS after FROM step_12_test.orders WHERE org_id = $1`, [carol.orgId]);
    expect(after).toBe(before);
    // Nothing was written for Alice's company either.
    expect((await owner(`SELECT 1 FROM step_12_test.import_rows WHERE import_id = $1`, [started.importId])).length).toBe(0);
  });

  it("stops an import whose person has since left the company, marks it refused with the reason, and creates nothing", async () => {
    const leaver = await signUp("Leaver", `leaver-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(carol.orgId, leaver.userId, "admin");
    const conn = await connect(leaver, { companyId: carol.orgId });
    const started = await prepare(conn, [row(customerEmail, "Sugar 1kg", 12), row(customerEmail, "Sugar 1kg", 13)]);
    expect(started.messages).toHaveLength(1);
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2').bind(leaver.userId, carol.orgId).run();
    const result = await deliver("order-imports", started.messages);
    expect(result.explicitAcks).toHaveLength(1);
    expect(result.retryMessages).toHaveLength(0);
    const [imp] = await owner(`SELECT status, refused_reason FROM step_12_test.imports WHERE org_id = $1 AND import_id = $2`, [carol.orgId, started.importId]);
    expect(imp).toMatchObject({ status: "refused" });
    expect(imp!.refused_reason).toContain("no longer a member");
    expect((await owner(`SELECT 1 FROM step_12_test.orders WHERE org_id = $1 AND request_id LIKE $2`, [carol.orgId, `i${started.importId}r%`])).length).toBe(0);
  });

  it("stops the REST of a big import when the person is removed part-way: the first batch is kept, the others are refused", async () => {
    const mid = await signUp("Mid", `mid-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(carol.orgId, mid.userId, "admin");
    const conn = await connect(mid, { companyId: carol.orgId });
    const lines = Array.from({ length: 120 }, (_, i) => row(customerEmail, "Sugar 1kg", 20 + (i % 5), `2026-09-${String((i % 28) + 1).padStart(2, "0")}`));
    const started = await prepare(conn, lines);
    expect(started.messages).toHaveLength(3);
    const made = async () =>
      (await owner(`SELECT count(*)::int AS n FROM step_12_test.orders WHERE org_id = $1 AND request_id LIKE $2`, [carol.orgId, `i${started.importId}r%`]))[0]!.n;
    // Batch 1 runs while the person is still an admin...
    expect((await deliver("order-imports", [started.messages[0]])).explicitAcks).toHaveLength(1);
    expect(await made()).toBe(50);
    // ...then they are removed, and the remaining batches are refused instead of written.
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2').bind(mid.userId, carol.orgId).run();
    expect((await deliver("order-imports", [started.messages[1], started.messages[2]])).explicitAcks).toHaveLength(2);
    expect(await made()).toBe(50);
    const [imp] = await owner(`SELECT status, refused_reason FROM step_12_test.imports WHERE org_id = $1 AND import_id = $2`, [carol.orgId, started.importId]);
    expect(imp).toMatchObject({ status: "refused" });
    expect(imp!.refused_reason).toContain("no longer a member");
  });

  it("stops an import whose person has been demoted from admin, and says so in the status", async () => {
    const demoted = await signUp("Demoted", `demoted-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(carol.orgId, demoted.userId, "admin");
    const conn = await connect(demoted, { companyId: carol.orgId });
    const started = ok(await conn.callTool("bulk_import_orders", { csv: csv(row(customerEmail, "Sugar 1kg", 17)) }));
    // (In the real queue the consumer may already have run: make a second import that has not run yet instead.)
    const second = await prepare(conn, [row(customerEmail, "Sugar 1kg", 14)]);
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = \'member\' WHERE "userId" = ?1 AND "organizationId" = ?2').bind(demoted.userId, carol.orgId).run();
    const result = await deliver("order-imports", second.messages);
    expect(result.explicitAcks).toHaveLength(1);
    expect(started.importId).toBeTruthy();
    const status = ok(await conn.callTool("get_import_status", { importId: second.importId }));
    expect(status).toMatchObject({ status: "refused", finished: true, done: 0 });
    expect(status.refusedReason).toContain("no longer an admin");
    expect((await conn.callTool("get_import_status", { importId: second.importId })).result.content[0].text).toContain("Stopped:");
  });

  it("does not touch an import that is already refused", async () => {
    const stopped = await prepare(carol, [row(customerEmail, "Sugar 1kg", 15)]);
    expect(stopped.messages).toHaveLength(1);
    await owner(`UPDATE step_12_test.imports SET status = 'refused', refused_reason = 'stopped by a test' WHERE org_id = $1 AND import_id = $2`, [carol.orgId, stopped.importId]);
    await deliver("order-imports", stopped.messages);
    expect((await owner(`SELECT 1 FROM step_12_test.orders WHERE org_id = $1 AND request_id LIKE $2`, [carol.orgId, `i${stopped.importId}r%`])).length).toBe(0);
  });

  it("retries, with a delay, when the infrastructure fails (here: the company's database cannot be found)", async () => {
    // (No tool call first: the router caches a company's tier, and this company must not be cached as shared.)
    const lost = await newConnection("lost");
    const started = await prepare(lost, [row(customerEmail, "Sugar 1kg", 16)]);
    // Point the company at a database the server does not know: the router refuses, which is an infrastructure failure.
    await owner(`INSERT INTO step_12_test.tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE')`, [lost.orgId]);
    const first = await deliver("order-imports", started.messages, 1);
    expect(first.explicitAcks).toHaveLength(0);
    expect(first.retryMessages).toHaveLength(1);
    // The delay grows with each attempt: 5, 10, 20, 40, then 60 seconds at most.
    expect([1, 2, 3, 4, 5, 9].map(retryDelay)).toEqual([5, 10, 20, 40, 60, 60]);
  });
});

describe("the dead-letter queue", () => {
  it("marks the rows of a batch that could not be processed as failed, so the import can finish", async () => {
    const gina = await newConnection("gina");
    await gina.callTool("describe_schema");
    const email = (await owner<{ email: string }>(`SELECT email FROM step_12_test.customers WHERE org_id = $1 AND customer_id = 4`, [gina.orgId]))[0]!.email;
    const config = { connectionString: vars.APP_DATABASE_URL!, schema: "step_12_test" };
    const ctx = { orgId: gina.orgId, userId: gina.person.userId, role: "admin" as const, tier: "shared" as const };
    const started = await forTenant(config, gina.orgId, { write: true }, (q) => startImport(q, ctx, "dlq0000000001", csv(row(email, "Sugar 1kg", 1), row(email, "Sugar 1kg", 2))));
    const result = await deliver("order-imports-dlq", started.messages);
    expect(result.explicitAcks).toHaveLength(1);
    const status = ok(await gina.callTool("get_import_status", { importId: started.importId }));
    expect(status).toMatchObject({ finished: true, done: 0, failed: 2 });
    expect(status.failures[0].reason).toMatch(/could not be processed after several tries/);
    // Delivered again: nothing doubles.
    await deliver("order-imports-dlq", started.messages);
    expect(ok(await gina.callTool("get_import_status", { importId: started.importId })).failed).toBe(2);
  });

  it("ignores a dead letter that does not belong to the company and person it names, or is not our shape", async () => {
    const started = await (async () => {
      const config = { connectionString: vars.APP_DATABASE_URL!, schema: "step_12_test" };
      const ctx = { orgId: alice.orgId, userId: alice.person.userId, role: "admin" as const, tier: "shared" as const };
      return forTenant(config, alice.orgId, { write: true }, (q) => startImport(q, ctx, "dlq0000000002", csv(row(aliceCustomer, "Sugar 1kg", 9))));
    })();
    const forged = { ...started.messages[0]!, envelope: { ...started.messages[0]!.envelope, userId: "someone-else" } };
    const result = await deliver("order-imports-dlq", [forged, "junk", { envelope: 1 }]);
    expect(result.explicitAcks).toHaveLength(3);
    expect((await owner(`SELECT 1 FROM step_12_test.import_rows WHERE import_id = $1`, [started.importId])).length).toBe(0);
  });
});
