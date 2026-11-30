import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrderForm } from "../../widgets/order-form/OrderForm";
import { OrdersTable } from "../../widgets/orders-table/OrdersTable";
import { SalesChart } from "../../widgets/sales-chart/SalesChart";
import type { OrderReceipt, OrdersPayload, SummaryPayload } from "../../widgets/shared/results";

afterEach(cleanup);

const order = (id: number, total = 10, customer = "Alpha") => ({ orderId: id, orderDate: "2026-03-01", customerId: 1, customer, items: 2, total });

describe("OrdersTable", () => {
  const first: OrdersPayload = { orders: [order(3, 30, "Charlie"), order(2, 20, "Bravo"), order(1, 10, "Alpha")], nextCursor: "page2" };

  it("shows the orders with dates and totals, and says more are available", () => {
    render(<OrdersTable initial={first} loadMore={vi.fn()} />);
    expect(screen.getAllByRole("row")).toHaveLength(4); // heading + 3
    expect(screen.getByText("#3")).toBeTruthy();
    expect(screen.getByText("Charlie")).toBeTruthy();
    expect(screen.getAllByText("1 Mar 2026").length).toBe(3);
    expect(screen.getByText(/more available/)).toBeTruthy();
    expect(screen.getByText(/total 60\.00/)).toBeTruthy();
  });

  it("sorts when a heading is pressed, and again to reverse", () => {
    render(<OrdersTable initial={first} loadMore={vi.fn()} />);
    const names = () => screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[2]!.textContent);
    expect(names()).toEqual(["Charlie", "Bravo", "Alpha"]);
    fireEvent.click(screen.getByRole("button", { name: "Customer" }));
    expect(names()).toEqual(["Alpha", "Bravo", "Charlie"]);
    fireEvent.click(screen.getByRole("button", { name: /Customer/ }));
    expect(names()).toEqual(["Charlie", "Bravo", "Alpha"]);
    expect(screen.getByRole("columnheader", { name: /Customer/ }).getAttribute("aria-sort")).toBe("descending");
  });

  it("loads the next page, shows it, and never repeats a row", async () => {
    const loadMore = vi.fn(async (): Promise<OrdersPayload> => ({ orders: [order(1, 10, "Alpha"), order(0, 5, "Zed")], nextCursor: undefined }));
    render(<OrdersTable initial={first} loadMore={loadMore} />);
    fireEvent.click(screen.getByRole("button", { name: "Load more orders" }));
    await waitFor(() => expect(screen.getByText("Zed")).toBeTruthy());
    expect(loadMore).toHaveBeenCalledWith("page2");
    expect(screen.getAllByRole("row")).toHaveLength(5); // heading + 3 + 1 new (order 1 was already shown)
    expect(screen.queryByRole("button", { name: "Load more orders" })).toBeNull();
  });

  it("shows the message when a page fails, keeps what it has, and lets the person retry", async () => {
    const loadMore = vi.fn().mockResolvedValueOnce("That cursor is not valid.").mockResolvedValueOnce({ orders: [order(0, 5, "Zed")] } satisfies OrdersPayload);
    render(<OrdersTable initial={first} loadMore={loadMore} />);
    fireEvent.click(screen.getByRole("button", { name: "Load more orders" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That cursor is not valid."));
    expect(screen.getAllByRole("row")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Load more orders" }));
    await waitFor(() => expect(screen.getByText("Zed")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not ask twice while a page is loading", async () => {
    let finish!: (p: OrdersPayload) => void;
    const loadMore = vi.fn(() => new Promise<OrdersPayload>((resolve) => (finish = resolve)));
    render(<OrdersTable initial={first} loadMore={loadMore} />);
    const button = screen.getByRole("button", { name: "Load more orders" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(loadMore).toHaveBeenCalledTimes(1);
    await act(async () => finish({ orders: [], nextCursor: undefined }));
  });

  it("has an empty state", () => {
    render(<OrdersTable initial={{ orders: [] }} loadMore={vi.fn()} />);
    expect(screen.getByText("No orders match these filters.")).toBeTruthy();
  });
});

describe("SalesChart", () => {
  const month: SummaryPayload = {
    by: "month",
    months: 12,
    columns: ["month", "revenue", "orders"],
    totalRevenue: 300,
    rows: [
      { month: "2026-01", revenue: 100, orders: 2 },
      { month: "2026-02", revenue: 200, orders: 3 },
    ],
  };

  it("draws a chart with a text description and offers the same numbers as a table", () => {
    render(<SalesChart initial={month} reload={vi.fn()} />);
    const chart = screen.getByRole("img");
    expect(chart.getAttribute("aria-label")).toContain("2026-02 200.00");
    expect(screen.getByText(/total revenue 300\.00/)).toBeTruthy();
    expect(chart.querySelectorAll("rect")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "By month" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("asks for another grouping through the host, and shows it", async () => {
    const product: SummaryPayload = { by: "product", months: 12, columns: ["product", "revenue"], totalRevenue: 300, rows: [{ product: "Tea", revenue: 300 }] };
    const reload = vi.fn(async () => product);
    render(<SalesChart initial={month} reload={reload} />);
    fireEvent.click(screen.getByRole("button", { name: "By product" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Sales by product" })).toBeTruthy());
    expect(reload).toHaveBeenCalledWith("product", 12);
    expect(screen.getByRole("button", { name: "By product" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps the old chart and shows the message if the new grouping fails", async () => {
    render(<SalesChart initial={month} reload={async () => "The database could not answer right now."} />);
    fireEvent.click(screen.getByRole("button", { name: "By customer" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("could not answer"));
    expect(screen.getByRole("heading", { name: "Sales per month" })).toBeTruthy();
  });

  it("says so when there is nothing to chart", () => {
    render(<SalesChart initial={{ ...month, rows: [], totalRevenue: 0 }} reload={vi.fn()} />);
    expect(screen.getByText("No sales in this period.")).toBeTruthy();
  });
});

describe("OrderForm", () => {
  const form = {
    customers: [{ customerId: 1, name: "Karachi Foods", city: "Karachi" }, { customerId: 2, name: "Lahore Traders", city: "Lahore" }],
    products: [{ productId: 1, name: "Black Tea 450g", category: "Beverages", price: 5.2 }, { productId: 2, name: "Sugar 1kg", category: "Pantry", price: 1.3 }],
  };
  const receipt: OrderReceipt = {
    orderId: 321,
    orderDate: "2026-11-30",
    customer: "Karachi Foods",
    total: 10.4,
    lines: [{ lineNo: 1, productId: 1, product: "Black Tea 450g", quantity: 2, unitPrice: 5.2, lineTotal: 10.4 }],
  };

  function fill() {
    fireEvent.change(screen.getByLabelText("Customer"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Product for line 1"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Quantity for line 1"), { target: { value: "2" } });
  }

  it("cannot be submitted until it is complete, and shows the total as the person types", () => {
    render(<OrderForm form={form} submit={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Create order" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fill();
    expect(button.disabled).toBe(false);
    expect(screen.getByText("Total 10.40")).toBeTruthy();
  });

  it("adds and removes product lines, up to a limit, and does not allow removing the last one", () => {
    render(<OrderForm form={form} submit={vi.fn()} />);
    expect((screen.getByRole("button", { name: "Remove line 1" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "+ Add a product" }));
    expect(screen.getByLabelText("Product for line 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove line 2" }));
    expect(screen.queryByLabelText("Product for line 2")).toBeNull();
    for (let i = 0; i < 25; i++) {
      const add = screen.getByRole("button", { name: "+ Add a product" }) as HTMLButtonElement;
      if (!add.disabled) fireEvent.click(add);
    }
    expect(screen.getAllByLabelText(/Product for line/)).toHaveLength(20);
  });

  it("sends the right arguments once, and shows the receipt", async () => {
    const submit = vi.fn(async () => receipt);
    render(<OrderForm form={form} submit={submit} />);
    fill();
    fireEvent.submit(screen.getByRole("button", { name: "Create order" }).closest("form")!);
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Order #321 created for Karachi Foods"));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith({ customerId: 1, items: [{ productId: 1, quantity: 2 }] });
    expect(screen.getByText("Black Tea 450g")).toBeTruthy();
  });

  it("cannot send the order twice, however fast the button is pressed (the tool is not safe to repeat)", async () => {
    let finish!: (r: OrderReceipt) => void;
    const submit = vi.fn(() => new Promise<OrderReceipt>((resolve) => (finish = resolve)));
    render(<OrderForm form={form} submit={submit} />);
    fill();
    const formElement = screen.getByRole("button", { name: "Create order" }).closest("form")!;
    fireEvent.submit(formElement);
    fireEvent.submit(formElement);
    fireEvent.submit(formElement);
    expect(submit).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Creating…" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish(receipt));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("shows the server's message when the order is refused, and keeps the form so it can be fixed", async () => {
    const submit = vi.fn(async () => "There is no customer 1. Call list_customers to find the right customerId.");
    render(<OrderForm form={form} submit={submit} />);
    fill();
    fireEvent.submit(screen.getByRole("button", { name: "Create order" }).closest("form")!);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("There is no customer 1"));
    expect((screen.getByLabelText("Customer") as HTMLSelectElement).value).toBe("1");
    expect((screen.getByRole("button", { name: "Create order" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("starts a new order after a receipt", async () => {
    render(<OrderForm form={form} submit={async () => receipt} />);
    fill();
    fireEvent.submit(screen.getByRole("button", { name: "Create order" }).closest("form")!);
    await waitFor(() => screen.getByRole("button", { name: "Enter another order" }));
    fireEvent.click(screen.getByRole("button", { name: "Enter another order" }));
    expect((screen.getByLabelText("Customer") as HTMLSelectElement).value).toBe("");
  });

  it("explains a duplicate product", () => {
    render(<OrderForm form={form} submit={vi.fn()} />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "+ Add a product" }));
    fireEvent.change(screen.getByLabelText("Product for line 2"), { target: { value: "1" } });
    expect(screen.getByText(/Each product can appear only once/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Create order" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
