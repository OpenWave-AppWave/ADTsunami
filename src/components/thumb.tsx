"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { ImageOff, LayoutGrid, Video } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { cn } from "cn";

const SIZE = { 40: "size-10", 48: "size-12", 64: "size-16", 96: "size-24", 160: "size-40", fill: "size-full" } as const;
const ICON = { image: ImageOff, video: Video, carousel: LayoutGrid } as const;
const noop = () => () => {};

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
  // The image is created only after hydration, so its load and error events always reach React: a server-rendered
  // image can settle before hydration, and a deferred lazy image reports complete with naturalWidth 0 like a broken one.
  const hydrated = useSyncExternalStore(noop, () => true, () => false);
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
  if (!hydrated) return alt ? <span role="img" aria-label={alt} className={box} /> : <span aria-hidden className={box} />;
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
      onError={next}
      onLoad={() => setState((s) => ({ ...s, loaded: true }))}
      data-loaded={current.loaded || undefined}
      className={cn(box, "object-cover opacity-0 transition-opacity duration-150 data-loaded:opacity-100 motion-reduce:transition-none")}
    />
  );
}
