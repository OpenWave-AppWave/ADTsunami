// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";

// One period of the AppWave wave: the logo and the progress glyph drift by exactly this much, so the loop is seamless.
const WAVE = "c1.333-2.4 2.667-2.4 4 0s2.667 2.4 4 0";

/** The AppWave wave underline as a static mark (DESIGN.md: empty states). */
export function WaveMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 12" fill="none" aria-hidden="true" className={cn("text-text-decor", className)}>
      <path d="M1 6c3.2-4.4 6.4-4.4 9.6 0s6.4 4.4 9.6 0 6.4-4.4 9.6 0 6.4 4.4 9.2 0" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

/**
 * The wave as a progress glyph (sending, saving, checking); static with reduced motion. `still` stops the drift: a glyph
 * mounted ahead of time but not shown must not loop (an invisible infinite animation still costs frames).
 */
export function ProgressWave({ className, still = false }: { className?: string; still?: boolean }) {
  return (
    <svg viewBox="0 0 16 8" fill="none" aria-hidden="true" className={cn("h-2 w-4 overflow-hidden", className)}>
      <path d={`M-8 4${WAVE.repeat(4)}`} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" className={still ? undefined : "animate-wave-drift"} />
    </svg>
  );
}

/** The glyph each product draws above the shared wave (white on the ink tile). Brand assets: drawn by the apps' own
 * icon.svg, copied here so the mark in the UI and the favicon are one drawing. */
export const GLYPHS = {
  mailocean: "M8.5 10.5 16 16l7.5-5.5",
  adtsunami: "M8.5 15 13 10.5l3 3L23.5 6M18.5 6h5v5",
  hydrophone: "M16 5a2.5 2.5 0 0 1 2.5 2.5V10a2.5 2.5 0 0 1-5 0V7.5A2.5 2.5 0 0 1 16 5ZM10.5 10.5a5.5 5.5 0 0 0 11 0",
  // Echolot: one ping going down and its echo rings (the echo sounder reading the depth under the keel).
  echolot: "M16 5v2.5M12.5 9.5a5 5 0 0 0 7 0M9.5 12.5a9 9 0 0 0 13 0",
} as const;

/**
 * The product mark: a glyph over the mint wave on an ink tile. The wave drifts while the surrounding `group` is
 * hovered. The tile keeps its own radius: it is the brand's drawing, not a UI surface, so the square-corner rule does
 * not apply to it. Mirrored as static files in each app's src/app/icon.svg.
 */
export function LogoMark({ className, glyph }: { className?: string; glyph: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" className={cn("size-7 shrink-0", className)}>
      <rect x="1" y="1" width="30" height="30" rx="9" className="fill-logo-tile stroke-logo-edge" strokeWidth="1" />
      <path d={glyph} className="stroke-background" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      {/* A nested svg clips the wave to a window without ids (several marks can share a page). */}
      <svg x="8" y="17" width="16" height="11" viewBox="0 0 16 11">
        <path d={`M-8 5.5${WAVE.repeat(5)}`} strokeWidth="2.2" strokeLinecap="round" className="stroke-brand group-hover:animate-wave-drift" />
      </svg>
    </svg>
  );
}

/**
 * Mark + product name. Almanach sets the name in the sans at 500, lowercase like the products already write it, with
 * tracking pulled in a hair (−0.01 em) so it holds together as a word-shape beside the tile. `large` on standalone
 * pages (sign-in, invite, unsubscribe).
 */
export function Wordmark({
  className,
  large = false,
  name,
  glyph,
}: {
  className?: string;
  large?: boolean;
  /** Required: a default once put the Mailocean name on ADTsunami's public pages (Hydrophone report, C). */
  name: string;
  glyph: string;
}) {
  return (
    <span className={cn("group inline-flex items-center leading-none font-medium tracking-[-0.01em]", large ? "gap-3 text-2xl" : "gap-2 text-base", className)}>
      <LogoMark glyph={glyph} className={large ? "size-9" : "size-6"} />
      {name}
    </span>
  );
}
