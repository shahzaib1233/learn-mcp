import { useMemo, useState } from "react";
import { money, shortDate } from "../shared/format";
import type { OrderRow, OrdersPayload } from "../shared/results";

// The orders table. It shows what list_orders returned, lets the person sort by clicking a heading, and
// loads the next page by calling list_orders again through the host (the `loadMore` prop).
// The component knows nothing about MCP: main.tsx connects `loadMore` to the host, and the tests pass their own.

export type SortKey = "orderId" | "orderDate" | "customer" | "items" | "total";

export function sortOrders(orders: OrderRow[], key: SortKey, direction: "asc" | "desc"): OrderRow[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...orders].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    const order = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    // Ties fall back to the order number, so the order of rows never jumps around.
    return sign * order || a.orderId - b.orderId;
  });
}

interface Props {
  initial: OrdersPayload;
  /** Fetch the next page. Returns the page, or a message to show if it failed. */
  loadMore: (cursor: string) => Promise<OrdersPayload | string>;
}

const COLUMNS: { key: SortKey; label: string; numeric?: boolean }[] = [
  { key: "orderId", label: "Order", numeric: true },
  { key: "orderDate", label: "Date" },
  { key: "customer", label: "Customer" },
  { key: "items", label: "Items", numeric: true },
  { key: "total", label: "Total", numeric: true },
];

export function OrdersTable({ initial, loadMore }: Props) {
  const [orders, setOrders] = useState(initial.orders);
  const [cursor, setCursor] = useState(initial.nextCursor);
  const [sort, setSort] = useState<{ key: SortKey; direction: "asc" | "desc" } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = useMemo(() => (sort ? sortOrders(orders, sort.key, sort.direction) : orders), [orders, sort]);
  const pageTotal = useMemo(() => orders.reduce((sum, order) => sum + order.total, 0), [orders]);

  async function more() {
    if (!cursor || loading) return;
    setLoading(true);
    setError(null);
    const next = await loadMore(cursor);
    setLoading(false);
    if (typeof next === "string") return setError(next);
    // Keep only orders not shown yet, so a repeated page never repeats rows.
    setOrders((current) => [...current, ...next.orders.filter((o) => !current.some((c) => c.orderId === o.orderId))]);
    setCursor(next.nextCursor);
  }

  if (orders.length === 0) return <div className="card empty">No orders match these filters.</div>;

  return (
    <section aria-label="Orders">
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
        <h2>Orders</h2>
        <span className="muted">
          {orders.length} shown{cursor ? ", more available" : ""} · total {money(pageTotal)}
        </span>
      </div>
      <div className="card wrap">
        <table>
          <thead>
            <tr>
              {COLUMNS.map((column) => (
                <th
                  key={column.key}
                  className={column.numeric ? "num" : undefined}
                  aria-sort={sort?.key === column.key ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}
                >
                  <button
                    type="button"
                    onClick={() => setSort((s) => (s?.key === column.key ? { key: column.key, direction: s.direction === "asc" ? "desc" : "asc" } : { key: column.key, direction: "asc" }))}
                  >
                    {column.label}
                    {sort?.key === column.key ? (sort.direction === "asc" ? " ▲" : " ▼") : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((order) => (
              <tr key={order.orderId}>
                <td className="num">#{order.orderId}</td>
                <td>{shortDate(order.orderDate)}</td>
                <td>{order.customer}</td>
                <td className="num">{order.items}</td>
                <td className="num">{money(order.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error ? <div className="banner error" role="alert">{error}</div> : null}
      {cursor ? (
        <div style={{ marginTop: 8 }}>
          <button type="button" className="sk" onClick={more} disabled={loading}>
            {loading ? "Loading…" : "Load more orders"}
          </button>
        </div>
      ) : null}
    </section>
  );
}
