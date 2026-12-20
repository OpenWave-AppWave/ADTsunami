// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
/*
 * One look for every text-like control (Input, Textarea, Select and Combobox triggers, DateField).
 * Almanach: a white field boxed by the strong rule, 2 px corners; hover tightens the rule to ink.
 * State map (Input / Field): empty · filled · hover · focus · invalid · invalid+focus · read-only · disabled.
 * 32 px visual, 40 px hit area (44 on touch, owner #38.1); 16 px text on phones so iOS never zooms.
 * The boundary is an inset shadow at ≥ 3:1, so focus can add the global outline without a layout change.
 * Invalid shows a red boundary and shakes once when the error appears (CSS: the animation starts when the attribute
 * does); the focus ring stays the global 2 px ring in every state.
 */
export const controlClass = [
  "w-full min-w-0 rounded-md bg-field text-base text-foreground md:text-sm",
  "shadow-[inset_0_0_0_1px_var(--input)] transition-[background-color] duration-150 ease-[ease]",
  "placeholder:text-placeholder hover:shadow-[inset_0_0_0_1px_var(--foreground)]",
  // Read-only is printed, not boxed: no field, a dotted baseline (you can select and copy, not type).
  // `[readonly]`, not `:read-only`: the pseudo-class also matches buttons and selects.
  "[&[readonly]]:bg-transparent [&[readonly]]:shadow-[inset_0_-1px_0_var(--border)] [&[readonly]]:hover:shadow-[inset_0_-1px_0_var(--border)]",
  "disabled:cursor-not-allowed disabled:bg-muted disabled:text-disabled disabled:shadow-[inset_0_0_0_1px_var(--border)]",
  "aria-invalid:shadow-[inset_0_0_0_1px_var(--destructive)] aria-invalid:animate-shake",
].join(" ")

/**
 * Hit area for anything that can carry a pseudo-element (buttons, triggers, links): an ::after 40 px tall (44 on a
 * coarse pointer) centred on the control, at least as wide as it. The look stays small (owner #38.1). Neighbours keep
 * ≥ 8 px between them (12 on touch) so two hit areas never overlap; a scrolling parent must leave room (padding).
 */
export const hitClass =
  "relative after:absolute after:inset-x-0 after:top-1/2 after:h-10 after:min-h-full after:-translate-y-1/2 after:content-[''] pointer-coarse:after:h-11"

/**
 * Hit area for an <input>, which has no pseudo-elements: the element is 40 px (44 on touch) with a transparent 4 px
 * (6 px) border above and below, the field and its rule drawn on the padding box, so the visible field stays 32 px.
 * Focus is drawn inside the field (2 px ink, red when invalid) so the ring hugs the visible box, not the hit area.
 */
export const fieldHitClass = [
  "h-10 border-y-4 border-transparent bg-clip-padding pointer-coarse:h-11 pointer-coarse:border-y-[6px]",
  "focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ring)] focus-visible:aria-invalid:shadow-[inset_0_0_0_2px_var(--destructive)]",
].join(" ")
