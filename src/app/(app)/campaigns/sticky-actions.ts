// Row actions stay pinned to the right edge of a scrolling table. The cell needs an opaque fill, so it repeats the
// row's own states (hover and keyboard focus = accent, an open menu or a selected row = muted); the hairline at its
// leading edge separates it from the columns that scroll under it.
const pinned = "sticky right-0 bg-card shadow-[inset_1px_0_0_var(--border)]";

export const stickyActionHead = pinned;

export const stickyActionCell = `${pinned} [tr:hover>&]:bg-accent [tr:has(:focus-visible)>&]:bg-accent [tr:has([aria-expanded=true])>&]:bg-muted [tr[data-state=selected]>&]:bg-muted`;

// The name stays in view while the figures scroll under it: the same recipe at the left edge, once there is room for it.
export const stickyNameCell =
  "@md:sticky @md:left-0 @md:z-[1] @md:bg-card @md:shadow-[inset_-1px_0_0_var(--border)] @md:[tr:hover>&]:bg-accent @md:[tr:has(:focus-visible)>&]:bg-accent @md:[tr[data-state=selected]>&]:bg-muted";

// Inside a table the action buttons show only their icons until the table (its @container) has room for the labels;
// the label text then stays in the accessible name (sr-only), so names do not change. An icon shows only while its
// label is hidden: beside the word it would be decoration (DESIGN.md §8). Icons carry `data-icon` and start hidden.
export const actionLabelsFrom = {
  xl: "[&_[data-label]]:sr-only [&_[data-icon]]:block @xl:[&_[data-label]]:not-sr-only @xl:[&_[data-icon]]:hidden",
  "3xl": "[&_[data-label]]:sr-only [&_[data-icon]]:block @3xl:[&_[data-label]]:not-sr-only @3xl:[&_[data-icon]]:hidden",
  never: "[&_[data-label]]:sr-only [&_[data-icon]]:block",
} as const;
