import type { JsonResult } from "./client";
import { errorReply, eventReply, type EventResult, type EventType, REJECTIONS, type Rejection, RESULT } from "./contract";

const MINUTE = 60;
const HOUR = 3600;
/** Waits between attempts: 1 minute growing to 6 hours, about 3 days in all; then the event is dead until sent again. */
export const RETRY_DELAYS_S: readonly number[] = [MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 4 * HOUR, ...Array<number>(11).fill(6 * HOUR)];
/** How long a claimed event belongs to one worker: longer than an attempt can take. */
export const LEASE_MS = 2 * 60_000;

/**
 * Whether a waiting event may still take in a newer change. Only before its first attempt: afterwards the receiver may
 * have it, and would drop the newer state as a duplicate. Count the attempt when claiming the row, not after sending.
 */
export const canMerge = (row: { attempts: number }) => row.attempts === 0;

/** When to try again after `attempts` attempts; null when they are used up. A longer Retry-After (up to 6 h) is honoured. */
export function nextAttemptAt(attempts: number, now: Date, retryAfterS: number | null = null): Date | null {
  const delay = RETRY_DELAYS_S[attempts - 1];
  if (delay === undefined) return null;
  return new Date(now.getTime() + Math.max(delay, Math.min(retryAfterS ?? 0, 6 * HOUR)) * 1000);
}

export type Outcome<T extends EventType> =
  | { kind: "delivered"; duplicate: boolean; result: EventResult<T> }
  /** Final: the same event would be refused again. */
  | { kind: "rejected"; code: Rejection }
  | { kind: "retry"; code: string; retryAfterS: number | null }
  /** The other side disconnected: close the connection here too. */
  | { kind: "closed" };

/** What an answer to an event means. Everything unclear is worth another attempt: the event's id makes it safe. */
export function classify<T extends EventType>(type: T, answer: JsonResult): Outcome<T> {
  if (!answer.ok) return { kind: "retry", code: answer.error, retryAfterS: null };
  const retry = (code: string): Outcome<T> => ({ kind: "retry", code, retryAfterS: answer.retryAfterS });
  if (answer.status >= 200 && answer.status < 300) {
    const reply = eventReply.safeParse(answer.body);
    if (!reply.success) return retry("bad_reply");
    // An older app that does not know this event did nothing with it.
    if (reply.data.status === "ignored") return { kind: "rejected", code: "unsupported" };
    const result = RESULT[type].safeParse(reply.data.result);
    return result.success ? { kind: "delivered", duplicate: reply.data.status === "duplicate", result: result.data as EventResult<T> } : retry("bad_reply");
  }
  if (answer.status === 410) return { kind: "closed" };
  const code = errorReply.safeParse(answer.body).data?.error.code;
  const known = REJECTIONS.find((r) => r === code);
  if (known && answer.status >= 400 && answer.status < 500) return { kind: "rejected", code: known };
  return retry(code ?? `http_${answer.status}`);
}
