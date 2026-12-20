"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

// The shader lives in its own chunk: nothing of it is in the first load, so it can never hold back LCP (DECISIONS #41).
const TideField = dynamic(() => import("@/components/tide-field").then((m) => m.TideField), { ssr: false });

/**
 * The door screens' field, mounted after the first render once the browser is idle. Until then (and without WebGL2)
 * the band is plain paper of the same size, so nothing shifts when the sea appears. Never placed under a form.
 */
export function DoorField() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(() => setReady(true), { timeout: 1200 });
      return () => w.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(() => setReady(true), 300);
    return () => window.clearTimeout(id);
  }, []);
  return <div className="absolute inset-0">{ready && <TideField />}</div>;
}
