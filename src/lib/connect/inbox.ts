import { and, eq, inArray } from "drizzle-orm";
import { oceanInbox } from "@/db/schema";
import { db } from "@/lib/db";
import { fingerprint } from "@/lib/ocean/signature";
import { derivedKeys } from "@/lib/secrets";
import type { Tx } from "@/lib/team";

export type Failure = { ok: false; status: 400 | 404 | 409 | 422; code: string; message: string };
export type Outcome<T> = { ok: true; value: T; status?: 200 | 201; /** The stored answer to a request that was already applied. */ replayed?: true } | Failure;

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
 * The id and the request are kept only as fingerprints under a key: a short note or an email used as an id could be
 * guessed from a plain hash.
 */
export async function once<T>(source: string, id: string, type: string, request: unknown, work: (tx: Tx) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  // Under every key, the current one first: a retry after a rotation is still a retry.
  const prints = derivedKeys("ocean_inbox").map((key) => ({ eventId: fingerprint(key, [source, id]), requestHash: fingerprint(key, [type, request]) }));
  const [{ eventId, requestHash }, ...older] = prints;
  return atomically<T>(async (tx) => {
    // A copy sent at the same moment waits here until the first one is done.
    const [fresh] = await tx.insert(oceanInbox).values({ sourceId: source, eventId, type, requestHash, status: 0 }).onConflictDoNothing().returning({ eventId: oceanInbox.eventId });
    const stored = fresh ? older.map((p) => p.eventId) : [eventId];
    const [seen] = stored.length ? await tx.select().from(oceanInbox).where(and(eq(oceanInbox.sourceId, source), inArray(oceanInbox.eventId, stored))) : [];
    if (fresh && !seen) {
      const outcome = await work(tx);
      if (outcome.ok) await tx.update(oceanInbox).set({ status: outcome.status ?? 200, result: outcome.value }).where(and(eq(oceanInbox.sourceId, source), eq(oceanInbox.eventId, eventId)));
      return outcome;
    }
    if (fresh) await tx.delete(oceanInbox).where(and(eq(oceanInbox.sourceId, source), eq(oceanInbox.eventId, eventId)));
    if (!prints.some((p) => p.requestHash === seen?.requestHash)) return { ok: false, status: 422, code: "idempotency_key_reused", message: "This Idempotency-Key was used for another request" };
    return { ok: true, value: seen.result as T, status: seen.status as 200 | 201, replayed: true };
  });
}
