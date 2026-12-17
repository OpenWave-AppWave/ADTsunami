"use client";

import { useCallback, useState } from "react";

/**
 * Runs a task that waits on the network (a `runLong` call: Meta, Zernio, Runware, SMTP) and tracks whether it is
 * running. Not a React transition on purpose: React 19 entangles async transitions, so a link clicked while one is
 * pending would wait for it (the member could not leave the page during a long generation). The same shape as
 * `useTransition`, so call sites read alike.
 */
export function useLongTask(): [boolean, (task: () => unknown) => void] {
  const [running, setRunning] = useState(0);
  const run = useCallback((task: () => unknown) => {
    setRunning((n) => n + 1);
    void Promise.resolve()
      .then(task)
      .finally(() => setRunning((n) => n - 1));
  }, []);
  return [running > 0, run];
}
