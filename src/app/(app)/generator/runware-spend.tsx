import { getFormatter, getTranslations } from "next-intl/server";
import { Gauge } from "@/components/gauge";

/** This month's Runware spend against its budget: the sentence and the gauge on the same base (DESIGN.md §4). */
export async function RunwareSpend({ spent, budget }: { spent: number; budget: number }) {
  const [t, format] = await Promise.all([getTranslations("generator"), getFormatter()]);
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });
  return (
    <div className="grid w-full max-w-xs gap-1.5">
      <p className="text-sm text-text-secondary tabular-nums">{t("spent", { spent: usd(spent), budget: usd(budget) })}</p>
      <Gauge value={spent} of={budget} />
    </div>
  );
}
