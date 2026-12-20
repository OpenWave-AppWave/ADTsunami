"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { useEffect } from "react";

/**
 * Records how the person last interacted, as `data-input="pointer" | "keyboard"` on <html>. Motion that answers a
 * pointer (a list unrolling from its trigger) is skipped when the same thing is opened from the keyboard: someone
 * moving with arrows and Enter wants the list now, not a performance. Render once, near the root.
 */
export function InputModality() {
  useEffect(() => {
    const root = document.documentElement;
    const pointer = () => (root.dataset.input = "pointer");
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      root.dataset.input = "keyboard";
    };
    window.addEventListener("pointerdown", pointer, { capture: true, passive: true });
    window.addEventListener("keydown", key, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", pointer, { capture: true });
      window.removeEventListener("keydown", key, { capture: true });
    };
  }, []);
  return null;
}
