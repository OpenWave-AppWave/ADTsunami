"use client";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";

/** Re-renders the page from the server `everyMs` after it last did, while the tab is visible (e.g. while a sync runs). */
export function AutoRefresh({ everyMs }: { everyMs: number }) {
  const router = useRouter();
  const [rendering, startTransition] = useTransition();
  useEffect(() => {
    // The next one waits until this one is on the page: a slow page must not pile them up.
    if (rendering) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") startTransition(() => router.refresh());
    }, everyMs);
    return () => clearInterval(timer);
  }, [router, everyMs, rendering]);
  return null;
}

/** Renders the page from the server once more, when something it had to go without has arrived. */
export function RefreshOnce() {
  const router = useRouter();
  useEffect(() => router.refresh(), [router]);
  return null;
}
