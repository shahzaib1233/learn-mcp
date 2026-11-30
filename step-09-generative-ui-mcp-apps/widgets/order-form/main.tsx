import { useState } from "react";
import { Waiting, failure, mount, useWidgetHost } from "../shared/host";
import { parseForm, parseReceipt, type FormPayload, type OrderReceipt } from "../shared/results";
import { OrderForm } from "./OrderForm";

// Opened by the open_order_form tool, which sends the customers and products to choose from.
// On submit, the widget itself calls create_order through the host.

function Root() {
  const [form, setForm] = useState<FormPayload | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const { error, callTool } = useWidgetHost({
    name: "stockroom-order-form",
    onResult: (result) => {
      const message = failure(result);
      const data = message ? null : parseForm(result.structuredContent);
      if (data) {
        setProblem(null);
        setForm(data);
      } else {
        setProblem(message ?? "The form data came back in a shape this view does not understand.");
      }
    },
  });

  async function submit(args: Record<string, unknown>): Promise<OrderReceipt | string> {
    const result = await callTool("create_order", args);
    return failure(result) ?? parseReceipt(result.structuredContent) ?? "The order may have been created, but the answer was not understood. Check the orders list before trying again.";
  }

  if (!form) return <Waiting error={error} message={problem} />;
  if (form.customers.length === 0 || form.products.length === 0) {
    return <div className="banner error" role="alert">There are no customers or no products yet, so an order cannot be entered.</div>;
  }
  return <OrderForm form={form} submit={submit} />;
}

mount(<Root />);
