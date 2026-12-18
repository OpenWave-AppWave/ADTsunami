// Row actions stay pinned to the right edge of a scrolling table. The cell needs an opaque
// background, so the row's translucent hover/open/selected tints are layered on as gradients.
const pinned = "sticky right-0 bg-dense-solid shadow-[inset_1px_0_0_var(--border)]";

export const stickyActionHead = pinned;

export const stickyActionCell = `${pinned} [tr:hover>&]:bg-linear-to-r [tr:hover>&]:from-accent/70 [tr:hover>&]:to-accent/70 [tr:has([aria-expanded=true])>&]:bg-linear-to-r [tr:has([aria-expanded=true])>&]:from-accent/70 [tr:has([aria-expanded=true])>&]:to-accent/70 [tr[data-state=selected]>&]:bg-linear-to-r [tr[data-state=selected]>&]:from-brand/8 [tr[data-state=selected]>&]:to-brand/8`;

// Inside a table the action buttons show only their icons until the table (its @container) has room for the
// labels; the label text then stays in the accessible name (sr-only), so names do not change.
export const actionLabelsFrom = {
  xl: "[&_[data-label]]:sr-only @xl:[&_[data-label]]:not-sr-only",
  "3xl": "[&_[data-label]]:sr-only @3xl:[&_[data-label]]:not-sr-only",
  never: "[&_[data-label]]:sr-only",
} as const;
