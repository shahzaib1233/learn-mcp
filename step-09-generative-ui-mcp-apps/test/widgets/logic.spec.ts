import { describe, expect, it } from "vitest";
import { monthLabel, money, shortDate, truncate } from "../../widgets/shared/format";
import { parseForm, parseOrders, parseReceipt, parseSummary, resultText } from "../../widgets/shared/results";
import { barLayout, columnLayout, niceMax, toBars } from "../../widgets/sales-chart/chart";
import { lineTotal, orderTotal, problems, toArguments, type Line } from "../../widgets/order-form/form";
import { sortOrders } from "../../widgets/orders-table/OrdersTable";

describe("format", () => {
  it("shows money with two decimals and thousands separators", () => {
    expect(money(1234.5)).toBe("1,234.50");
    expect(money(0)).toBe("0.00");
    expect(money(Number.NaN)).toBe("-");
  });

  it("shows dates without time zone surprises", () => {
    expect(shortDate("2026-11-30")).toBe("30 Nov 2026");
    expect(shortDate("2026-01-05")).toBe("5 Jan 2026");
    expect(shortDate("not a date")).toBe("not a date");
    expect(monthLabel("2026-03")).toBe("Mar 26");
    expect(monthLabel("Tea")).toBe("Tea");
  });

  it("shortens long labels", () => {
    expect(truncate("Short", 22)).toBe("Short");
    expect(truncate("A very long customer name indeed", 10)).toBe("A very lo…");
    expect(truncate("", 5)).toBe("");
  });
});

describe("reading tool results (never trust the shape)", () => {
  const order = { orderId: 5, orderDate: "2026-03-01", customerId: 2, customer: "Lahore Traders", items: 3, total: 41.5 };

  it("accepts a good orders page and keeps the cursor", () => {
    expect(parseOrders({ orders: [order], nextCursor: "abc" })).toEqual({ orders: [order], nextCursor: "abc" });
    expect(parseOrders({ orders: [] })).toEqual({ orders: [], nextCursor: undefined });
  });

  it("refuses garbage instead of crashing", () => {
    for (const bad of [null, undefined, "x", 3, [], {}, { orders: "no" }, { orders: [{ orderId: "1" }] }, { orders: [{ ...order, total: "41" }] }, { orders: [null] }]) {
      expect(parseOrders(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(parseSummary({ by: "year", rows: [], columns: [] })).toBeNull();
    expect(parseSummary({ by: "month", rows: [{ month: "2026-01", revenue: 1 }], columns: ["month", "revenue"], months: 12, totalRevenue: 1 })?.rows).toHaveLength(1);
    expect(parseForm({ customers: [{ customerId: 1, name: "A" }, { name: "no id" }], products: [{ productId: 1, name: "P", price: 2 }] })?.customers).toHaveLength(1);
    expect(parseForm({ customers: 1 })).toBeNull();
    expect(parseReceipt({ orderId: 1, total: 2, lines: [] })?.orderId).toBe(1);
    expect(parseReceipt({ orderId: "1" })).toBeNull();
  });

  it("finds the error text of a failed call", () => {
    expect(resultText({ isError: true, content: [{ type: "text", text: "There is no customer 9." }] })).toBe("There is no customer 9.");
    expect(resultText(undefined)).toBe("Something went wrong.");
    expect(resultText({ content: [] })).toBe("Something went wrong.");
  });
});

describe("sorting orders", () => {
  const rows = [
    { orderId: 3, orderDate: "2026-02-01", customerId: 1, customer: "Bravo", items: 2, total: 10 },
    { orderId: 1, orderDate: "2026-03-01", customerId: 2, customer: "Alpha", items: 5, total: 30 },
    { orderId: 2, orderDate: "2026-01-01", customerId: 3, customer: "Alpha", items: 1, total: 20 },
  ];

  it("sorts numbers as numbers and text as text, both ways", () => {
    expect(sortOrders(rows, "total", "asc").map((r) => r.orderId)).toEqual([3, 2, 1]);
    expect(sortOrders(rows, "total", "desc").map((r) => r.orderId)).toEqual([1, 2, 3]);
    expect(sortOrders(rows, "orderDate", "asc").map((r) => r.orderId)).toEqual([2, 3, 1]);
  });

  it("breaks ties by order number, so rows do not jump around", () => {
    expect(sortOrders(rows, "customer", "asc").map((r) => r.orderId)).toEqual([1, 2, 3]);
    expect(sortOrders(rows, "customer", "desc").map((r) => r.orderId)).toEqual([3, 1, 2]);
  });

  it("does not change the list it was given", () => {
    const copy = [...rows];
    sortOrders(rows, "items", "desc");
    expect(rows).toEqual(copy);
  });
});

describe("chart numbers", () => {
  it("picks a tidy top for the axis", () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(-5)).toBe(1);
    expect(niceMax(7)).toBe(10);
    expect(niceMax(1234)).toBe(2000);
    expect(niceMax(2300)).toBe(2500);
    expect(niceMax(5000)).toBe(5000);
    expect(niceMax(5001)).toBe(10000);
    expect(niceMax(0.3)).toBeCloseTo(0.5);
  });

  it("turns summary rows into bars, with short month labels and shortened long names", () => {
    const month = toBars({ by: "month", months: 12, columns: [], totalRevenue: 0, rows: [{ month: "2026-03", revenue: 120.5, orders: 4 }] });
    expect(month).toEqual([{ label: "Mar 26", fullLabel: "2026-03", value: 120.5 }]);
    const product = toBars({ by: "product", months: 12, columns: [], totalRevenue: 0, rows: [{ product: "Printer Paper 500 sheets and more", revenue: 9 }, { product: "Bad", revenue: "x" }] });
    expect(product).toHaveLength(1);
    expect(product[0]!.label.length).toBeLessThanOrEqual(22);
    expect(product[0]!.fullLabel).toBe("Printer Paper 500 sheets and more");
  });

  it("lays out columns so the tallest fills the axis and none go off the chart", () => {
    const bars = [{ label: "a", fullLabel: "a", value: 50 }, { label: "b", fullLabel: "b", value: 100 }, { label: "c", fullLabel: "c", value: 0 }];
    const placed = columnLayout(bars, 300, 100, 100);
    expect(placed[1]!.height).toBe(100);
    expect(placed[1]!.y).toBe(0);
    expect(placed[0]!.height).toBe(50);
    expect(placed[2]!.height).toBe(0);
    for (const p of placed) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x + p.width).toBeLessThanOrEqual(300);
    }
    expect(columnLayout([], 300, 100, 100)).toEqual([]);
  });

  it("lays out horizontal bars with the longest at full width, and treats negatives as zero", () => {
    const placed = barLayout([{ label: "a", fullLabel: "a", value: 10 }, { label: "b", fullLabel: "b", value: -5 }], 200, 28, 10);
    expect(placed[0]!.width).toBe(200);
    expect(placed[1]!.width).toBe(0);
    expect(placed[1]!.y).toBeGreaterThan(placed[0]!.y);
  });
});

describe("order form rules", () => {
  const form = {
    customers: [{ customerId: 1, name: "A", city: "X" }],
    products: [
      { productId: 1, name: "Tea", category: "Beverages", price: 5.2 },
      { productId: 2, name: "Rice", category: "Pantry", price: 11.5 },
    ],
  };
  const line = (productId: number | null, quantity: number, key = Math.random()): Line => ({ key, productId, quantity });

  it("adds up lines and the order, rounded to cents", () => {
    expect(lineTotal(line(1, 3), form)).toBe(15.6);
    expect(lineTotal(line(null, 3), form)).toBe(0);
    expect(orderTotal([line(1, 3), line(2, 2)], form)).toBe(38.6);
    expect(orderTotal([], form)).toBe(0);
  });

  it("says what is wrong before anything is sent", () => {
    expect(problems(null, [line(1, 1)], "")).toContain("Choose a customer.");
    expect(problems(1, [], "")).toContain("Add at least one product.");
    expect(problems(1, [line(null, 1)], "")).toContain("Choose a product for every line.");
    expect(problems(1, [line(1, 1), line(1, 2)], "")).toContain("Each product can appear only once: add up its quantity instead.");
    for (const quantity of [0, -1, 1.5, 1001, Number.NaN]) expect(problems(1, [line(1, quantity)], ""), String(quantity)).toContain("Quantities must be whole numbers from 1 to 1000.");
    expect(problems(1, [line(1, 1)], "2026-02-31")).toContain("The date is not a real date.");
    expect(problems(1, [line(1, 1)], "yesterday")).toContain("The date is not a real date.");
  });

  it("accepts a good form", () => {
    expect(problems(1, [line(1, 1), line(2, 1000)], "2026-11-30")).toEqual([]);
    expect(problems(1, [line(1, 1)], "")).toEqual([]);
  });

  it("builds the create_order arguments, leaving out an empty date", () => {
    expect(toArguments(1, [line(1, 2), line(2, 3)], "")).toEqual({ customerId: 1, items: [{ productId: 1, quantity: 2 }, { productId: 2, quantity: 3 }] });
    expect(toArguments(1, [line(1, 2)], "2026-11-30")).toEqual({ customerId: 1, items: [{ productId: 1, quantity: 2 }], orderDate: "2026-11-30" });
  });
});
