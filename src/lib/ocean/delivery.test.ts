import { describe, expect, it } from "vitest";
import type { EventType } from "./contract";
import { canMerge, classify, nextAttemptAt, RETRY_DELAYS_S } from "./delivery";
import replies from "./fixtures/replies.json";

describe("classify", () => {
  it.each(replies)("$name", ({ type, status, body, outcome, code }) => {
    expect(classify(type as EventType, { ok: true, status, body, retryAfterS: null })).toMatchObject({ kind: outcome, ...(code && { code }) });
  });

  it("tries again after a network failure and passes on Retry-After", () => {
    expect(classify("record.send", { ok: false, error: "timeout" })).toEqual({ kind: "retry", code: "timeout", retryAfterS: null });
    expect(classify("record.send", { ok: true, status: 429, body: null, retryAfterS: 90 })).toEqual({ kind: "retry", code: "http_429", retryAfterS: 90 });
  });
});

describe("the schedule", () => {
  const now = new Date("2026-12-22T00:00:00Z");
  const wait = (attempts: number, after?: number) => (nextAttemptAt(attempts, now, after)!.getTime() - now.getTime()) / 1000;

  it("grows from a minute to 6 hours, gives up after about 3 days", () => {
    expect(wait(1)).toBe(60);
    expect(wait(RETRY_DELAYS_S.length)).toBe(6 * 3600);
    expect([...RETRY_DELAYS_S]).toEqual([...RETRY_DELAYS_S].sort((a, b) => a - b));
    const hours = RETRY_DELAYS_S.reduce((a, b) => a + b, 0) / 3600;
    expect(hours).toBeGreaterThan(70);
    expect(hours).toBeLessThan(76);
    expect(nextAttemptAt(RETRY_DELAYS_S.length + 1, now)).toBeNull();
  });

  it("waits as long as the other side asks, within 6 hours", () => {
    expect([wait(1, 10), wait(1, 600), wait(1, 999_999)]).toEqual([60, 600, 6 * 3600]);
  });

  it("merges newer changes only into an event that was never tried", () => {
    expect([canMerge({ attempts: 0 }), canMerge({ attempts: 1 })]).toEqual([true, false]);
  });
});
