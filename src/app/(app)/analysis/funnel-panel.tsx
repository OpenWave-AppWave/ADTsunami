import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { DeltaChange } from "@/components/delta-change";
import { Gauge } from "@/components/gauge";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { hitClass } from "@/components/ui/control";
import type { AnalysisPanel, FunnelStep } from "@/lib/analysis-panel";

/** FR-5: from an impression to a won lead: how many got to each step, what part of the step before (of the leads, after them), and where it got worse. */
export async function FunnelPanel({ panel: { funnel, leadsComplete }, href }: { panel: AnalysisPanel; href: string | null }) {
  const [t, all, format] = await Promise.all([getTranslations("analysis.funnel"), getTranslations("stats.delta"), getFormatter()]);
  const percent = (v: number) => format.number(v, { style: "percent", maximumFractionDigits: v < 0.1 ? 2 : 0 });
  const step = (s: FunnelStep) => (
    <li key={s.step} className="grid grid-cols-[minmax(0,1fr)_auto] content-start items-baseline gap-x-4 gap-y-1 p-3 @3xl/main:grid-cols-1">
      <span className="text-sm text-text-secondary">{t(`steps.${s.step}`)}</span>
      <span className="figure text-right text-2xl @3xl/main:text-left">{s.count === null ? <span className="text-sm text-muted-foreground">{t("noData")}</span> : format.number(s.count)}</span>
      {s.rate !== null && s.of && (
        <span className="col-span-full grid gap-1.5">
          <Gauge value={Math.min(1, s.rate)} of={1} />
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
            <span className="tabular-nums">{t(`of.${s.of}`, { rate: percent(s.rate) })}</span>
            {s.change !== null && s.change !== "new" && <DeltaChange d={s.change} better="up" words={(key, values) => all(key, values)} format={format} />}
          </span>
          {s.worst && <Badge variant="danger">{t("worst")}</Badge>}
        </span>
      )}
    </li>
  );
  return (
    <Panel
      variant="plain"
      aria-labelledby="panel-funnel"
      title={<span id="panel-funnel">{t("title")}</span>}
      description={`${t("intro")}${leadsComplete ? "" : ` ${t("known")}`}`}
      action={
        href && (
          <Link href={href} className={cn(hitClass, "text-sm text-text-secondary underline decoration-text-decor underline-offset-4 hover:text-foreground")}>
            {t("stats")}
          </Link>
        )
      }
    >
      {funnel.some((s) => s.count) ? (
        <ol className="glass-dense grid divide-y divide-border @3xl/main:grid-cols-6 @3xl/main:divide-x @3xl/main:divide-y-0">{funnel.map(step)}</ol>
      ) : (
        <p className="text-sm text-text-secondary">{t("empty")}</p>
      )}
    </Panel>
  );
}
