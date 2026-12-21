// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { ExternalLink } from "lucide-react";

/**
 * LinkChip (DESIGN.md v3): an address inside running text as a compact chip: the host in 500, the rest of the path
 * quiet and cut short, an external-link mark. It always opens in a new tab without handing the page over
 * (`noopener noreferrer nofollow`). The accessible name stays the whole address plus `newTab`, so nothing is hidden by
 * the cut. `href` must already be a parsed http(s) URL: the caller owns that check.
 */
export function LinkChip({ href, children, newTab }: { href: string; children: string; newTab: string }) {
  const url = new URL(href);
  const rest = `${url.pathname === "/" ? "" : url.pathname}${url.search}${url.hash}`;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="mx-0.5 inline-flex h-6 max-w-full items-center gap-1 rounded-sm bg-accent px-1.5 align-middle text-xs text-foreground underline-offset-2 hover:underline"
    >
      <span className="sr-only">
        {children} ({newTab})
      </span>
      <span aria-hidden className="font-medium whitespace-nowrap">
        {url.host.replace(/^www\./, "")}
      </span>
      {rest && (
        <span aria-hidden className="min-w-0 truncate text-text-secondary">
          {rest}
        </span>
      )}
      <ExternalLink aria-hidden className="size-3 shrink-0 text-muted-foreground" />
    </a>
  );
}
