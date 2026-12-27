"use client";

import { useFormatter, useTranslations } from "next-intl";
import { cn } from "cn";
import { DeltaChange } from "@/components/delta-change";
import { Badge } from "@/components/ui/badge";
import { hitClass } from "@/components/ui/control";
import { money as budgetMoney } from "@/lib/ad-change-text";
// Types only: the server modules stay out of the browser bundle.
import { unchanged } from "@/lib/ad-verdict";
import type { Delivery, TreeLevel, TreeRow } from "@/lib/ads-tree";
import { newAdLink } from "@/lib/new-ad-link";
import { type FigureKey, STATS } from "@/lib/tree-stats";
import type { ShowChange } from "./change-controls";
import type { Range } from "./[id]/chat-panel";
import { MaxCplButton } from "./max-cpl-dialog";
import { ObjectMenu } from "./object-menu";
import { VersusTarget } from "./versus-target";

/** `href`: what the name opens (the ad sets of a campaign, the ads of an ad set, the ad's page). */
export type ListRow = TreeRow & { href: string };
/** What every row and card of the list shares. */
export type ListContext = {
  accountId: string;
  currency: string;
  level: TreeLevel;
  target: number | null;
  /** Members may change this account's objects: switches, budgets and the selection. */
  changeable: boolean;
  period: Range;
  /** This view's own address: editing a row comes back to it. */
  here: string;
  /** The open campaign or ad set already names the parent, so the rows do not repeat it. */
  scope: { campaign: boolean; adset: boolean };
};
export type ItemProps = ListContext & { row: ListRow; selected: boolean; onSelect: (on: boolean) => void; show: ShowChange };

/** Neither it nor what it is in runs now. */
export const isOff = ({ delivery }: TreeRow) => ["off", "parent_off", "archived", "deleted"].includes(delivery);
export const switchable = (row: TreeRow, changeable: boolean) => changeable && row.on !== null;
export const parentsOf = (row: TreeRow, scope: ListContext["scope"]) => [!scope.campaign && !scope.adset && row.campaign?.name, !scope.adset && row.adset?.name].filter((name): name is string => Boolean(name));

// What the switch alone does not say.
const DELIVERY_TONE: Partial<Record<Delivery, "neutral" | "info" | "danger" | "warning">> = {
  parent_off: "neutral",
  review: "info",
  rejected: "danger",
  issues: "warning",
  archived: "neutral",
  deleted: "neutral",
  unknown: "neutral",
};
export function DeliveryBadge({ delivery, level }: { delivery: Delivery; level: TreeLevel }) {
  const t = useTranslations("campaigns.delivery");
  const tone = DELIVERY_TONE[delivery];
  return (
    tone && (
      <Badge variant={tone} className="h-auto min-h-5 max-w-full whitespace-normal">
        {t(delivery as "review", { level })}
      </Badge>
    )
  );
}

/** The object's own switch: it opens the 014 dialog and moves once the change is confirmed. In words without the right to change it. */
export function StatusSwitch({ row, level, changeable, show }: Pick<ItemProps, "row" | "level" | "changeable" | "show">) {
  const t = useTranslations("campaigns");
  if (!switchable(row, changeable)) return <span className="text-text-secondary">{row.on === null ? "—" : t(row.on ? "on" : "off", { level })}</span>;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={row.on === true}
      aria-label={t("switch", { name: row.name })}
      onClick={(e) => show("status", e.currentTarget)}
      className={cn(hitClass, "group/switch flex h-6 w-7 items-center")}
    >
      {/* The design system's Switch drawn on a button: an <input> would flip before the change is confirmed. */}
      <span
        aria-hidden
        className={cn(
          "flex h-4 w-7 items-center rounded-sm px-[3px]",
          row.on ? "bg-foreground" : "bg-field shadow-[inset_0_0_0_1px_var(--input)] group-hover/switch:shadow-[inset_0_0_0_1px_var(--foreground)]",
        )}
      >
        <span className={cn("size-2.5 transition-transform duration-(--duration-swap) ease-(--ease-out)", row.on ? "translate-x-3 bg-background" : "shadow-[inset_0_0_0_1px_var(--input)]")} />
      </span>
    </button>
  );
}

/** The budget as a button to its dialog, or where it is set instead. */
export function Budget({ row, level, currency, changeable, show }: Pick<ItemProps, "row" | "level" | "currency" | "changeable" | "show">) {
  const t = useTranslations("campaigns.budget");
  const page = useTranslations("campaignPage");
  const change = useTranslations("changes.controls");
  const format = useFormatter();
  const text = row.budget ? page(row.budget.field === "daily_budget" ? "daily" : "lifetime", { amount: budgetMoney(format, row.budget.units, currency) }) : t(level === "campaign" ? "inAdsets" : "inCampaign");
  if (!row.budget || !switchable(row, changeable)) return <span className="text-text-secondary">{text}</span>;
  return (
    <button type="button" aria-haspopup="dialog" onClick={(e) => show("budget", e.currentTarget)} className={cn(hitClass, "min-h-6 underline decoration-text-decor underline-offset-4 hover:decoration-current")}>
      {text}
      <span className="sr-only">
        , {change("budget")}: {row.name}
      </span>
    </button>
  );
}

export function RowMenu({ row, level, accountId, currency, period, here, changeable, show }: ItemProps) {
  return (
    <ObjectMenu
      period={period}
      type={level}
      id={row.id}
      name={row.name}
      accountId={accountId}
      currency={currency}
      editable={changeable && row.delivery !== "archived" && row.delivery !== "deleted"}
      details={level === "adset" ? undefined : level === "ad" ? `/ads/${row.id}` : `/campaigns/${row.id}`}
      edit={`/campaigns/edit/${level}/${row.id}?${new URLSearchParams({ from: here })}`}
      add={level === "ad" ? undefined : newAdLink(level === "campaign" ? { account: accountId, campaign: row.id } : { account: accountId, campaign: row.campaign?.id, adset: row.id })}
      compare={`/compare?kind=${level}&a=${row.id}`}
      switchOn={row.aboveOff}
      change={switchable(row, changeable) ? { show, budget: row.budget !== null, active: row.on === true } : undefined}
    />
  );
}

/** A statistic as it is written: money in the account's currency, "—" when it is not known. */
export function useFigure(currency: string) {
  const format = useFormatter();
  const t = useTranslations("stats");
  return (key: FigureKey, of: Record<FigureKey, number | null>) => {
    const value = of[key];
    if (value === null) return "—";
    const kind = STATS[key][1];
    if (kind === "times") return t("roasValue", { value: format.number(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) });
    return format.number(value, kind === "money" ? { style: "currency", currency } : kind === "percent" ? { style: "percent", maximumFractionDigits: 2 } : { maximumFractionDigits: 2 });
  };
}

/** What Meta counted as a result, in words. */
export function useResultType() {
  const t = useTranslations();
  return (type: string | null) => {
    if (type === null) return null;
    const key = `adAccount.resultTypes.${type.replace(/[^a-z0-9_]/gi, "_")}`;
    return t.has(key) ? t(key) : type;
  };
}

/** A row's cost per lead against the maximum of its campaign, else the target. */
export function RowVersusTarget({ row, target }: { row: TreeRow; target: number | null }) {
  // With leads missing a cost is at most what it says: over the maximum it says nothing.
  if (row.maxCpl !== null && row.cpl !== null && row.cpl > row.maxCpl && row.verdict.reasons.some((r) => r.kind === "leadsUnread")) return null;
  return <VersusTarget cpl={row.cpl} target={row.maxCpl ?? target} limit={row.maxCpl !== null} muted={row.verdict.lane === "unknown"} />;
}

/** The most a lead may cost: a campaign's is set right there, what is in it only shows it. */
export function MaxCpl({ row, level, currency }: Pick<ItemProps, "row" | "level" | "currency">) {
  const figure = useFigure(currency);
  return level === "campaign" ? <MaxCplButton id={row.id} name={row.name} currency={currency} value={row.maxCpl} /> : figure("maxCpl", row);
}

const BETTER = { spend: null, leads: "up", cpl: "down" } as const;

/** A main figure against the period before; `quiet` in a dense table: the signed share alone, with the sentence for screen readers. */
export function MainChange({ of, figure, quiet = false }: { of: Pick<TreeRow, "change">; figure: keyof typeof BETTER; quiet?: boolean }) {
  const words = useTranslations("stats.delta");
  const format = useFormatter();
  const d = of.change?.[figure] ?? null;
  if (d === null) return null;
  if (!quiet) return <DeltaChange d={d} better={BETTER[figure]} words={words} format={format} />;
  if (d === "new") return <span className="sr-only">{words("new")}</span>;
  if (unchanged(d, 0)) return <span className="text-xs text-muted-foreground">{words("same")}</span>;
  const share = (value: number, signDisplay?: "exceptZero") => format.number(value, { style: "percent", maximumFractionDigits: 0, signDisplay });
  return (
    <span className="text-xs text-muted-foreground">
      <span aria-hidden>{share(d, "exceptZero")}</span>
      <span className="sr-only">{words(d > 0 ? "up" : "down", { value: share(Math.abs(d)) })}</span>
    </span>
  );
}

/** Statistics as label and number lines. */
export function StatList({ of, stats, phone = stats, level, currency, target, className }: { of: ListRow; stats: FigureKey[]; /** Those of them a phone shows. */ phone?: FigureKey[]; level: TreeLevel; currency: string; target?: number | null; className?: string }) {
  const t = useTranslations("campaigns.columns");
  const figure = useFigure(currency);
  const resultType = useResultType();
  return (
    <dl className={cn("grid w-full gap-x-6 gap-y-1 text-xs", className)}>
      {stats.map((key) => (
        <div key={key} className={cn("min-w-0 items-baseline justify-between gap-3", phone.includes(key) ? "flex" : "hidden @xl/main:flex")}>
          <dt className="min-w-0 text-text-secondary">
            {t(key)}
            {key === "results" && of.results !== null && <span className="text-muted-foreground"> ({resultType(of.resultType)})</span>}
          </dt>
          <dd className="grid shrink-0 justify-items-end">
            <span className="figure whitespace-nowrap text-foreground">{key === "maxCpl" ? <MaxCpl row={of} level={level} currency={currency} /> : figure(key, of)}</span>
            {key === "cpl" && target !== undefined && <RowVersusTarget row={of} target={target} />}
          </dd>
        </div>
      ))}
    </dl>
  );
}
