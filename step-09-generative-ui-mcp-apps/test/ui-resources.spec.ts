import { env } from "cloudflare:workers";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { newConnection, type Connection } from "./helpers";

// The Worker side of MCP Apps: which tools point at which widget, and that each widget is served as a
// ui:// resource with the right type, as one self-contained page that loads nothing from the internet.
// (The widgets' own behaviour is tested in test/widgets/, in a pretend browser.)

const vars = env as unknown as Record<string, string>;
const WIDGET_URIS = ["ui://stockroom/orders-table.html", "ui://stockroom/sales-chart.html", "ui://stockroom/order-form.html"];
const APP_MIME = "text/html;profile=mcp-app";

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

let alice: Connection;
let eve: Connection;
beforeAll(async () => {
  alice = await newConnection("alice");
  eve = await newConnection("eve");
}, 120_000);

describe("tools point at their widgets", () => {
  it("lists the widget of each tool in _meta.ui.resourceUri", async () => {
    const { tools } = (await alice.rpc("tools/list")).body.result;
    const uri = (name: string) => tools.find((t: any) => t.name === name)?._meta?.ui?.resourceUri;
    expect(uri("list_orders")).toBe("ui://stockroom/orders-table.html");
    expect(uri("get_sales_summary")).toBe("ui://stockroom/sales-chart.html");
    expect(uri("open_order_form")).toBe("ui://stockroom/order-form.html");
    // Tools without a widget stay plain.
    expect(uri("create_order")).toBeUndefined();
    expect(uri("search_sales_policy")).toBeUndefined();
  });

  it("keeps the older single-key form of the link too, for hosts that only know it", async () => {
    const { tools } = (await alice.rpc("tools/list")).body.result;
    expect(tools.find((t: any) => t.name === "list_orders")._meta["ui/resourceUri"]).toBe("ui://stockroom/orders-table.html");
  });

  it("tells the model when to pick each widget", async () => {
    const { tools } = (await alice.rpc("tools/list")).body.result;
    const text = (name: string) => tools.find((t: any) => t.name === name).description as string;
    expect(text("list_orders")).toMatch(/table/);
    expect(text("get_sales_summary")).toMatch(/bar chart/);
    expect(text("open_order_form")).toMatch(/form/);
    expect(text("open_order_form")).toMatch(/call create_order directly/);
    expect(text("create_order")).toMatch(/order form calls this tool itself/);
  });

  it("does not turn the helper into a way to write: opening the form changes nothing", async () => {
    const { tools } = (await alice.rpc("tools/list")).body.result;
    expect(tools.find((t: any) => t.name === "open_order_form").annotations).toMatchObject({ readOnlyHint: true });
    await alice.callTool("describe_schema"); // the first call of a company copies its sample data
    const [{ before }] = await owner(`SELECT count(*)::int AS before FROM step_09_test.orders WHERE org_id = $1`, [alice.orgId]);
    await alice.callTool("open_order_form");
    const [{ after }] = await owner(`SELECT count(*)::int AS after FROM step_09_test.orders WHERE org_id = $1`, [alice.orgId]);
    expect(after).toBe(before);
  });
});

describe("the widget pages", () => {
  it("are listed as ui:// resources with the MCP Apps type", async () => {
    const { resources } = (await alice.rpc("resources/list")).body.result;
    expect(resources.map((r: any) => r.uri).sort()).toEqual([...WIDGET_URIS].sort());
    for (const r of resources) expect(r.mimeType).toBe(APP_MIME);
  });

  it("are served whole, as one page each, with their script and styles inside", async () => {
    for (const uri of WIDGET_URIS) {
      const { contents } = (await alice.rpc("resources/read", { uri })).body.result;
      expect(contents).toHaveLength(1);
      expect(contents[0].mimeType).toBe(APP_MIME);
      const html: string = contents[0].text;
      expect(html).toMatch(/^<!doctype html>/i);
      expect(html).toContain('<div id="root">');
      expect(html).toMatch(/<script type="module"[^>]*>/);
      expect(html).toMatch(/<style[^>]*>/);
      // Nothing to fetch: no external scripts, styles, images or fonts.
      expect(html).not.toMatch(/<script[^>]*\ssrc=/i);
      expect(html).not.toMatch(/<link[^>]*rel=["']stylesheet/i);
      expect(html).not.toMatch(/<img[^>]*\ssrc=["']https?:/i);
      expect(html).not.toMatch(/@import\s+url\(/i);
    }
  });

  it("stay within a size budget (about 460 KB each today)", async () => {
    for (const uri of WIDGET_URIS) {
      const html: string = (await alice.rpc("resources/read", { uri })).body.result.contents[0].text;
      expect(html.length).toBeGreaterThan(50_000); // React is really in there
      expect(html.length).toBeLessThan(700_000);
    }
  });

  it("contain no company data and no secrets: every company gets the same pages", async () => {
    const forAlice: string = (await alice.rpc("resources/read", { uri: WIDGET_URIS[0]! })).body.result.contents[0].text;
    const forEve: string = (await eve.rpc("resources/read", { uri: WIDGET_URIS[0]! })).body.result.contents[0].text;
    expect(forAlice).toBe(forEve);
    for (const secret of [alice.orgId, eve.orgId, "stockroom_app", "postgres", "BETTER_AUTH", "neon.tech"]) expect(forAlice).not.toContain(secret);
  });

  it("do not rely on one client: no ChatGPT-only or Claude-only calls", async () => {
    for (const uri of WIDGET_URIS) {
      const html: string = (await alice.rpc("resources/read", { uri })).body.result.contents[0].text;
      expect(html).not.toContain("window.openai");
      expect(html).not.toMatch(/claude\.ai|chatgpt\.com/i);
    }
  });

  it("refuse a ui:// address that is not one of ours", async () => {
    const reply = await alice.rpc("resources/read", { uri: "ui://stockroom/../../etc/passwd" });
    expect(reply.body.error).toBeTruthy();
    expect((await alice.rpc("resources/read", { uri: "ui://stockroom/nothing.html" })).body.error).toBeTruthy();
  });
});

describe("open_order_form: the data the form needs", () => {
  it("sends the company's customers and products, with ids and prices", async () => {
    const result = (await alice.callTool("open_order_form")).result.structuredContent;
    expect(result.customers).toHaveLength(25);
    expect(result.products).toHaveLength(24);
    expect(result.customers[0]).toMatchObject({ customerId: expect.any(Number), name: expect.any(String), city: expect.any(String) });
    expect(result.products[0]).toMatchObject({ productId: expect.any(Number), price: expect.any(Number) });
  });

  it("sends only the caller's own customers", async () => {
    await eve.callTool("describe_schema");
    await owner(`UPDATE step_09_test.customers SET name = 'EVE-ONLY Customer Ltd' WHERE org_id = $1 AND customer_id = 3`, [eve.orgId]);
    expect(JSON.stringify(await alice.callTool("open_order_form"))).not.toContain("EVE-ONLY");
    expect(JSON.stringify(await eve.callTool("open_order_form"))).toContain("EVE-ONLY");
  });

  it("keeps its answer small enough for a model's context", async () => {
    const reply = await alice.callTool("open_order_form");
    expect(JSON.stringify(reply).length).toBeLessThan(20_000);
  });
});

describe("what the widgets call back", () => {
  it("list_orders accepts the cursor the table sends, with the same filters", async () => {
    const first = (await alice.callTool("list_orders", { limit: 5 })).result.structuredContent;
    expect(first.nextCursor).toBeTruthy();
    const second = (await alice.callTool("list_orders", { limit: 5, cursor: first.nextCursor })).result.structuredContent;
    const ids = [...first.orders, ...second.orders].map((o: any) => o.orderId);
    expect(new Set(ids).size).toBe(10);
  });

  it("get_sales_summary answers the three groupings the chart asks for, with a total", async () => {
    for (const by of ["month", "product", "customer"]) {
      const result = (await alice.callTool("get_sales_summary", { by, months: 12, limit: by === "month" ? 24 : 10 })).result.structuredContent;
      expect(result.by).toBe(by);
      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.rows[0].revenue).toEqual(expect.any(Number));
      expect(result.totalRevenue).toBeGreaterThan(0);
    }
  });

  it("create_order returns the receipt the form shows", async () => {
    const result = (await alice.callTool("create_order", { customerId: 1, items: [{ productId: 1, quantity: 2 }] })).result.structuredContent;
    expect(result).toMatchObject({ orderId: 321, customer: expect.any(String), total: expect.any(Number) });
    expect(result.lines[0]).toMatchObject({ lineNo: 1, productId: 1, quantity: 2, unitPrice: expect.any(Number), lineTotal: expect.any(Number) });
  });
});
