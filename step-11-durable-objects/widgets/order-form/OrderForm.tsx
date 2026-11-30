import { useRef, useState } from "react";
import { money } from "../shared/format";
import type { FormPayload, OrderReceipt } from "../shared/results";
import { MAX_LINES, lineTotal, orderTotal, problems, toArguments, type Line } from "./form";

// The order entry form. The person picks a customer and products, reviews the total, and presses the button:
// the widget then calls create_order through the host. create_order is NOT safe to repeat (every call makes a
// new order), so the button is disabled while a call is running and the form is replaced by a receipt afterwards.

interface Props {
  form: FormPayload;
  /** Create the order. Returns the receipt, or the error message the server gave. */
  submit: (args: Record<string, unknown>) => Promise<OrderReceipt | string>;
}

let nextKey = 1;
const newLine = (): Line => ({ key: nextKey++, productId: null, quantity: 1 });

export function OrderForm({ form, submit }: Props) {
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [lines, setLines] = useState<Line[]>(() => [newLine()]);
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<OrderReceipt | null>(null);
  // A second click arriving before React has re-rendered must not send a second request.
  const sending = useRef(false);

  const found = problems(customerId, lines, date);
  const total = orderTotal(lines, form);

  function update(key: number, change: Partial<Line>) {
    setLines((current) => current.map((l) => (l.key === key ? { ...l, ...change } : l)));
  }

  async function send() {
    if (sending.current || found.length > 0 || customerId === null) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const result = await submit(toArguments(customerId, lines, date));
    sending.current = false;
    setBusy(false);
    if (typeof result === "string") return setError(result);
    setReceipt(result);
  }

  function reset() {
    setCustomerId(null);
    setLines([newLine()]);
    setDate("");
    setError(null);
    setReceipt(null);
  }

  if (receipt) {
    return (
      <section aria-label="Order created">
        <div className="banner ok" role="status">
          Order #{receipt.orderId} created for {receipt.customer}
          {receipt.orderDate ? ` on ${receipt.orderDate}` : ""}.
        </div>
        <div className="card wrap">
          <table>
            <thead>
              <tr><th>Product</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Total</th></tr>
            </thead>
            <tbody>
              {receipt.lines.map((l) => (
                <tr key={l.lineNo}>
                  <td>{l.product}</td>
                  <td className="num">{l.quantity}</td>
                  <td className="num">{money(l.unitPrice)}</td>
                  <td className="num">{money(l.lineTotal)}</td>
                </tr>
              ))}
              <tr><td colSpan={3}><strong>Total</strong></td><td className="num"><strong>{money(receipt.total)}</strong></td></tr>
            </tbody>
          </table>
        </div>
        <div style={{ marginTop: 8 }}>
          <button type="button" className="sk" onClick={reset}>Enter another order</button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="New order">
      <h2>New order</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <label htmlFor="customer">Customer</label>
        <select id="customer" value={customerId ?? ""} onChange={(e) => setCustomerId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">Choose a customer…</option>
          {form.customers.map((c) => (
            <option key={c.customerId} value={c.customerId}>{c.name}{c.city ? ` (${c.city})` : ""}</option>
          ))}
        </select>

        <label>Products</label>
        <div className="card wrap" style={{ padding: 8 }}>
          {lines.map((line, index) => (
            <div key={line.key} className="row" style={{ marginBottom: 6 }}>
              <select aria-label={`Product for line ${index + 1}`} value={line.productId ?? ""} onChange={(e) => update(line.key, { productId: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Choose a product…</option>
                {form.products.map((p) => (
                  <option key={p.productId} value={p.productId}>{p.name} ({money(p.price)})</option>
                ))}
              </select>
              <input aria-label={`Quantity for line ${index + 1}`} type="number" min={1} max={1000} step={1} value={line.quantity} style={{ width: 84 }} onChange={(e) => update(line.key, { quantity: Number(e.target.value) })} />
              <span className="muted" style={{ minWidth: 70, textAlign: "right" }}>{money(lineTotal(line, form))}</span>
              <button type="button" className="sk" aria-label={`Remove line ${index + 1}`} disabled={lines.length === 1} onClick={() => setLines((c) => c.filter((l) => l.key !== line.key))}>✕</button>
            </div>
          ))}
          <button type="button" className="sk" disabled={lines.length >= MAX_LINES} onClick={() => setLines((c) => [...c, newLine()])}>+ Add a product</button>
        </div>

        <label htmlFor="date">Order date (optional, today if empty)</label>
        <input id="date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />

        <div className="row" style={{ justifyContent: "space-between", marginTop: 14 }}>
          <strong>Total {money(total)}</strong>
          <button type="submit" className="sk primary" disabled={busy || found.length > 0}>{busy ? "Creating…" : "Create order"}</button>
        </div>
        {found.length > 0 && (customerId !== null || lines.some((l) => l.productId !== null)) ? <div className="muted" style={{ marginTop: 6 }}>{found[0]}</div> : null}
        {error ? <div className="banner error" role="alert">{error}</div> : null}
      </form>
    </section>
  );
}
