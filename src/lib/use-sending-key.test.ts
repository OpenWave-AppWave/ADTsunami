import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSendingKey } from "./use-sending-key";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** The hook as a form has it. */
function sendingKey() {
  let given: ReturnType<typeof useSendingKey> | undefined;
  renderToString(
    createElement(function Form() {
      given = useSendingKey();
      return null;
    }),
  );
  return given as ReturnType<typeof useSendingKey>;
}

it("keeps the key while the same has no answer, however long that takes", () => {
  const sending = sendingKey();
  const key = sending.take("a");
  vi.advanceTimersByTime(600_000);
  expect(sending.take("a")).toBe(key);
  expect(sending.take("b")).not.toBe(key);
});

it("keeps it for 5 seconds after a success, for what the form holds then", () => {
  const sending = sendingKey();
  const key = sending.take("call, with a note");
  sending.done("call");
  vi.advanceTimersByTime(4_900);
  expect(sending.take("call")).toBe(key);
  vi.advanceTimersByTime(200);
  const next = sending.take("call");
  expect(next).not.toBe(key);
  sending.done("call");
  expect(sending.take("email")).not.toBe(next);
});

it("gives another one after a failure", () => {
  const sending = sendingKey();
  const key = sending.take("a");
  sending.drop();
  expect(sending.take("a")).not.toBe(key);
});

it("gives another one within the 5 seconds once the page shows what came of it, never for one without an answer", () => {
  const sending = sendingKey();
  const key = sending.take("a");
  // What is seen then came of the one before.
  sending.seen();
  expect(sending.take("a")).toBe(key);
  sending.done("a");
  expect(sending.take("a")).toBe(key);
  sending.seen();
  expect(sending.take("a")).not.toBe(key);
});
