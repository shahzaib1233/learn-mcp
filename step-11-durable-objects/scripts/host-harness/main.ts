// A tiny stand-in for a chat client, to look at the real widget pages in a real browser.
//   npm run build:widgets && npm run harness     (then open the address it prints)
// It plays the host's part of MCP Apps with the same library a real host would use (AppBridge): it loads a widget
// into a sandboxed iframe, sends it the tool input and result, and answers the widget's tool calls with made-up data.

import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import ordersHtml from "../../dist/widgets/orders-table/index.html?raw";
import chartHtml from "../../dist/widgets/sales-chart/index.html?raw";
import formHtml from "../../dist/widgets/order-form/index.html?raw";

const log = document.getElementById("log")!;
const say = (line: string) => (log.textContent = `${line}\n${log.textContent}`.slice(0, 4000));

// ---- made-up data ------------------------------------------------------------------------------------------
const customers = ["Karachi Foods", "Lahore Traders", "Indus Mart", "Punjab Wholesale", "Sialkot Supplies", "Quetta General Store"];
const orders = Array.from({ length: 23 }, (_, i) => ({
  orderId: 323 - i,
  orderDate: `2026-11-${String(30 - (i % 28)).padStart(2, "0")}`,
  customerId: (i % 6) + 1,
  customer: customers[i % 6]!,
  items: (i % 4) + 1,
  total: Math.round((20 + ((i * 37) % 90) + i / 7) * 100) / 100,
}));
const page = (from: number) => ({ orders: orders.slice(from, from + 10), ...(from + 10 < orders.length ? { nextCursor: String(from + 10) } : {}) });
const summary = (by: string) => ({
  by,
  months: 12,
  columns: [by, "revenue"],
  totalRevenue: 9284.02,
  rows:
    by === "month"
      ? ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].map((month, i) => ({ month, revenue: 400 + ((i * 173) % 700) }))
      : by === "product"
        ? ["Basmati Rice 5kg", "Cooking Oil 3L", "Marker Set", "Wheat Flour 10kg", "Roasted Peanuts 1kg", "Printer Paper 500 sheets"].map((product, i) => ({ product, revenue: 770 - i * 90 }))
        : customers.map((customer, i) => ({ customer, revenue: 900 - i * 110 })),
});
const formData = {
  customers: customers.map((name, i) => ({ customerId: i + 1, name, city: ["Karachi", "Lahore", "Hyderabad", "Faisalabad", "Sialkot", "Quetta"][i]! })),
  products: [
    { productId: 1, name: "Black Tea 450g", category: "Beverages", price: 5.2 },
    { productId: 2, name: "Basmati Rice 5kg", category: "Pantry", price: 11.5 },
    { productId: 3, name: "Marker Set", category: "Stationery", price: 5.7 },
  ],
};

const text = (t: string) => [{ type: "text" as const, text: t }];

// ---- what the "server" answers when a widget calls a tool ---------------------------------------------------
async function callTool(name: string, args: Record<string, any>) {
  say(`widget called ${name} ${JSON.stringify(args)}`);
  await new Promise((r) => setTimeout(r, 250));
  if (name === "list_orders") {
    if (args.cursor === "bad") return { isError: true, content: text("That cursor is not valid. Call list_orders again without a cursor to start from the first page.") };
    return { content: text("page"), structuredContent: page(Number(args.cursor ?? 0)) };
  }
  if (name === "get_sales_summary") return { content: text("summary"), structuredContent: summary(args.by) };
  if (name === "create_order") {
    if (args.customerId === 6) return { isError: true, content: text("There is no customer 6. Call list_customers to find the right customerId.") };
    const lines = args.items.map((it: any, i: number) => {
      const p = formData.products.find((x) => x.productId === it.productId)!;
      return { lineNo: i + 1, productId: p.productId, product: p.name, quantity: it.quantity, unitPrice: p.price, lineTotal: Math.round(p.price * it.quantity * 100) / 100 };
    });
    return {
      content: text("created"),
      structuredContent: { orderId: 324, orderDate: args.orderDate ?? "2026-11-30", customer: formData.customers.find((c) => c.customerId === args.customerId)?.name, lines, total: lines.reduce((s: number, l: any) => s + l.lineTotal, 0) },
    };
  }
  return { isError: true, content: text(`Unknown tool ${name}`) };
}

// ---- opening a widget --------------------------------------------------------------------------------------------
const cases: Record<string, { html: string; input: Record<string, unknown>; result: any }> = {
  "Orders table": { html: ordersHtml, input: { limit: 10 }, result: { content: text("10 orders"), structuredContent: page(0) } },
  "Sales chart (month)": { html: chartHtml, input: { by: "month" }, result: { content: text("summary"), structuredContent: summary("month") } },
  "Sales chart (product)": { html: chartHtml, input: { by: "product" }, result: { content: text("summary"), structuredContent: summary("product") } },
  "Order form": { html: formHtml, input: {}, result: { content: text("form"), structuredContent: formData } },
  "Orders: error result": { html: ordersHtml, input: {}, result: { isError: true, content: text("The database could not answer right now. Try again in a moment.") } },
  "Orders: empty": { html: ordersHtml, input: {}, result: { content: text("none"), structuredContent: { orders: [] } } },
};

let bridge: AppBridge | null = null;
async function open(name: string) {
  const { html, input, result } = cases[name]!;
  const old = document.getElementById("frame") as HTMLIFrameElement;
  const frame = old.cloneNode(false) as HTMLIFrameElement; // a fresh iframe, so the old widget is gone
  old.replaceWith(frame);
  await bridge?.close().catch(() => {});
  bridge = new AppBridge(null, { name: "widget-test-host", version: "1.0.0" }, { serverTools: {} }, {
    hostContext: { theme: document.body.classList.contains("dark") ? "dark" : "light", displayMode: "inline", platform: "web" },
  });
  bridge.oncalltool = async (params) => callTool(params.name, (params.arguments ?? {}) as Record<string, any>) as any;
  bridge.onsizechange = ({ height }) => {
    if (height) frame.style.height = `${Math.min(900, Math.ceil(height) + 4)}px`;
  };
  bridge.oninitialized = async () => {
    say(`${name}: widget initialised`);
    await bridge!.sendToolInput({ arguments: input });
    await bridge!.sendToolResult(result);
  };
  frame.srcdoc = html;
  await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
}

const buttons = document.getElementById("buttons")!;
for (const name of Object.keys(cases)) {
  const button = document.createElement("button");
  button.textContent = name;
  button.onclick = () => void open(name);
  buttons.append(button);
}
const theme = document.createElement("button");
theme.textContent = "Toggle dark";
theme.onclick = () => {
  document.body.classList.toggle("dark");
  void bridge?.setHostContext({ theme: document.body.classList.contains("dark") ? "dark" : "light", displayMode: "inline", platform: "web" });
};
buttons.append(theme);
// Open the first one at once, and let the address choose another: ?open=Order%20form
void open(new URLSearchParams(location.search).get("open") ?? "Orders table");
