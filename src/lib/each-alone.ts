import { cleanError } from "@/lib/clean-error";

/**
 * Does `work` for each item in turn. One that throws is logged by the kind of error and its place in our code, and left to a later run, so one
 * account's bad data cannot stop the accounts after it. An aborted `signal` stops everything.
 */
export async function eachAlone<T>(name: string, items: readonly T[], work: (item: T) => Promise<unknown>, signal?: AbortSignal): Promise<void> {
  for (const item of items) {
    signal?.throwIfAborted();
    try {
      await work(item);
    } catch (error) {
      signal?.throwIfAborted();
      console.error(`${name} failed: ${cleanError(error).stack}`);
    }
  }
}
