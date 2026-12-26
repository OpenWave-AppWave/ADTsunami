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

/**
 * For a page with much on it that waits for one thing: asks `url` for its `state` every `everyMs` while the tab is visible,
 * and renders the page again only when that is no longer the one it was drawn with.
 */
export function RefreshOnChange({ url, state, everyMs }: { url: string; state: string; everyMs: number }) {
  const router = useRouter();
  const [rendering, startTransition] = useTransition();
  useEffect(() => {
    // Nothing is asked until the new page is there: `state` is the old one till then, and another render would replace it.
    if (rendering) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const turn = async () => {
      if (document.visibilityState === "visible") {
        const response = await fetch(url, { cache: "no-store" }).catch(() => null);
        const now = response?.ok ? ((await response.json().catch(() => null)) as { state: string | null } | null) : null;
        if (stopped) return;
        // Signed out, too: the page then says so. After a failed read it is asked again.
        if ((now && now.state !== state) || response?.status === 401) startTransition(() => router.refresh());
      }
      timer = setTimeout(turn, everyMs);
    };
    timer = setTimeout(turn, everyMs);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [router, url, state, everyMs, rendering]);
  return null;
}

/** Renders the page from the server once more, when something it had to go without has arrived. */
export function RefreshOnce() {
  const router = useRouter();
  useEffect(() => router.refresh(), [router]);
  return null;
}
