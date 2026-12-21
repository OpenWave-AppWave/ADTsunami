// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { cn } from "cn";

/**
 * DeltaChip (DESIGN.md v3): a change against the previous period as a compact chip: arrow, signed percentage and, when
 * the direction is good or bad news, the verdict word. The tint follows the verdict, not the direction (a falling cost
 * is good news). Screen readers get the whole sentence instead of the chip.
 */
export function DeltaChip({
  direction,
  text,
  verdict,
  verdictText,
  sentence,
}: {
  direction: "up" | "down" | "same";
  /** The signed value as shown, "+12%". */
  text: string;
  verdict?: "better" | "worse";
  verdictText?: string;
  /** The change in words, for screen readers: "Wzrost o 12% wobec poprzednich 7 dni, gorzej". */
  sentence: string;
}) {
  const Arrow = direction === "up" ? ArrowUp : direction === "down" ? ArrowDown : Minus;
  return (
    <span className="inline-flex">
      <span
        aria-hidden
        className={cn(
          "inline-flex h-5 items-center gap-1 rounded-sm px-1.5 text-xs font-medium whitespace-nowrap tabular-nums",
          verdict === "better" ? "bg-success-bg text-success" : verdict === "worse" ? "bg-destructive-bg text-destructive" : "bg-muted text-text-secondary",
        )}
      >
        <Arrow className="size-3" />
        {text}
        {verdict && verdictText && <span className="font-normal">{verdictText}</span>}
      </span>
      <span className="sr-only">{sentence}</span>
    </span>
  );
}
