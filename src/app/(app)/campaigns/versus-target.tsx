import { useFormatter, useTranslations } from "next-intl";
import { cn } from "cn";

/** The cost per lead against the target, in words; `muted` while there is too little data to judge it. */
export function VersusTarget({ cpl, target, muted = false }: { cpl: number | null; target: number | null; muted?: boolean }) {
  const t = useTranslations("campaigns.target");
  const format = useFormatter();
  if (cpl === null || !target) return null;
  const percent = Math.round((cpl / target - 1) * 100);
  return (
    <span className={cn("text-xs", muted || percent === 0 ? "text-muted-foreground" : percent > 0 ? "text-destructive" : "text-success")}>
      {t(percent > 0 ? "over" : percent < 0 ? "under" : "on", { change: format.number(Math.abs(percent) / 100, { style: "percent" }) })}
    </span>
  );
}
