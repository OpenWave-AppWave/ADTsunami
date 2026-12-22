import { withoutQueryValues } from "@/lib/db";

/**
 * Does `work` for each item in turn. One that throws is logged by the kind of error alone and left to a later run, so one
 * account's bad data cannot stop the accounts after it. An aborted `signal` stops everything.
 */
export async function eachAlone<T>(name: string, items: readonly T[], work: (item: T) => Promise<unknown>, signal?: AbortSignal): Promise<void> {
  for (const item of items) {
    signal?.throwIfAborted();
    try {
      await withoutQueryValues(work(item));
    } catch (error) {
      signal?.throwIfAborted();
      const { name: kind, message } = error as Error;
      console.error(`${name} failed (${message.startsWith("database query failed") ? message : kind})`);
    }
  }
}
