import { cn } from "cn";
import type { ReactNode } from "react";

/** An envelope riding the AppWave wave, drawn in theme tokens so it fits light and dark. Decorative. */
function Illustration({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 80" fill="none" aria-hidden="true" className={className}>
      <ellipse cx="60" cy="66" rx="44" ry="8" className="fill-brand/15" />
      <g className="animate-float">
        <rect x="34" y="16" width="52" height="36" rx="7" className="fill-dense-solid stroke-text-decor" strokeWidth="1.75" />
        <path d="m36 20 24 17 24-17" className="stroke-text-decor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="84" cy="18" r="5" className="fill-brand stroke-dense-solid" strokeWidth="2" />
      </g>
      <path d="M14 62c5.3-6 10.7-6 16 0s10.7 6 16 0 10.7-6 16 0 10.7 6 16 0 10.7-6 16 0 10.7 6 12 0" className="stroke-brand-ink" strokeWidth="2" strokeLinecap="round" />
      <path d="M26 71c4-4 8-4 12 0s8 4 12 0 8-4 12 0 8 4 12 0 8-4 12 0" className="stroke-text-decor" strokeWidth="1.5" strokeLinecap="round" opacity=".6" />
    </svg>
  );
}

/**
 * What is missing, what to do, and one action (DESIGN.md: empty states). `compact` sits inside a panel that already
 * has its own surface (a list with no matches); otherwise it is its own Panel, centred in the content area.
 */
export function EmptyState({
  title,
  description,
  action,
  compact = false,
  headingLevel = 2,
  className,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  headingLevel?: 2 | 3;
  className?: string;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section
      className={cn(
        "grid animate-enter justify-items-center gap-2 text-center",
        compact ? "px-4 py-8" : "glass-panel mx-auto mt-6 w-full max-w-md rounded-xl px-6 py-10",
        className,
      )}
    >
      <Illustration className={compact ? "mb-1 h-16 w-24" : "mb-2 h-20 w-30"} />
      <Heading className="text-base font-semibold">{title}</Heading>
      {description && <p className="max-w-sm text-sm text-text-secondary">{description}</p>}
      {action && <div className="mt-2 flex flex-wrap justify-center gap-2">{action}</div>}
    </section>
  );
}
