"use client";

import { useRef } from "react";

/** A press this soon after a success means what was just sent, not another one. */
const SAME_FOR_MS = 5000;

/**
 * The key by which the server knows one sending again (a contact, a paid order), however often it arrives. `take(what)`
 * gives the key for a press: the one before while `what` is the same and it has no answer, or had it a moment ago.
 * `done(what)`: it went through, and the form now holds this. `drop()`: it did not, and the next press is another try.
 * `seen()`: the page shows what came of it, so the next press means another one; nothing while it has no answer.
 */
export function useSendingKey() {
  const last = useRef<{ key: string; what: string; doneAt?: number }>(null);
  return {
    take(what: string) {
      const { current } = last;
      if (current?.what === what && (!current.doneAt || Date.now() - current.doneAt < SAME_FOR_MS)) return current.key;
      last.current = { key: crypto.randomUUID(), what };
      return last.current.key;
    },
    done(what: string) {
      if (last.current) last.current = { key: last.current.key, what, doneAt: Date.now() };
    },
    seen() {
      if (last.current?.doneAt) last.current = null;
    },
    drop() {
      last.current = null;
    },
  };
}
