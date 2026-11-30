import type { FormPayload } from "../shared/results";

// The rules of the order form, apart from the drawing, so they can be tested on their own.
// The server checks everything again (create_order validates every field); these checks only save a round trip
// and give the person a clear message before they submit.

export interface Line {
  /** A key for React, not sent anywhere. */
  key: number;
  productId: number | null;
  quantity: number;
}

export const MAX_LINES = 20;

export function lineTotal(line: Line, form: FormPayload): number {
  const product = form.products.find((p) => p.productId === line.productId);
  return product ? Math.round(product.price * line.quantity * 100) / 100 : 0;
}

export function orderTotal(lines: Line[], form: FormPayload): number {
  return Math.round(lines.reduce((sum, line) => sum + lineTotal(line, form), 0) * 100) / 100;
}

/** What is wrong with the form, in words a person can act on. An empty list means it can be submitted. */
export function problems(customerId: number | null, lines: Line[], date: string): string[] {
  const found: string[] = [];
  if (customerId === null) found.push("Choose a customer.");
  if (lines.length === 0) found.push("Add at least one product.");
  if (lines.some((l) => l.productId === null)) found.push("Choose a product for every line.");
  const chosen = lines.filter((l) => l.productId !== null).map((l) => l.productId);
  if (new Set(chosen).size !== chosen.length) found.push("Each product can appear only once: add up its quantity instead.");
  if (lines.some((l) => !Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 1000)) found.push("Quantities must be whole numbers from 1 to 1000.");
  if (date) {
    const parsed = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) found.push("The date is not a real date.");
  }
  return found;
}

/** The arguments for create_order. Call only when problems() is empty. */
export function toArguments(customerId: number, lines: Line[], date: string): Record<string, unknown> {
  return {
    customerId,
    items: lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
    ...(date ? { orderDate: date } : {}),
  };
}
