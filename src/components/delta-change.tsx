import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { cn } from "cn";
import type { NumberFormat } from "@/lib/alert-messages";

/** The words of a change, from the page's own messages (each page names what it compares against). */
export type DeltaWords = (key: "up" | "down" | "same" | "new" | "none" | "better" | "worse", values?: { value: string }) => string;

/** Change against the previous period: arrow and words, colour only as an extra (for costs a drop is good). */
export function DeltaChange({ d, better, words, format }: { d: number | "new" | null; better: "up" | "down" | null; words: DeltaWords; format: NumberFormat }) {
  if (d === null) return <p className="text-xs text-muted-foreground">{words("none")}</p>;
  if (d === "new") return <p className="text-xs font-medium text-text-secondary">{words("new")}</p>;
  const good = better === null || d === 0 ? null : d > 0 === (better === "up");
  const value = format.number(Math.abs(d), { style: "percent", maximumFractionDigits: 1 });
  const Icon = d === 0 ? Minus : d > 0 ? ArrowUp : ArrowDown;
  return (
    <p className={cn("inline-flex items-center gap-1 text-xs font-medium tabular-nums", good === true ? "text-success" : good === false ? "text-destructive" : "text-text-secondary")}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span aria-hidden>{d === 0 ? words("same") : value}</span>
      <span className="sr-only">
        {d === 0 ? words("same") : words(d > 0 ? "up" : "down", { value })}
        {good !== null && `, ${words(good ? "better" : "worse")}`}
      </span>
    </p>
  );
}
