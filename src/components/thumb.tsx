"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { ImageOff, LayoutGrid, Video } from "lucide-react";
import { useState } from "react";
import { cn } from "cn";

const SIZE = { 40: "size-10", 48: "size-12", 64: "size-16", 96: "size-24", 160: "size-40", fill: "size-full" } as const;
const ICON = { image: ImageOff, video: Video, carousel: LayoutGrid } as const;

/**
 * A stored image that is never a blank box (DESIGN.md v3): it tries each source in order (an ad's preview, then its
 * thumbnail), and when none loads it shows a tinted tile with the format's icon, named for screen readers. The box
 * has its size before the image arrives, so a list never jumps; a 1 px inner outline keeps a white image off the page.
 */
export function Thumb({
  sources,
  alt,
  size,
  kind = "image",
  emptyLabel,
  className,
}: {
  sources: string[];
  alt: string;
  size: keyof typeof SIZE;
  kind?: keyof typeof ICON;
  emptyLabel: string;
  className?: string;
}) {
  const key = sources.join("\n");
  const [state, setState] = useState({ key, at: 0, loaded: false });
  // New sources start over (render-time reset, no effect).
  const current = state.key === key ? state : { key, at: 0, loaded: false };
  if (current !== state) setState(current);
  // Both the error event and the mount check may report one failure: move on from this source only once.
  const next = () => setState((s) => (s.key === key && s.at === current.at ? { key, at: s.at + 1, loaded: false } : s));
  const box = cn(
    "relative max-w-none shrink-0 overflow-hidden rounded-xs bg-muted outline-1 -outline-offset-1 outline-foreground/10",
    SIZE[size],
    className,
  );
  const src = sources[current.at];
  if (!src) {
    const Icon = ICON[kind];
    return (
      <span role="img" aria-label={emptyLabel} className={cn(box, "grid place-items-center text-muted-foreground")}>
        <Icon aria-hidden className={size === 40 || size === 48 ? "size-4" : "size-6"} />
      </span>
    );
  }
  const px = size === "fill" ? undefined : size;
  return (
    // App image routes need the session cookie and serve fixed bytes; next/image adds nothing.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      key={src}
      src={src}
      alt={alt}
      width={px}
      height={px}
      loading="lazy"
      decoding="async"
      // An image that settled before hydration fires neither load nor error: read its state once it is in the page.
      ref={(img) => {
        if (!img?.complete || current.loaded) return;
        if (img.naturalWidth === 0) queueMicrotask(next);
        else queueMicrotask(() => setState((s) => (s.loaded ? s : { ...s, loaded: true })));
      }}
      onError={next}
      onLoad={() => setState((s) => ({ ...s, loaded: true }))}
      data-loaded={current.loaded || undefined}
      className={cn(box, "object-cover opacity-0 transition-opacity duration-150 data-loaded:opacity-100 motion-reduce:transition-none")}
    />
  );
}
