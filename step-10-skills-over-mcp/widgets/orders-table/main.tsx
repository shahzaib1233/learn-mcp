import { useRef, useState } from "react";
import { Waiting, failure, mount, useWidgetHost } from "../shared/host";
import { parseOrders, type OrdersPayload } from "../shared/results";
import { OrdersTable } from "./OrdersTable";

// Opened by the list_orders tool. Shows its result as a table; "Load more" calls list_orders again with the same
// filters (remembered from the tool's input) and the cursor.

function Root() {
  const [payload, setPayload] = useState<{ id: number; data: OrdersPayload } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const filters = useRef<Record<string, unknown>>({});

  const { error, callTool } = useWidgetHost({
    name: "stockroom-orders-table",
    onInput: (args) => {
      // Keep the filters, but not the cursor or limit of the first page.
      const { cursor: _cursor, ...rest } = args;
      filters.current = rest;
    },
    onResult: (result) => {
      const message = failure(result);
      const data = message ? null : parseOrders(result.structuredContent);
      if (data) {
        setProblem(null);
        setPayload((current) => ({ id: (current?.id ?? 0) + 1, data }));
      } else {
        setProblem(message ?? "The orders came back in a shape this view does not understand.");
      }
    },
  });

  async function loadMore(cursor: string): Promise<OrdersPayload | string> {
    const result = await callTool("list_orders", { ...filters.current, cursor });
    return failure(result) ?? parseOrders(result.structuredContent) ?? "The next page came back in a shape this view does not understand.";
  }

  if (!payload) return <Waiting error={error} message={problem} />;
  return (
    <>
      {problem ? <div className="banner error" role="alert">{problem}</div> : null}
      <OrdersTable key={payload.id} initial={payload.data} loadMore={loadMore} />
    </>
  );
}

mount(<Root />);
