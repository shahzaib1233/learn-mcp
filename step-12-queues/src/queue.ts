import { env } from "cloudflare:workers";
import { forTenant } from "./db";
import { failBatch, importMessageSchema, processBatch, refuseImport, type ImportMessage } from "./imports";
import { roleInCompany } from "./members";
import { parseEnvelope } from "./tenant";
import { routeTenant, type RouterEnv } from "./tenants";

// ---------------------------------------------------------------------------
// The queue consumer: this Worker's `queue()` handler. A queue may deliver a message MORE THAN ONCE (at-least-once
// delivery), long after the request that started the work, and the person may have been removed or demoted since. So
// for every message, this handler:
//
//   1. checks the message is exactly what we send (a strict shape and a tenant envelope), and drops anything else;
//   2. re-checks, in the database, that the person who started the import is STILL a member of the company with the
//      admin role: if not, the import is marked refused with a reason and nothing is written;
//   3. checks the import belongs to that company and that person;
//   4. does the batch inside the company's own database transaction (row-level security applies), skipping rows an
//      earlier delivery already did, so a second delivery changes nothing.
//
// What is retried and what is not:
//   - A problem with the DATA (a bad row, an unknown customer) is not an error: that row is recorded as failed, and the
//     batch carries on. Retrying would fail the same way.
//   - A problem with the MESSAGE (not our shape, a company or person that does not match) is dropped: retrying cannot fix it.
//   - A problem with the INFRASTRUCTURE (the database is unreachable, a timeout) throws, and the message is retried with a
//     growing delay. After the retries are used up, Cloudflare moves it to the dead-letter queue, where `handleDeadLetters`
//     records its rows as failed, so the import can still finish and report.
// ---------------------------------------------------------------------------

type Outcome = "done" | "refused" | "dropped";

async function processMessage(body: unknown): Promise<{ outcome: Outcome; detail: string }> {
  const parsed = importMessageSchema.safeParse(body);
  if (!parsed.success) return { outcome: "dropped", detail: "the message is not the shape this queue carries" };
  let envelope;
  try {
    envelope = parseEnvelope(parsed.data.envelope);
  } catch {
    return { outcome: "dropped", detail: "the tenant envelope is not valid" };
  }
  const message: ImportMessage = { envelope, importId: parsed.data.importId, batch: parsed.data.batch, rows: parsed.data.rows };

  // The person's CURRENT standing, read now, not trusted from when the import started.
  const role = await roleInCompany(env.AUTH_DB, envelope.userId, envelope.orgId);
  const database = await routeTenant(env as unknown as RouterEnv, envelope.orgId);

  return forTenant(database.config, envelope.orgId, { write: true, seed: false }, async (db) => {
    const [row] = await db.query<{ user_id: string; status: string }>(`SELECT user_id, status FROM imports WHERE org_id = $1 AND import_id = $2`, [envelope.orgId, message.importId]);
    // Not an import of this company, or not started by this person: someone made this message up, or it is stale.
    if (!row || row.user_id !== envelope.userId) return { outcome: "dropped" as const, detail: "no such import for this company and person" };
    if (row.status !== "processing") return { outcome: "dropped" as const, detail: `the import is already ${row.status}` };
    if (role !== "admin") {
      const reason = role === null ? "The person who started this import is no longer a member of the company." : "The person who started this import is no longer an admin, so it was stopped.";
      await refuseImport(db, envelope.orgId, message.importId, reason);
      return { outcome: "refused" as const, detail: reason };
    }
    const result = await processBatch(db, envelope.orgId, message, new Date().toISOString().slice(0, 10));
    return { outcome: "done" as const, detail: `${result.done} done, ${result.failed} failed, ${result.skipped} skipped` };
  });
}

/** The delay before a retry: 5, 10, 20, 40 seconds, then 60. */
export const retryDelay = (attempts: number) => Math.min(60, 5 * 2 ** Math.max(0, attempts - 1));

export async function handleQueue(batch: MessageBatch<unknown>): Promise<void> {
  if (batch.queue.endsWith("-dlq")) return handleDeadLetters(batch);
  for (const message of batch.messages) {
    try {
      const { outcome, detail } = await processMessage(message.body);
      console.log(JSON.stringify({ event: "import_batch", outcome, detail, attempts: message.attempts }));
      message.ack();
    } catch (error) {
      // Infrastructure trouble: try again later. (Never log the message body: it holds a company's data.)
      console.error(JSON.stringify({ event: "import_batch_retry", attempts: message.attempts, error: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
      message.retry({ delaySeconds: retryDelay(message.attempts) });
    }
  }
}

/**
 * Messages that failed every retry end up here. Nobody is waiting on a request any more, and no person is acting: this
 * handler runs as the Worker itself and does only one small thing, within the company named in the envelope: it records the
 * batch's rows as failed ("could not be processed after several tries"), so the import reaches an end and its status says what happened.
 */
export async function handleDeadLetters(batch: MessageBatch<unknown>): Promise<void> {
  for (const message of batch.messages) {
    try {
      const parsed = importMessageSchema.safeParse(message.body);
      if (!parsed.success) {
        console.error(JSON.stringify({ event: "dead_letter_dropped", reason: "not our shape" }));
        message.ack();
        continue;
      }
      const envelope = parseEnvelope(parsed.data.envelope);
      const database = await routeTenant(env as unknown as RouterEnv, envelope.orgId);
      const marked = await forTenant(database.config, envelope.orgId, { write: true, seed: false }, async (db) => {
        const [row] = await db.query<{ user_id: string }>(`SELECT user_id FROM imports WHERE org_id = $1 AND import_id = $2`, [envelope.orgId, parsed.data.importId]);
        if (!row || row.user_id !== envelope.userId) return 0;
        return failBatch(db, envelope.orgId, { envelope, importId: parsed.data.importId, batch: parsed.data.batch, rows: parsed.data.rows }, "This batch could not be processed after several tries. Import these rows again.");
      });
      console.log(JSON.stringify({ event: "dead_letter", rowsMarkedFailed: marked }));
      message.ack();
    } catch (error) {
      console.error(JSON.stringify({ event: "dead_letter_retry", error: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
      message.retry({ delaySeconds: 30 });
    }
  }
}
