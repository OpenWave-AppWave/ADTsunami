import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { changeValue } from "@/lib/ad-change-text";
import type { HistoryRow } from "@/lib/ad-changes";
import { errorText } from "@/lib/error-text";

const STATE_TONE = { applied: "success", failed: "danger", pending: "neutral" } as const;

/**
 * Where an object of the history is shown: a create on its publish's page (its object id names the publish), a campaign
 * or an ad on its page, an ad set on its campaign's.
 */
export function objectHref(row: Pick<HistoryRow, "objectType" | "objectId" | "campaignId" | "field">) {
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

/** What changed: the field with the value before and after, and what Meta showed right after when that differs. */
export function ChangeSummary({ row }: { row: HistoryRow }) {
  const t = useTranslations("changes");
  const format = useFormatter();
  if (row.field === "create" || row.field === "delete") {
    return (
      <span className="grid">
        <span>{t(`fields.${row.field}`)}</span>
        {row.field === "create" && row.readBack && <span className="text-xs text-text-secondary">{t("list.createdIdLabel")} <code className="font-mono break-all">{row.readBack}</code></span>}
      </span>
    );
  }
  const show = (value: string) => changeValue(t, format, row.field, value, row.currency);
  return (
    <span className="grid">
      <span className="tabular-nums">
        {t(`fields.${row.field}`)}: {show(row.before)} → {show(row.after)}
      </span>
      {row.readBack && row.readBack !== row.after && <span className="text-xs text-text-secondary">{t("list.readBack", { value: show(row.readBack) })}</span>}
    </span>
  );
}

/** Done, failed (with why) or in progress. */
export function ChangeResult({ row }: { row: HistoryRow }) {
  const t = useTranslations();
  return (
    <span className="grid justify-items-start gap-0.5">
      <Badge variant={STATE_TONE[row.state]}>{t(`changes.states.${row.state}`)}</Badge>
      {row.state === "failed" && <span className="text-xs text-text-secondary">{errorText(t, row.errorCode ?? "generic")}</span>}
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
            <li key={row.id} className="grid gap-1.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-x-6">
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
