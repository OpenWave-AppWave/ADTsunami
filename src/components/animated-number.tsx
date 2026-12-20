"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { cn } from "cn";
import { useFormatter } from "next-intl";
import { useState } from "react";
import { splitUnit, Unit } from "@/components/figure";

// next-intl's own option type (its `useGrouping` is narrower than Intl's).
type Options = Parameters<ReturnType<typeof useFormatter>["number"]>[2];

/**
 * A figure that changes in place: when the value changes (a new period, a refresh), only the digits that differ roll,
 * 0.6em with a fade, upward when the value rises and downward when it falls (motion.css, `roll-*`). Positions are
 * matched from the right, so 99 → 100 rolls the two nines to zeros while the new leading 1 rolls into a slot that opens
 * from zero width (and 100 → 99 closes it), so the number never jumps sideways; nothing counts
 * through intermediate values. Tabular figures keep every digit the same width. The first render is static, server
 * HTML and screen readers get the final value only, and reduced motion turns the roll into a short fade. A currency or
 * unit beside the number steps down to 0.6 em, as in Figure; only the number rolls.
 */
export function AnimatedNumber({ value, options, className }: { value: number; options?: Options; className?: string }) {
  const format = useFormatter();
  const text = format.number(value, options);
  // The previous value is state set during render (React's "previous props" pattern): safe under StrictMode.
  const [snap, setSnap] = useState({ value, text, prevValue: value, prevText: text, run: 0 });
  if (snap.text !== text) setSnap({ value, text, prevValue: snap.value, prevText: snap.text, run: snap.run + 1 });

  const changed = snap.run > 0 && snap.prevText !== snap.text;
  const dir = snap.value >= snap.prevValue ? "up" : "down";
  const run = snap.run;
  const unit = splitUnit(text);
  const chars = [...unit.body];
  const old = [...splitUnit(snap.prevText).body];
  return (
    <span className={cn("inline-flex tabular-nums", className)}>
      <span aria-hidden="true" className="inline-flex items-baseline">
        <Unit side="before">{unit.before}</Unit>
        {/* Leading characters the new value no longer has: they roll out while their slot closes. */}
        {changed &&
          old.slice(0, Math.max(0, old.length - chars.length)).map((was, i) => (
            <span key={`gone-${run}-${i}`} className="roll-digit" data-dir={dir} data-shrink="">
              <span data-old="">{was}</span>
            </span>
          ))}
        {chars.map((ch, i) => {
          const fromRight = chars.length - 1 - i;
          const was = old[old.length - 1 - fromRight];
          // A leading character the old value did not have opens its slot instead of pushing the number over.
          const grow = changed && was === undefined;
          const roll = changed && was !== ch && /\d/.test(ch);
          return (
            <span key={`${fromRight}-${roll || grow ? run : 0}`} className="roll-digit" data-dir={roll ? dir : undefined} data-grow={grow ? "" : undefined}>
              <span data-new="">{ch}</span>
              {roll && was !== undefined && /\d/.test(was) && <span data-old="">{was}</span>}
            </span>
          );
        })}
        <Unit side="after">{unit.after}</Unit>
      </span>
      <span className="sr-only">{text}</span>
    </span>
  );
}
