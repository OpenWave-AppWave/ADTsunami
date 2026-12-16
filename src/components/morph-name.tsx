import { type ReactNode, ViewTransition } from "react";

/**
 * A name that morphs between a list row and its detail heading when the navigation renders both in one commit
 * (cached pages). Use the same `name` on both sides, e.g. `contact-<id>`. Browsers without View Transitions, and
 * navigations that show a skeleton first, simply swap.
 */
export function MorphName({ name, children }: { name: string; children: ReactNode }) {
  return (
    <ViewTransition name={name} share="morph" default="none">
      {/* Inline boxes that wrap cannot be snapshotted: one box, truncation kept by the parent. */}
      <span className="inline-block max-w-full truncate align-bottom">{children}</span>
    </ViewTransition>
  );
}
