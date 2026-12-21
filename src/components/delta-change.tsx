import { DeltaChip } from "@/components/delta-chip";
import type { NumberFormat } from "@/lib/alert-messages";

/** The words of a change, from the page's own messages (each page names what it compares against). */
export type DeltaWords = (key: "up" | "down" | "same" | "new" | "none" | "better" | "worse", values?: { value: string }) => string;

/**
 * Change against the previous period as a DS DeltaChip ("↓ −8% lepiej"), with the words ("Spadek o 8% vs poprzednie
 * 7 dni, lepiej") for screen readers. The tint follows the verdict: a cost that drops is good news.
 */
export function DeltaChange({ d, better, words, format }: { d: number | "new" | null; better: "up" | "down" | null; words: DeltaWords; format: NumberFormat }) {
  if (d === null) return <p className="text-xs text-muted-foreground">{words("none")}</p>;
  if (d === "new") return <p className="text-xs text-text-secondary">{words("new")}</p>;
  const good = better === null || d === 0 ? null : d > 0 === (better === "up");
  const value = format.number(Math.abs(d), { style: "percent", maximumFractionDigits: 1 });
  const verdict = good === null ? undefined : good ? "better" : "worse";
  const sentence = `${d === 0 ? words("same") : words(d > 0 ? "up" : "down", { value })}${verdict ? `, ${words(verdict)}` : ""}`;
  return (
    <p className="text-xs">
      <DeltaChip direction={d === 0 ? "same" : d > 0 ? "up" : "down"} text={d === 0 ? value : `${d > 0 ? "+" : "−"}${value}`} verdict={verdict} verdictText={verdict && words(verdict)} sentence={sentence} />
    </p>
  );
}
