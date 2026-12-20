import { cn } from "cn";
import type { NumberFormat } from "@/lib/alert-messages";

/** The words of a change, from the page's own messages (each page names what it compares against). */
export type DeltaWords = (key: "up" | "down" | "same" | "new" | "none" | "better" | "worse", values?: { value: string }) => string;

/**
 * Change against the previous period, said in words ("Spadek o 8% vs poprzednie 7 dni, lepiej"). Colour only repeats
 * what the words say: a cost that drops is good news, so the verdict is written out and the hue follows it.
 */
export function DeltaChange({ d, better, words, format }: { d: number | "new" | null; better: "up" | "down" | null; words: DeltaWords; format: NumberFormat }) {
  if (d === null) return <p className="text-xs text-muted-foreground">{words("none")}</p>;
  if (d === "new") return <p className="text-xs text-text-secondary">{words("new")}</p>;
  const good = better === null || d === 0 ? null : d > 0 === (better === "up");
  const value = format.number(Math.abs(d), { style: "percent", maximumFractionDigits: 1 });
  return (
    <p className={cn("text-xs tabular-nums", good === true ? "text-success" : good === false ? "text-destructive" : "text-text-secondary")}>
      {d === 0 ? words("same") : words(d > 0 ? "up" : "down", { value })}
      {good !== null && `, ${words(good ? "better" : "worse")}`}
    </p>
  );
}
