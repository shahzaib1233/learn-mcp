import { z } from "zod";
import { BATCH_SIZE, fingerprint, readImportCsv } from "./csv";
import { UserError, type Db } from "./db";
import { makeEnvelope, type TenantContext, type TenantEnvelope } from "./tenant";

// ---------------------------------------------------------------------------
// Bulk order import, the producer side and the consumer's work.
//
//   bulk_import_orders (tool)  checks the CSV, writes an `imports` row, puts the rows on a queue in batches and
//                              answers at once with an import id. It never waits for the orders to be made.
//   the queue consumer         (src/queue.ts) takes each batch, re-checks who may do this, and calls processBatch.
//   get_import_status (tool)   counts what has been done.
// ---------------------------------------------------------------------------

export const importId = z.string().regex(/^[a-f0-9]{32}$/, "An import id is 32 lowercase letters and digits, as returned by bulk_import_orders.");

export const bulkImportInput = z.object({
  csv: z
    .string()
    .min(10)
    .max(70_000)
    .describe("The CSV text. First line exactly: customer_email,product_name,quantity,order_date. Then one order per line (one product each); order_date may be empty for today. At most 500 lines and about 60 KB."),
});

export const bulkImportOutput = z.object({
  importId: z.string(),
  rows: z.number(),
  batches: z.number(),
  alreadyImported: z.boolean().describe("true when this exact CSV had already been imported, so no new import was started"),
});

export const importStatusInput = z.object({ importId });

export const importStatusOutput = z.object({
  importId: z.string(),
  status: z.enum(["processing", "finished", "refused", "queue_failed"]),
  finished: z.boolean(),
  totalRows: z.number(),
  done: z.number(),
  failed: z.number(),
  notYetProcessed: z.number(),
  refusedReason: z.string().optional(),
  failures: z.array(z.object({ row: z.number(), reason: z.string() })).describe("The first 10 failed rows"),
  moreFailures: z.number().describe("How many more failed rows there are beyond the ones listed"),
  startedAt: z.string(),
});

// ---- what travels on the queue --------------------------------------------------------------------------------

export interface ImportRow {
  row: number;
  customer_email: string;
  product_name: string;
  quantity: string;
  order_date: string;
}

/** One queue message: a batch of rows of ONE import, wrapped in the tenant envelope. */
export interface ImportMessage {
  envelope: TenantEnvelope;
  importId: string;
  batch: number;
  rows: ImportRow[];
}

// ---- the producer -----------------------------------------------------------------------------------------------

export interface StartedImport {
  importId: string;
  rows: number;
  batches: number;
  alreadyImported: boolean;
  /** The messages to put on the queue (empty when the CSV was already imported). */
  messages: ImportMessage[];
}

/** Check the CSV and record the import. The caller then puts `messages` on the queue. */
export async function startImport(db: Db, ctx: TenantContext, requestId: string, csv: string): Promise<StartedImport> {
  const parsed = readImportCsv(csv);
  const hash = await fingerprint(csv);

  const [existing] = await db.query<{ import_id: string; total_rows: number; batch_count: number }>(
    `SELECT import_id, total_rows, batch_count FROM imports WHERE org_id = $1 AND content_hash = $2`,
    [ctx.orgId, hash],
  );
  if (existing) {
    return { importId: existing.import_id, rows: existing.total_rows, batches: existing.batch_count, alreadyImported: true, messages: [] };
  }

  const id = crypto.randomUUID().replaceAll("-", "");
  const batches: ImportRow[][] = [];
  for (let i = 0; i < parsed.rows.length; i += BATCH_SIZE) {
    batches.push(
      parsed.rows.slice(i, i + BATCH_SIZE).map(({ row, fields }) => ({
        row,
        customer_email: String(fields[0] ?? ""),
        product_name: String(fields[1] ?? ""),
        quantity: String(fields[2] ?? ""),
        order_date: String(fields[3] ?? ""),
        // A line with a different number of fields is marked so the consumer can say so, instead of guessing.
        ...(fields.length !== 4 ? { _fields: fields.length } : {}),
      })),
    );
  }
  await db.query(
    `INSERT INTO imports (org_id, import_id, user_id, total_rows, batch_count, content_hash) VALUES ($1, $2, $3, $4, $5, $6)`,
    [ctx.orgId, id, ctx.userId, parsed.rows.length, batches.length, hash],
  );
  const envelope = makeEnvelope(ctx, requestId);
  return {
    importId: id,
    rows: parsed.rows.length,
    batches: batches.length,
    alreadyImported: false,
    messages: batches.map((rows, batch) => ({ envelope, importId: id, batch, rows })),
  };
}

// ---- the consumer's work ------------------------------------------------------------------------------------------

const rowSchema = z.object({
  row: z.number().int().min(1).max(500),
  customer_email: z.string().max(254),
  product_name: z.string().max(200),
  quantity: z.string().max(20),
  order_date: z.string().max(20),
  _fields: z.number().optional(),
});

/** What the consumer will accept from the queue. Anything else is a poison message: it is dropped, not retried. */
export const importMessageSchema = z.object({
  envelope: z.object({ orgId: z.string(), userId: z.string(), requestId: z.string() }).strict(),
  importId,
  batch: z.number().int().min(0).max(499),
  rows: z.array(rowSchema).min(1).max(BATCH_SIZE),
});

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Why a row cannot be imported, or the clean values. Never throws: a bad row is a failed row, not a failed batch. */
export function checkRow(row: z.infer<typeof rowSchema>, today: string):
  | { ok: true; email: string; product: string; quantity: number; date: string }
  | { ok: false; reason: string } {
  if (row._fields !== undefined) return { ok: false, reason: `This line has ${row._fields} fields; every line needs 4 (customer_email, product_name, quantity, order_date).` };
  const email = row.customer_email.trim().toLowerCase();
  if (!EMAIL.test(email)) return { ok: false, reason: `"${row.customer_email.trim().slice(0, 60)}" is not an email address.` };
  const product = row.product_name.trim();
  if (!product) return { ok: false, reason: "The product name is empty." };
  const quantity = Number(row.quantity.trim());
  if (!/^\d{1,4}$/.test(row.quantity.trim()) || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
    return { ok: false, reason: `The quantity "${row.quantity.trim().slice(0, 20)}" is not a whole number from 1 to 1000.` };
  }
  let date = row.order_date.trim();
  if (date === "") date = today;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    return { ok: false, reason: `The date "${date.slice(0, 20)}" is not a real date in the form YYYY-MM-DD.` };
  }
  return { ok: true, email, product, quantity, date };
}

export interface BatchResult {
  done: number;
  failed: number;
  /** Rows of this batch that an earlier delivery had already dealt with, and were skipped. */
  skipped: number;
}

/**
 * Do one batch, inside ONE transaction (the caller runs this in forTenant, write). Rows already in import_rows are
 * skipped, so running the same batch again changes nothing. Each good row becomes one order with one line; each bad row
 * is recorded as failed with the reason. Returns what happened.
 */
export async function processBatch(db: Db, orgId: string, message: ImportMessage, today: string): Promise<BatchResult> {
  // The same lock create_order uses, so import orders and hand-made orders never get the same order number.
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`order:${orgId}`]);

  const seen = await db.query<{ row_number: number }>(
    `SELECT row_number FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_number = ANY($3::int[])`,
    [orgId, message.importId, message.rows.map((r) => r.row)],
  );
  const already = new Set(seen.map((r) => r.row_number));
  const todo = message.rows.filter((r) => !already.has(r.row));
  if (todo.length === 0) return { done: 0, failed: 0, skipped: already.size };

  const checked = todo.map((r) => ({ row: r.row, result: checkRow(r, today) }));
  const emails = [...new Set(checked.flatMap((c) => (c.result.ok ? [c.result.email] : [])))];
  const names = [...new Set(checked.flatMap((c) => (c.result.ok ? [c.result.product.toLowerCase()] : [])))];

  const customers = emails.length
    ? await db.query<{ customer_id: number; email: string }>(`SELECT customer_id, lower(email) AS email FROM customers WHERE org_id = $1 AND lower(email) = ANY($2::text[])`, [orgId, emails])
    : [];
  const products = names.length
    ? await db.query<{ product_id: number; name: string; list_price: number }>(
        `SELECT product_id, lower(name) AS name, list_price::float8 AS list_price FROM products WHERE org_id = $1 AND lower(name) = ANY($2::text[])`,
        [orgId, names],
      )
    : [];
  const customerByEmail = new Map(customers.map((c) => [c.email, c.customer_id]));
  const productByName = new Map(products.map((p) => [p.name, p]));

  const [{ next }] = await db.query<{ next: number }>(`SELECT coalesce(max(order_id), 0) + 1 AS next FROM orders WHERE org_id = $1`, [orgId]);
  let nextOrder = next;

  const orders = { id: [] as number[], customer: [] as number[], date: [] as string[], request: [] as string[] };
  const items = { order: [] as number[], product: [] as number[], quantity: [] as number[], price: [] as number[] };
  const outcome = { row: [] as number[], outcome: [] as string[], order: [] as (number | null)[], reason: [] as (string | null)[] };

  for (const { row, result } of checked) {
    if (!result.ok) {
      outcome.row.push(row), outcome.outcome.push("failed"), outcome.order.push(null), outcome.reason.push(result.reason);
      continue;
    }
    const customerId = customerByEmail.get(result.email);
    // Same wording whether the customer does not exist or belongs to another company: it is looked up only in this company.
    if (customerId === undefined) {
      outcome.row.push(row), outcome.outcome.push("failed"), outcome.order.push(null), outcome.reason.push(`There is no customer with the email ${result.email.slice(0, 80)}.`);
      continue;
    }
    const product = productByName.get(result.product.toLowerCase());
    if (!product) {
      outcome.row.push(row), outcome.outcome.push("failed"), outcome.order.push(null), outcome.reason.push(`There is no product named "${result.product.slice(0, 80)}".`);
      continue;
    }
    const orderId = nextOrder++;
    orders.id.push(orderId), orders.customer.push(customerId), orders.date.push(result.date), orders.request.push(`i${message.importId}r${row}`);
    items.order.push(orderId), items.product.push(product.product_id), items.quantity.push(result.quantity), items.price.push(product.list_price);
    outcome.row.push(row), outcome.outcome.push("done"), outcome.order.push(orderId), outcome.reason.push(null);
  }

  if (orders.id.length) {
    await db.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date, request_id)
       SELECT $1, t.id, t.customer, t.date::date, t.request FROM unnest($2::int[], $3::int[], $4::text[], $5::text[]) AS t(id, customer, date, request)`,
      [orgId, orders.id, orders.customer, orders.date, orders.request],
    );
    await db.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1, t.o, 1, t.p, t.q, t.price FROM unnest($2::int[], $3::int[], $4::int[], $5::numeric[]) AS t(o, p, q, price)`,
      [orgId, items.order, items.product, items.quantity, items.price],
    );
  }
  await db.query(
    `INSERT INTO import_rows (org_id, import_id, row_number, outcome, order_id, reason)
     SELECT $1, $2, t.r, t.o, t.order_id, t.reason FROM unnest($3::int[], $4::text[], $5::int[], $6::text[]) AS t(r, o, order_id, reason)`,
    [orgId, message.importId, outcome.row, outcome.outcome, outcome.order, outcome.reason],
  );
  return { done: orders.id.length, failed: outcome.row.length - orders.id.length, skipped: already.size };
}

/** Record that every row of a batch failed, for a batch that could not be processed at all (used when it lands in the dead-letter queue). */
export async function failBatch(db: Db, orgId: string, message: ImportMessage, reason: string): Promise<number> {
  const result = await db.query<{ row_number: number }>(
    `INSERT INTO import_rows (org_id, import_id, row_number, outcome, reason)
     SELECT $1, $2, r, 'failed', $4 FROM unnest($3::int[]) AS r
     ON CONFLICT (org_id, import_id, row_number) DO NOTHING RETURNING row_number`,
    [orgId, message.importId, message.rows.map((r) => r.row), reason.slice(0, 300)],
  );
  return result.length;
}

export async function refuseImport(db: Db, orgId: string, importIdValue: string, reason: string): Promise<void> {
  await db.query(
    `UPDATE imports SET status = 'refused', refused_reason = $3, updated_at = now() WHERE org_id = $1 AND import_id = $2 AND status = 'processing'`,
    [orgId, importIdValue, reason.slice(0, 300)],
  );
}

export async function markQueueFailed(db: Db, orgId: string, importIdValue: string): Promise<void> {
  await db.query(`UPDATE imports SET status = 'queue_failed', updated_at = now() WHERE org_id = $1 AND import_id = $2`, [orgId, importIdValue]);
}

// ---- the status tool ------------------------------------------------------------------------------------------------

const MAX_LISTED_FAILURES = 10;

export async function importStatus(db: Db, orgId: string, userId: string, id: string): Promise<z.infer<typeof importStatusOutput>> {
  // Only the person's OWN imports in their own company. The same answer whether the id does not exist or belongs to someone else.
  const [row] = await db.query<{ status: "processing" | "refused" | "queue_failed"; total_rows: number; refused_reason: string | null; created_at: string }>(
    `SELECT status, total_rows, refused_reason, created_at::text AS created_at FROM imports WHERE org_id = $1 AND import_id = $2 AND user_id = $3`,
    [orgId, id, userId],
  );
  if (!row) throw new UserError(`You have no import with the id ${id}. Check the id that bulk_import_orders gave you.`);
  const [counts] = await db.query<{ done: number; failed: number }>(
    `SELECT count(*) FILTER (WHERE outcome = 'done')::int AS done, count(*) FILTER (WHERE outcome = 'failed')::int AS failed
     FROM import_rows WHERE org_id = $1 AND import_id = $2`,
    [orgId, id],
  );
  const failures = await db.query<{ row_number: number; reason: string }>(
    `SELECT row_number, reason FROM import_rows WHERE org_id = $1 AND import_id = $2 AND outcome = 'failed' ORDER BY row_number LIMIT ${MAX_LISTED_FAILURES}`,
    [orgId, id],
  );
  const processed = counts!.done + counts!.failed;
  const finished = row.status === "processing" && processed >= row.total_rows;
  return {
    importId: id,
    status: row.status === "processing" && finished ? "finished" : row.status,
    finished: finished || row.status !== "processing",
    totalRows: row.total_rows,
    done: counts!.done,
    failed: counts!.failed,
    notYetProcessed: Math.max(0, row.total_rows - processed),
    ...(row.refused_reason ? { refusedReason: row.refused_reason } : {}),
    failures: failures.map((f) => ({ row: f.row_number, reason: f.reason })),
    moreFailures: Math.max(0, counts!.failed - failures.length),
    startedAt: row.created_at,
  };
}
