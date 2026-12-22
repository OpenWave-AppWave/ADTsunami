import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { oceanInbox } from "@/db/schema";
import { db } from "@/lib/db";
import type { Tx } from "@/lib/team";

export type Failure = { ok: false; status: 400 | 404 | 409 | 422; code: string; message: string };
export type Outcome<T> = { ok: true; value: T; status?: 200 | 201 } | Failure;

class Undo extends Error {
  constructor(readonly failure: Failure) {
    super("undone");
  }
}

/** Runs `work` in one transaction and undoes all of it when it ends in a failure. */
export async function atomically<T>(work: (tx: Tx) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  try {
    return await db.transaction(async (tx) => {
      const outcome = await work(tx);
      if (!outcome.ok) throw new Undo(outcome);
      return outcome;
    });
  } catch (error) {
    if (error instanceof Undo) return error.failure;
    throw error;
  }
}

/**
 * Applies a request once per `source` and `id`: the same one again gets the first answer, another one under the same id
 * is refused. A failure leaves nothing behind, so it can be sent again. `work`'s value is stored: no personal data in it.
 */
export async function once<T>(source: string, id: string, type: string, request: unknown, work: (tx: Tx) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const requestHash = createHash("sha256").update(JSON.stringify([type, request])).digest("hex");
  const row = and(eq(oceanInbox.sourceId, source), eq(oceanInbox.eventId, id));
  return atomically<T>(async (tx) => {
    // A copy sent at the same moment waits here until the first one is done.
    const [fresh] = await tx.insert(oceanInbox).values({ sourceId: source, eventId: id, type, requestHash, status: 0 }).onConflictDoNothing().returning({ eventId: oceanInbox.eventId });
    if (!fresh) {
      const [seen] = await tx.select().from(oceanInbox).where(row);
      if (seen?.requestHash !== requestHash) return { ok: false, status: 422, code: "idempotency_key_reused", message: "This Idempotency-Key was used for another request" };
      return { ok: true, value: seen.result as T, status: seen.status as 200 | 201 };
    }
    const outcome = await work(tx);
    if (outcome.ok) await tx.update(oceanInbox).set({ status: outcome.status ?? 200, result: outcome.value }).where(row);
    return outcome;
  });
}
