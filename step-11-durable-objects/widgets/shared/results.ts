// Reading what the tools send to a widget. A tool result has human text (`content`) and, for our tools,
// machine data (`structuredContent`). The widget reads the data, and shows the text if the tool reported an error.
// Everything here is validated, because a widget must not crash on a result it did not expect.

export interface ToolResultLike {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: unknown;
}

export interface OrderRow {
  orderId: number;
  orderDate: string;
  customerId: number;
  customer: string;
  items: number;
  total: number;
}
export interface OrdersPayload {
  orders: OrderRow[];
  nextCursor?: string;
}

export interface SummaryPayload {
  by: "month" | "product" | "customer";
  months: number;
  columns: string[];
  rows: Record<string, unknown>[];
  totalRevenue: number;
}

export interface FormPayload {
  customers: { customerId: number; name: string; city: string }[];
  products: { productId: number; name: string; category: string; price: number }[];
}

export interface OrderReceipt {
  orderId: number;
  orderDate: string;
  customer: string;
  lines: { lineNo: number; productId: number; product: string; quantity: number; unitPrice: number; lineTotal: number }[];
  total: number;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The text of the first text block, for showing an error. */
export function resultText(result: ToolResultLike | undefined): string {
  return result?.content?.find((block) => block.type === "text")?.text ?? "Something went wrong.";
}

export function parseOrders(value: unknown): OrdersPayload | null {
  if (!isObject(value) || !Array.isArray(value.orders)) return null;
  const orders: OrderRow[] = [];
  for (const row of value.orders) {
    if (!isObject(row) || !isNumber(row.orderId) || typeof row.orderDate !== "string" || typeof row.customer !== "string" || !isNumber(row.total)) return null;
    orders.push({
      orderId: row.orderId,
      orderDate: row.orderDate,
      customerId: isNumber(row.customerId) ? row.customerId : 0,
      customer: row.customer,
      items: isNumber(row.items) ? row.items : 0,
      total: row.total,
    });
  }
  return { orders, nextCursor: typeof value.nextCursor === "string" ? value.nextCursor : undefined };
}

export function parseSummary(value: unknown): SummaryPayload | null {
  if (!isObject(value) || !Array.isArray(value.rows) || !Array.isArray(value.columns)) return null;
  if (value.by !== "month" && value.by !== "product" && value.by !== "customer") return null;
  return {
    by: value.by,
    months: isNumber(value.months) ? value.months : 12,
    columns: value.columns.filter((c): c is string => typeof c === "string"),
    rows: value.rows.filter(isObject),
    totalRevenue: isNumber(value.totalRevenue) ? value.totalRevenue : 0,
  };
}

export function parseForm(value: unknown): FormPayload | null {
  if (!isObject(value) || !Array.isArray(value.customers) || !Array.isArray(value.products)) return null;
  const customers = value.customers
    .filter(isObject)
    .filter((c) => isNumber(c.customerId) && typeof c.name === "string")
    .map((c) => ({ customerId: c.customerId as number, name: c.name as string, city: typeof c.city === "string" ? c.city : "" }));
  const products = value.products
    .filter(isObject)
    .filter((p) => isNumber(p.productId) && typeof p.name === "string" && isNumber(p.price))
    .map((p) => ({ productId: p.productId as number, name: p.name as string, category: typeof p.category === "string" ? p.category : "", price: p.price as number }));
  return { customers, products };
}

export function parseReceipt(value: unknown): OrderReceipt | null {
  if (!isObject(value) || !isNumber(value.orderId) || !Array.isArray(value.lines) || !isNumber(value.total)) return null;
  return {
    orderId: value.orderId,
    orderDate: typeof value.orderDate === "string" ? value.orderDate : "",
    customer: typeof value.customer === "string" ? value.customer : "",
    total: value.total,
    lines: value.lines.filter(isObject).map((l) => ({
      lineNo: Number(l.lineNo),
      productId: Number(l.productId),
      product: String(l.product),
      quantity: Number(l.quantity),
      unitPrice: Number(l.unitPrice),
      lineTotal: Number(l.lineTotal),
    })),
  };
}
