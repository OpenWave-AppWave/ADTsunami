import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { EmptyState } from "@/components/empty-state";
import { Gauge } from "@/components/gauge";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { type AdRow, listAds } from "@/lib/ad-generator/flow";
import { runwareStatus } from "@/lib/ad-generator/service";
import { STEPS } from "@/lib/ad-generator/steps";
import { writingStates } from "@/lib/ad-generator/writing";
import { withoutQueryValues } from "@/lib/db";
import { oneAdLink } from "@/lib/new-ad-link";
import { requireMember } from "@/lib/session";
import { AdMenu } from "./ad-menu";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("newAd"))("title") };
}

/** Where new ads start (feature 024): the unfinished ones with the step they are at, then the ones made in Meta. */
export default async function NewAdsPage() {
  await requireMember();
  const [ads, writing, runware, t, format] = await Promise.all([listAds(), withoutQueryValues(writingStates()), runwareStatus(), getTranslations("newAd"), getFormatter()]);
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });
  const start = (
    <Link href="/generator/new" className={buttonVariants({ size: "lg" })}>
      {t("title")}
    </Link>
  );
  const finished = ads.filter((ad) => ad.publish?.state === "created");
  const open = ads.filter((ad) => ad.publish?.state !== "created");

  const list = (key: "open" | "finished", rows: AdRow[]) =>
    rows.length > 0 && (
      <Panel variant="plain" aria-labelledby={`ads-${key}`} title={<span id={`ads-${key}`}>{t(`list.${key}`, { count: rows.length })}</span>}>
        <ul className="grid">
          {rows.map((ad) => (
            <li key={ad.id} className="relative flex min-w-0 items-center gap-3 border-b border-border py-2.5 hover:bg-accent">
              <div className="grid min-w-0 flex-1 gap-0.5 pl-2 @xl/main:grid-cols-[minmax(0,1fr)_12rem_9rem] @xl/main:items-center @xl/main:gap-x-6">
                <div className="grid min-w-0 gap-0.5">
                  {/* The link covers the row; the menu stands above it. */}
                  <Link href={ad.publish ? `/generator/publish/${ad.publish.id}` : ad.adsetId ? oneAdLink(ad.adsetId, ad.id) : `/generator/${ad.id}`} className="truncate text-sm font-medium underline-offset-4 after:absolute after:inset-0 hover:underline">
                    {ad.name}
                  </Link>
                  <p className="truncate text-xs text-muted-foreground">{ad.offer}</p>
                </div>
                <p className="text-sm text-text-secondary">
                  {writing.get(ad.id) === "writing" ? (
                    <Badge variant="info">{t("list.writing")}</Badge>
                  ) : ad.step === "text" && writing.get(ad.id) === "ready" ? (
                    <Badge variant="success">{t("list.ready")}</Badge>
                  ) : ad.publish ? (
                    <Badge variant={ad.publish.state === "created" ? "success" : ad.publish.state === "failed" ? "danger" : "neutral"}>{t(`list.states.${ad.publish.state}`)}</Badge>
                  ) : ad.adsetId ? (
                    t("list.oneScreen")
                  ) : (
                    t("list.step", { n: STEPS.indexOf(ad.step) + 1, of: STEPS.length, step: t(`steps.${ad.step}.short`) })
                  )}
                </p>
                <time dateTime={ad.updatedAt.toISOString()} className="text-xs text-muted-foreground tabular-nums">
                  {format.dateTime(ad.updatedAt, { dateStyle: "medium", timeStyle: "short" })}
                </time>
              </div>
              <div className="relative shrink-0 pr-1">
                <AdMenu id={ad.id} name={ad.name} copies={ad.adsetId === null} />
              </div>
            </li>
          ))}
        </ul>
      </Panel>
    );

  return (
    <div className="grid max-w-work gap-10">
      {ads.some((ad) => writing.get(ad.id) === "writing") && <AutoRefresh everyMs={4000} />}
      <PageHeader title={t("list.title")} description={t("list.intro")} />
      <div className="grid justify-items-start gap-5">
        {start}
        {runware ? (
          <div className="grid w-full max-w-xs gap-1.5">
            <p className="text-xs text-muted-foreground tabular-nums">{t("ai.spent", { spent: usd(runware.monthSpentUsd), budget: usd(runware.budgetUsd) })}</p>
            <Gauge value={runware.monthSpentUsd} of={runware.budgetUsd} />
          </div>
        ) : (
          <p className="max-w-prose text-sm text-text-secondary">
            {t("ai.noPictures")}{" "}
            <Link href="/integrations#runware" className="text-foreground underline underline-offset-4">
              {t("ai.setUp")}
            </Link>
          </p>
        )}
      </div>
      {ads.length === 0 && <EmptyState title={t("list.empty.title")} description={t("list.empty.body")} />}
      {list("open", open)}
      {list("finished", finished)}
    </div>
  );
}
