import { DurableObject } from "cloudflare:workers";

// ---------------------------------------------------------------------------
// UserState: one Durable Object per signed-in user (per company), holding two small things that must be exactly
// right and cannot live in the stateless Worker or in Workers KV:
//
//   1. the user's DRAFT ORDER, built over several tool calls;
//   2. the user's RATE-LIMIT counter (at most 20 write-tool calls per minute).
//
// WHY a Durable Object. The Worker is stateless: any copy may answer any request, and nothing is kept between
// requests. KV is eventually consistent (a write can take up to a minute to be seen elsewhere) and has no atomic
// "read, change, write". A Durable Object is the opposite: all requests for ONE name go to ONE place, one at a
// time, with storage that is strongly consistent. Two calls at the same moment cannot both add the 20th line, and
// 21 quick calls cannot all slip under a limit of 20.
//
// WHY the name is built from verified ids. The object is chosen by its NAME (src/tenant.ts: tenantObjectName gives
// "org:<orgId>:user:<userId>"). A name taken from tool input would let one person reach another's draft, so the
// name always comes from the company and user in the verified token. The same user id in two companies gives two
// different names, so two different objects.
//
// This is NOT the old McpAgent pattern, where each MCP session was a Durable Object. /mcp stays a stateless
// handler (createMcpHandler); the object only holds this user's own state, and is reached from the tools.
//
// What happens when no requests arrive. The object is not running: Cloudflare removes it from memory after a short
// idle time (it "hibernates"), and nothing is billed. Its storage stays. The next request, or the alarm below, starts
// it again. So the draft survives, and so does the alarm that will clean it up.
// ---------------------------------------------------------------------------

export const MAX_LINES = 20;
export const MAX_QUANTITY = 1000;
/** A draft left alone this long is thrown away. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const RATE_LIMIT = 20;
export const RATE_WINDOW_MS = 60 * 1000;

export interface DraftItem {
  productId: number;
  quantity: number;
}

export interface Draft {
  /** Identifies this draft's order. Submitting twice with it can never create two orders (migration 0009). */
  submissionId: string;
  customerId: number;
  items: DraftItem[];
  createdAt: number;
  updatedAt: number;
}

export type AddResult = { ok: true; draft: Draft; added: DraftItem } | { ok: false; error: string };
export type RateResult = { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number };

const DRAFT = "draft";
const RATE = "rate";

export class UserState extends DurableObject {
  // ---- the draft -------------------------------------------------------------------------------------------------

  async getDraft(): Promise<Draft | null> {
    return (await this.ctx.storage.get<Draft>(DRAFT)) ?? null;
  }

  /**
   * Add a product to the draft. The first call fixes the customer; a later call for another customer is refused, so
   * a draft is never a mix of two customers' orders. Adding a product that is already there adds up its quantity.
   * Everything inside one call runs without interruption: this is the "no two callers at once" guarantee.
   */
  async addLine(customerId: number, productId: number, quantity: number, now = Date.now()): Promise<AddResult> {
    if (!Number.isInteger(customerId) || customerId < 1) return { ok: false, error: "That customer id is not valid." };
    if (!Number.isInteger(productId) || productId < 1) return { ok: false, error: "That product id is not valid." };
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) return { ok: false, error: `The quantity must be a whole number from 1 to ${MAX_QUANTITY}.` };

    const current = await this.getDraft();
    if (current && current.customerId !== customerId) {
      return { ok: false, error: `The draft is for customer ${current.customerId}. Call clear_draft first to start an order for another customer, or add to this customer's draft.` };
    }
    const draft: Draft = current ?? { submissionId: crypto.randomUUID().replaceAll("-", ""), customerId, items: [], createdAt: now, updatedAt: now };

    const existing = draft.items.find((item) => item.productId === productId);
    if (existing) {
      if (existing.quantity + quantity > MAX_QUANTITY) return { ok: false, error: `That would make ${existing.quantity + quantity} of product ${productId}; the most is ${MAX_QUANTITY} per line.` };
      existing.quantity += quantity;
    } else {
      if (draft.items.length >= MAX_LINES) return { ok: false, error: `The draft already has ${MAX_LINES} products, the most one order can have. Submit it, or clear it.` };
      draft.items.push({ productId, quantity });
    }
    draft.updatedAt = now;
    await this.ctx.storage.put(DRAFT, draft);
    // A draft nobody touches for a day is cleaned up by the alarm.
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return { ok: true, draft, added: { productId, quantity } };
  }

  /** Remove the draft. Returns whether there was one. */
  async clearDraft(): Promise<boolean> {
    const had = (await this.ctx.storage.get(DRAFT)) !== undefined;
    await this.ctx.storage.delete(DRAFT);
    return had;
  }

  // ---- the rate limit ---------------------------------------------------------------------------------------------

  /**
   * Count one write call against this user's limit: at most `limit` calls in any `windowMs` (a sliding window).
   * Returns whether this call may go ahead, or how long until one may. Counting and deciding happen together, so
   * many calls at once cannot all see "19 so far" and all go ahead.
   */
  async takeToken(limit = RATE_LIMIT, windowMs = RATE_WINDOW_MS, now = Date.now()): Promise<RateResult> {
    const all = (await this.ctx.storage.get<number[]>(RATE)) ?? [];
    const recent = all.filter((t) => t > now - windowMs);
    if (recent.length >= limit) {
      // The oldest call in the window leaves it at oldest + windowMs.
      const retryAfterSeconds = Math.max(1, Math.ceil((recent[0]! + windowMs - now) / 1000));
      await this.ctx.storage.put(RATE, recent);
      return { allowed: false, retryAfterSeconds };
    }
    recent.push(now);
    await this.ctx.storage.put(RATE, recent);
    return { allowed: true, remaining: limit - recent.length };
  }

  // ---- the alarm --------------------------------------------------------------------------------------------------

  /**
   * Runs when the alarm set by addLine goes off. A draft untouched for 24 hours is deleted; a draft touched since
   * (the alarm is moved by every add, but be safe) gets a new alarm for when it will be 24 hours old. The rate
   * counter is also emptied of old entries. With nothing left to clean, no new alarm is set, so an idle user costs nothing.
   */
  async alarm(): Promise<void> {
    const now = Date.now();
    const draft = await this.getDraft();
    if (draft) {
      if (now - draft.updatedAt >= DRAFT_TTL_MS) {
        await this.ctx.storage.delete(DRAFT);
      } else {
        await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_TTL_MS);
      }
    }
    const rate = ((await this.ctx.storage.get<number[]>(RATE)) ?? []).filter((t) => t > now - RATE_WINDOW_MS);
    if (rate.length > 0) await this.ctx.storage.put(RATE, rate);
    else await this.ctx.storage.delete(RATE);
  }
}
