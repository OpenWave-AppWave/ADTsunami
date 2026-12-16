"use client";

import { cn } from "cn";
import { useFormatter } from "next-intl";
import { useLayoutEffect, useRef } from "react";

const DURATION = 600;
// next-intl's own option type (its `useGrouping` is narrower than Intl's).
type Options = Parameters<ReturnType<typeof useFormatter>["number"]>[2];

/**
 * A number that counts to its new value and glows briefly when it changes (a new range, a refresh). The first render
 * shows the final value, so server HTML and screen readers never see the count; with reduced motion it just swaps.
 */
export function AnimatedNumber({ value, options, className }: { value: number; options?: Options; className?: string }) {
  const format = useFormatter();
  const box = useRef<HTMLSpanElement>(null);
  const digits = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);

  // Layout effect: the old value is back on screen before the browser paints React's final text.
  useLayoutEffect(() => {
    const el = box.current;
    // Write to React's own text node, so later renders keep updating it.
    const node = digits.current?.firstChild;
    const from = shown.current;
    if (!el || !(node instanceof Text) || from === value) return;
    el.classList.remove("value-flash");
    void el.offsetWidth; // restarts the glow when values change in quick succession
    el.classList.add("value-flash");
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      shown.current = value;
      return;
    }
    const start = performance.now();
    node.data = format.number(from, options);
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - start) / DURATION);
      const current = from + (value - from) * (1 - (1 - t) ** 4);
      // Whole steps while counting unless the value itself has decimals.
      shown.current = t === 1 ? value : Number.isInteger(value) ? Math.round(current) : current;
      node.data = format.number(shown.current, options);
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => {
      cancelAnimationFrame(frame);
      node.data = format.number(value, options);
    };
  }, [value, options, format]);

  return (
    <span ref={box} className={cn("-mx-1 px-1 tabular-nums", className)}>
      <span ref={digits} aria-hidden="true">
        {format.number(value, options)}
      </span>
      <span className="sr-only">{format.number(value, options)}</span>
    </span>
  );
}
