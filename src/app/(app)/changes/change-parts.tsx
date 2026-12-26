import { useFormatter, useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { changeValue, shownState } from "@/lib/ad-change-text";
import type { HistoryRow } from "@/lib/ad-changes";
import { rowChanges } from "@/lib/ad-edit-words";
import { errorText } from "@/lib/error-text";

const STATE_TONE = { applied: "success", failed: "danger", pending: "neutral", unknown: "warning" } as const;

/**
 * Where an object of the history is shown: a create on its publish's page (its object id names the publish), a lead form
 * made or archived by itself in the list of forms, a campaign or an ad on its page, an ad set on its campaign's.
 */
export function objectHref(row: Pick<HistoryRow, "objectType" | "objectId" | "campaignId" | "field">) {
  if (row.objectType === "form" && (row.field !== "create" || row.objectId.startsWith("form:"))) return "/campaigns/forms";
  if (row.field === "create") return `/generator/publish/${row.objectId.split(":")[0]}`;
  if (row.objectType === "ad") return `/ads/${row.objectId}`;
  const campaignId = row.objectType === "campaign" ? row.objectId : row.campaignId;
  return campaignId ? `/campaigns/${campaignId}` : null;
}

/** The object of one change: its kind and name, linked to its page. */
export function ChangeObject({ row }: { row: HistoryRow }) {
  const t = useTranslations("changes");
  const href = objectHref(row);
  return (
    <span className="grid min-w-0">
      <span className="text-xs text-text-secondary">{t(`objects.${row.objectType}`)}</span>
      {href ? (
        <Link href={href} className="truncate font-medium underline-offset-4 hover:underline">
          {row.objectName}
        </Link>
      ) : (
        <span className="truncate font-medium">{row.objectName}</span>
      )}
    </span>
  );
}

/** What changed: each setting with its value before and after, and what Meta showed right after when that differs. */
export function ChangeSummary({ row }: { row: HistoryRow }) {
  const t = useTranslations("changes");
  const format = useFormatter();
  const locale = useLocale();
  const lines = rowChanges({ t, format, locale }, row);
  const switched = row.field === "status" || row.field === "daily_budget" || row.field === "lifetime_budget";
  return (
    <span className="grid gap-0.5">
      {lines.map((line, i) => (
        <span key={i} className="min-w-0 [overflow-wrap:anywhere] tabular-nums">
          {line}
        </span>
      ))}
      {row.field === "create" && row.readBack && (
        <span className="text-xs text-text-secondary">
          {t("list.createdIdLabel")} <code className="font-mono break-all">{row.readBack}</code>
        </span>
      )}
      {switched && row.readBack && row.readBack !== row.after && (
        <span className="text-xs text-text-secondary">{t("list.readBack", { value: changeValue(t, format, row.field, row.readBack, row.currency) })}</span>
      )}
      {row.startsWithCampaign && <span className="text-xs text-warning">{t("list.startsWithCampaign")}</span>}
    </span>
  );
}

/** Done, failed or not known (with why), or in progress. */
export function ChangeResult({ row }: { row: HistoryRow }) {
  const t = useTranslations();
  const state = shownState(row);
  return (
    <span className="grid justify-items-start gap-0.5">
      <Badge variant={STATE_TONE[state]}>{t(`changes.states.${state}`)}</Badge>
      {row.state === "failed" && <span className="text-xs text-text-secondary">{errorText(t, row.errorCode ?? "generic", "changes")}</span>}
    </span>
  );
}

/** The latest changes of one campaign or ad (its page), with a link to the whole history. */
export function RecentChanges({ rows, id }: { rows: HistoryRow[]; id: string }) {
  const t = useTranslations("changes");
  const format = useFormatter();
  return (
    <Panel
      variant="plain"
      aria-labelledby={`${id}-title`}
      title={<span id={`${id}-title`}>{t("recent.title")}</span>}
      action={
        <Link href="/changes" className="text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
          {t("recent.all")}
        </Link>
      }
    >
      {rows.length === 0 ? (
        <p className="text-sm text-text-secondary">{t("recent.none")}</p>
      ) : (
        <ul className="grid gap-5 text-sm">
          {rows.map((row) => (
            <li key={row.id} className="grid gap-1.5 sm:grid-cols-[minmax(0,1fr)_fit-content(45%)] sm:items-start sm:gap-x-6">
              <span className="grid min-w-0 gap-0.5">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="shrink-0 text-xs text-text-secondary">{t(`objects.${row.objectType}`)}</span>
                  <span className="truncate font-medium">{row.objectName}</span>
                </span>
                <ChangeSummary row={row} />
                <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  <time dateTime={row.requestedAt.toISOString()} className="tabular-nums">
                    {format.dateTime(row.requestedAt, { dateStyle: "medium", timeStyle: "short" })}
                  </time>
                  <span>{row.memberName ?? t("autopilot")}</span>
                </span>
              </span>
              <ChangeResult row={row} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
