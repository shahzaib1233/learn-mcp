import { z } from "zod";
import { UserError, type Db } from "./db";
import type { Draft } from "./user-state";

// The draft order tools' view of the world: what the Durable Object holds (ids and quantities) joined with what Neon
// knows (names and prices). The object stores only ids, so a draft never goes stale about a product's name or price.

export const addToDraftInput = z.object({
  customerId: z.number().int().positive().describe("The customer the order is for (from list_customers). A draft is for one customer."),
  productId: z.number().int().positive().describe("The product to add (from list_products)"),
  quantity: z.number().int().min(1).max(1000).default(1).describe("How many to add (1 to 1000). Adding a product that is already in the draft adds to its quantity."),
});

export const draftLine = z.object({ productId: z.number(), product: z.string(), quantity: z.number(), unitPrice: z.number(), lineTotal: z.number() });

export const draftOutput = z.object({
  empty: z.boolean(),
  customerId: z.number().optional(),
  customer: z.string().optional(),
  lines: z.array(draftLine),
  total: z.number(),
  lastChanged: z.string().optional().describe("When the draft last changed (ISO time). A draft left alone for 24 hours is deleted."),
});

export const addToDraftOutput = z.object({
  added: z.object({ productId: z.number(), product: z.string(), quantity: z.number() }),
  customer: z.string(),
  lineCount: z.number(),
  totalQuantity: z.number(),
});

export const clearDraftOutput = z.object({ cleared: z.boolean().describe("false when there was no draft to clear") });

/** Check that the customer and the product exist in THIS company, with the same message create_order uses. */
export async function checkCustomerAndProduct(db: Db, orgId: string, customerId: number, productId: number) {
  const [customer] = await db.query<{ name: string }>(`SELECT name FROM customers WHERE org_id = $1 AND customer_id = $2`, [orgId, customerId]);
  if (!customer) throw new UserError(`There is no customer ${customerId}. Call list_customers to find the right customerId.`);
  const [product] = await db.query<{ name: string }>(`SELECT name FROM products WHERE org_id = $1 AND product_id = $2`, [orgId, productId]);
  if (!product) throw new UserError(`There is no product ${productId}. Call list_products to find the right productId.`);
  return { customer: customer.name, product: product.name };
}

export async function describeDraft(db: Db, orgId: string, draft: Draft | null): Promise<z.infer<typeof draftOutput>> {
  if (!draft) return { empty: true, lines: [], total: 0 };
  const [customer] = await db.query<{ name: string }>(`SELECT name FROM customers WHERE org_id = $1 AND customer_id = $2`, [orgId, draft.customerId]);
  const products = await db.query<{ product_id: number; name: string; list_price: number }>(
    `SELECT product_id, name, list_price::float8 AS list_price FROM products WHERE org_id = $1 AND product_id = ANY($2::int[])`,
    [orgId, draft.items.map((i) => i.productId)],
  );
  const byId = new Map(products.map((p) => [p.product_id, p]));
  const lines = draft.items.map((item) => {
    const product = byId.get(item.productId);
    const unitPrice = product?.list_price ?? 0;
    return {
      productId: item.productId,
      // A product that no longer exists is shown as such, so the person can remove it rather than be surprised at submit time.
      product: product?.name ?? "(this product no longer exists)",
      quantity: item.quantity,
      unitPrice,
      lineTotal: Math.round(unitPrice * item.quantity * 100) / 100,
    };
  });
  return {
    empty: false,
    customerId: draft.customerId,
    customer: customer?.name ?? "(this customer no longer exists)",
    lines,
    total: Math.round(lines.reduce((sum, l) => sum + l.lineTotal, 0) * 100) / 100,
    lastChanged: new Date(draft.updatedAt).toISOString(),
  };
}
