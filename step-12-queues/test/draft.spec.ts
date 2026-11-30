import { env } from "cloudflare:workers";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { RATE_LIMIT } from "../src/user-state";
import { tenantObjectName } from "../src/tenant";
import { newConnection, type Connection } from "./helpers";

// The draft order tools and the rate limit, end to end: sign-in, the Durable Object, and the real database.

const vars = env as unknown as Record<string, string>;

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

const ok = (reply: any) => {
  expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
  return reply.result.structuredContent;
};
const failed = (reply: any) => (reply.result?.isError ? (reply.result.content[0].text as string) : null);
const objectFor = (c: Connection) => env.USER_STATE.get(env.USER_STATE.idFromName(tenantObjectName({ orgId: c.orgId, userId: c.person.userId, role: "admin" })));

let alice: Connection;
let eve: Connection;
beforeAll(async () => {
  alice = await newConnection("alice");
  eve = await newConnection("eve");
  await Promise.all([alice.callTool("describe_schema"), eve.callTool("describe_schema")]);
}, 180_000);

describe("building an order over several calls", () => {
  it("lists the four draft tools with honest annotations", async () => {
    const { tools } = (await alice.rpc("tools/list")).body.result;
    const byName = Object.fromEntries(tools.map((t: any) => [t.name, t]));
    expect(byName.view_draft.annotations.readOnlyHint).toBe(true);
    expect(byName.add_to_draft.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.clear_draft.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
    expect(byName.submit_draft.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    for (const name of ["add_to_draft", "view_draft", "clear_draft", "submit_draft"]) expect(byName[name].description.length).toBeGreaterThan(80);
    expect(byName.submit_draft.description).toMatch(/view_draft first/);
  });

  it("starts empty", async () => {
    const view = ok(await alice.callTool("view_draft"));
    expect(view).toEqual({ empty: true, lines: [], total: 0 });
    expect((await alice.callTool("view_draft")).result.content[0].text).toContain("add_to_draft");
  });

  it("adds products over separate calls, adds up a repeated product, and shows names and prices", async () => {
    const first = ok(await alice.callTool("add_to_draft", { customerId: 1, productId: 1, quantity: 2 }));
    expect(first).toMatchObject({ added: { productId: 1, quantity: 2 }, lineCount: 1, totalQuantity: 2 });
    ok(await alice.callTool("add_to_draft", { customerId: 1, productId: 2 }));
    ok(await alice.callTool("add_to_draft", { customerId: 1, productId: 1, quantity: 3 }));
    const view = ok(await alice.callTool("view_draft"));
    expect(view.empty).toBe(false);
    expect(view.customerId).toBe(1);
    expect(view.customer).toBe("Bahawalpur Bazaar");
    expect(view.lines.map((l: any) => [l.productId, l.quantity])).toEqual([[1, 5], [2, 1]]);
    expect(view.lines[0].product).toEqual(expect.any(String));
    expect(view.total).toBeCloseTo(view.lines.reduce((s: number, l: any) => s + l.unitPrice * l.quantity, 0), 2);
    expect(view.lastChanged).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("nothing is ordered until the draft is submitted", async () => {
    const [{ n }] = await owner(`SELECT count(*)::int AS n FROM step_12_test.orders WHERE org_id = $1`, [alice.orgId]);
    expect(n).toBe(320);
  });

  it("refuses a second customer, an unknown customer and an unknown product, with messages that say what to do", async () => {
    expect(failed(await alice.callTool("add_to_draft", { customerId: 2, productId: 1 }))).toContain("clear_draft");
    expect(failed(await alice.callTool("add_to_draft", { customerId: 9999, productId: 1 }))).toContain("list_customers");
    expect(failed(await alice.callTool("add_to_draft", { customerId: 1, productId: 9999 }))).toContain("list_products");
    // None of those changed the draft.
    expect(ok(await alice.callTool("view_draft")).lines.map((l: any) => l.productId)).toEqual([1, 2]);
  });

  it("refuses bad input at the door", async () => {
    for (const args of [{}, { customerId: 1 }, { customerId: 1, productId: 1, quantity: 0 }, { customerId: 1, productId: 1, quantity: 1001 }, { customerId: 1.5, productId: 1 }, { customerId: "1", productId: 1 }]) {
      const reply = await alice.callTool("add_to_draft", args);
      expect(reply.error ?? (reply.result?.isError ? 1 : null), JSON.stringify(args)).toBeTruthy();
    }
  });

  it("submits the draft as one order with the current prices, and clears the draft after", async () => {
    const before = ok(await alice.callTool("view_draft"));
    const receipt = ok(await alice.callTool("submit_draft"));
    expect(receipt).toMatchObject({ orderId: 321, customer: "Bahawalpur Bazaar" });
    expect(receipt.replayed).toBeUndefined();
    expect(receipt.lines.map((l: any) => [l.productId, l.quantity])).toEqual([[1, 5], [2, 1]]);
    expect(receipt.total).toBeCloseTo(before.total, 2);
    expect(ok(await alice.callTool("view_draft")).empty).toBe(true);
    const rows = await owner(`SELECT order_id, request_id FROM step_12_test.orders WHERE org_id = $1 AND order_id = 321`, [alice.orgId]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.request_id).toMatch(/^[a-f0-9]{32}$/);
  });

  it("has nothing to submit the second time", async () => {
    expect(failed(await alice.callTool("submit_draft"))).toContain("no draft");
  });

  it("clears a draft, says so, and lets a new one start for another customer", async () => {
    ok(await alice.callTool("add_to_draft", { customerId: 3, productId: 4, quantity: 2 }));
    expect(ok(await alice.callTool("clear_draft"))).toEqual({ cleared: true });
    expect(ok(await alice.callTool("clear_draft"))).toEqual({ cleared: false });
    ok(await alice.callTool("add_to_draft", { customerId: 4, productId: 5 }));
    expect(ok(await alice.callTool("view_draft")).customerId).toBe(4);
    ok(await alice.callTool("clear_draft"));
  });
});

describe("submitting twice never makes two orders", () => {
  it("returns the first order when the draft is submitted again after a failure to clear it", async () => {
    ok(await alice.callTool("add_to_draft", { customerId: 5, productId: 6, quantity: 2 }));
    const first = ok(await alice.callTool("submit_draft"));
    // Pretend the draft could not be cleared: put the very same draft (same submission id) back.
    const stub = objectFor(alice);
    const sameSubmission = await owner<{ request_id: string }>(`SELECT request_id FROM step_12_test.orders WHERE org_id = $1 AND order_id = $2`, [alice.orgId, first.orderId]);
    const { runInDurableObject } = await import("cloudflare:test");
    await runInDurableObject(stub, async (_i, state) => {
      await state.storage.put("draft", { submissionId: sameSubmission[0]!.request_id, customerId: 5, items: [{ productId: 6, quantity: 2 }], createdAt: Date.now(), updatedAt: Date.now() });
    });
    const again = ok(await alice.callTool("submit_draft"));
    expect(again.orderId).toBe(first.orderId);
    expect(again.replayed).toBe(true);
    expect(again.total).toBe(first.total);
    expect(again.lines).toEqual(first.lines);
    const [{ n }] = await owner(`SELECT count(*)::int AS n FROM step_12_test.orders WHERE org_id = $1 AND request_id = $2`, [alice.orgId, sameSubmission[0]!.request_id]);
    expect(n).toBe(1);
    expect(ok(await alice.callTool("view_draft")).empty).toBe(true);
  });

  it("two submits at the same moment make one order", async () => {
    ok(await alice.callTool("add_to_draft", { customerId: 6, productId: 7, quantity: 1 }));
    const [a, b] = await Promise.all([alice.callTool("submit_draft"), alice.callTool("submit_draft")]);
    const results = [a, b].map((r) => r.result);
    const created = results.filter((r) => !r.isError);
    expect(created.length).toBeGreaterThanOrEqual(1);
    const ids = new Set(created.map((r) => r.structuredContent.orderId));
    expect(ids.size).toBe(1);
  });

  it("refuses a request id that does not look right, at the database", async () => {
    await expect(owner(`INSERT INTO step_12_test.orders (org_id, order_id, customer_id, order_date, request_id) VALUES ($1, 99999, 1, now(), 'bad id!')`, [alice.orgId])).rejects.toThrow();
  });
});

describe("a draft that cannot be ordered is kept", () => {
  it("keeps the draft when a product has disappeared, and says which problem to fix", async () => {
    ok(await alice.callTool("add_to_draft", { customerId: 7, productId: 9, quantity: 1 }));
    ok(await alice.callTool("add_to_draft", { customerId: 7, productId: 10, quantity: 1 }));
    // Behind the server's back, product 10 is retired (it has no orders in this company's copy once its lines are removed).
    await owner(`DELETE FROM step_12_test.order_items WHERE org_id = $1 AND product_id = 10`, [alice.orgId]);
    await owner(`DELETE FROM step_12_test.products WHERE org_id = $1 AND product_id = 10`, [alice.orgId]);
    const message = failed(await alice.callTool("submit_draft"));
    expect(message).toContain("product 10");
    const view = ok(await alice.callTool("view_draft"));
    expect(view.empty).toBe(false);
    expect(view.lines.find((l: any) => l.productId === 10).product).toContain("no longer exists");
    ok(await alice.callTool("clear_draft"));
  });
});

describe("each user has their own draft", () => {
  it("never shows one company's draft to another, and never mixes two users' state", async () => {
    ok(await alice.callTool("add_to_draft", { customerId: 8, productId: 11, quantity: 4 }));
    expect(ok(await eve.callTool("view_draft")).empty).toBe(true);
    ok(await eve.callTool("add_to_draft", { customerId: 9, productId: 12, quantity: 1 }));
    expect(ok(await alice.callTool("view_draft")).customerId).toBe(8);
    expect(ok(await eve.callTool("view_draft")).customerId).toBe(9);
    // Their objects are different, named from company and user.
    expect(objectFor(alice).id.toString()).not.toBe(objectFor(eve).id.toString());
    expect((await objectFor(alice).getDraft())!.items).toEqual([{ productId: 11, quantity: 4 }]);
    expect((await objectFor(eve).getDraft())!.items).toEqual([{ productId: 12, quantity: 1 }]);
    ok(await alice.callTool("clear_draft"));
    ok(await eve.callTool("clear_draft"));
  });

  it("names the object from the verified token: no tool takes a user or company, so nothing can point at another's", async () => {
    const { tools } = (await alice.rpc("tools/list")).body.result;
    for (const name of ["add_to_draft", "view_draft", "clear_draft", "submit_draft"]) {
      const tool = tools.find((t: any) => t.name === name);
      for (const prop of Object.keys(tool.inputSchema.properties ?? {})) expect(prop, `${name}.${prop}`).not.toMatch(/org|company|tenant|user|owner|object|name/i);
    }
  });

  it("two calls at once for the same product add up correctly", async () => {
    const calls = await Promise.all(Array.from({ length: 5 }, () => eve.callTool("add_to_draft", { customerId: 1, productId: 13, quantity: 1 })));
    for (const c of calls) expect(c.result.isError).toBeFalsy();
    expect(ok(await eve.callTool("view_draft")).lines).toEqual([expect.objectContaining({ productId: 13, quantity: 5 })]);
    ok(await eve.callTool("clear_draft"));
  });
});

describe("the rate limit, as the model meets it", () => {
  it("lets a person make 20 changes in a minute and then answers a clear, recoverable error", async () => {
    const dana = await newConnection("dana");
    // clear_draft is a write tool that needs no database, so this is quick.
    for (let i = 0; i < RATE_LIMIT; i++) {
      const reply = await dana.callTool("clear_draft");
      expect(reply.result.isError, `call ${i + 1}`).toBeFalsy();
    }
    const blocked = await dana.callTool("clear_draft");
    expect(blocked.result.isError).toBe(true);
    const text: string = blocked.result.content[0].text;
    expect(text).toMatch(/limit is 20 changes per minute/);
    expect(text).toMatch(/Wait \d+ second/);
    expect(text).toMatch(/Nothing was changed/);
    expect(Number(/Wait (\d+) second/.exec(text)![1])).toBeLessThanOrEqual(60);
  });

  it("covers every write tool, not only the draft ones", async () => {
    const erin = await newConnection("erin");
    for (let i = 0; i < RATE_LIMIT; i++) await erin.callTool("clear_draft");
    const attempts: [string, Record<string, unknown>][] = [
      ["add_to_draft", { customerId: 1, productId: 1 }],
      ["submit_draft", {}],
      ["create_order", { customerId: 1, items: [{ productId: 1, quantity: 1 }] }],
      ["update_company_settings", { currency: "EUR" }],
      ["update_company_playbook", { salesTargets: "x" }],
      ["invite_member", { email: "someone@example.com" }],
      ["bulk_import_orders", { csv: "customer_email,product_name,quantity,order_date\nx@y.co,Tea,1," }],
      ["add_policy_document", { documentId: "doc", title: "Doc", text: "1. A rule." }],
    ];
    for (const [tool, args] of attempts) {
      const reply = await erin.callTool(tool, args);
      expect(reply.result?.isError, tool).toBe(true);
      expect(reply.result.content[0].text, tool).toMatch(/Too many changes/);
    }
    // Reading is never limited.
    expect((await erin.callTool("view_draft")).result.isError).toBeFalsy();
    expect((await erin.callTool("list_company_members")).result.isError).toBeFalsy();
    // And nothing was changed by the refused calls: only the 320 sample orders (copied in by the first read) exist.
    const [{ n }] = await owner(`SELECT count(*)::int AS n FROM step_12_test.orders WHERE org_id = $1`, [erin.orgId]);
    expect(n).toBe(320);
  });

  it("counts each person on their own: one person's flood does not slow another", async () => {
    const flood = await newConnection("flood");
    for (let i = 0; i < RATE_LIMIT + 3; i++) await flood.callTool("clear_draft");
    expect((await flood.callTool("clear_draft")).result.isError).toBe(true);
    expect((await eve.callTool("view_draft")).result.isError).toBeFalsy();
    expect((await eve.callTool("clear_draft")).result.isError).toBeFalsy();
  });
});
