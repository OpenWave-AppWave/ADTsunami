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

/** The wave as a progress glyph (sending, saving, checking); static with reduced motion. */
export function ProgressWave({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 8" fill="none" aria-hidden="true" className={cn("h-2 w-4 overflow-hidden", className)}>
      <path d={`M-8 4${WAVE.repeat(4)}`} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" className="animate-wave-drift" />
    </svg>
  );
}

/**
 * The ADTsunami mark: a rising trend arrow (ad results) over a mint wave on an ink tile. The wave drifts while the
 * surrounding `group` is hovered. Mirrored as static files in src/app/icon.svg, favicon.ico and apple-icon.png.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" className={cn("size-7 shrink-0", className)}>
      <rect x="1" y="1" width="30" height="30" rx="9" className="fill-logo-tile stroke-logo-edge" strokeWidth="1" />
      <path d="M8.5 15 13 10.5l3 3L23.5 6M18.5 6h5v5" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      {/* A nested svg clips the wave to a window without ids (several marks can share a page). */}
      <svg x="8" y="17" width="16" height="11" viewBox="0 0 16 11">
        <path d={`M-8 5.5${WAVE.repeat(5)}`} stroke="#6ee7b7" strokeWidth="2.2" strokeLinecap="round" className="group-hover:animate-wave-drift" />
      </svg>
    </svg>
  );
}

/** Mark and lowercase name; `large` on the standalone pages (sign-in, invite, unsubscribe); `nameClassName` hides the name where room runs out. */
export function Wordmark({ className, nameClassName, large = false }: { className?: string; nameClassName?: string; large?: boolean }) {
  return (
    <span className={cn("group inline-flex items-center leading-none font-semibold tracking-tight", large ? "gap-3 text-2xl" : "gap-2.5 text-lg", className)}>
      <LogoMark className={large ? "size-10" : undefined} />
      <span className={nameClassName}>adtsunami</span>
    </span>
  );
}
