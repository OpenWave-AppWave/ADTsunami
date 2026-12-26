import { ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";
import { buttonVariants } from "@/components/ui/button";
import { competitor } from "@/lib/ad-library";
import { LIBRARY_ID, libraryPageLink } from "@/lib/ad-library-rows";
import { withoutQueryValues } from "@/lib/db";
import { DEFAULT_TEAM_TIME_ZONE, localTime } from "@/lib/report-period";
import { requireMember } from "@/lib/session";
import { KeptCards } from "../../cards";
import { Reading } from "../../head";
import { MoreLink } from "../../more-link";
import { shownOf } from "../../steps";
import { isWaiting, PageState } from "../page-state";
import { StopFollowing } from "./stop-following";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inspirations.tabs"))("competitors") };
}

const KEYS = ["running", "new", "long", "ended"] as const;

/** One followed company: its ads as the daily reading knows them. */
export default async function CompetitorPage({ params, searchParams }: PageProps<"/inspirations/competitors/[pageId]">) {
  await requireMember();
  const [{ pageId }, query, t, format] = await Promise.all([params, searchParams, getTranslations("inspirations.page"), getFormatter()]);
  const view = KEYS.find((key) => key === query.view) ?? KEYS[0];
  const found = LIBRARY_ID.test(pageId) ? await withoutQueryValues(competitor(pageId, { view, limit: shownOf(query.show) })) : null;
  if (!found) notFound();
  const { page, ads, counts } = found;
  const name = page.name === page.id ? t("unnamed", { id: page.id }) : page.name;
  const since = format.dateTime(new Date(page.followedAt), { dateStyle: "medium" });
  const href = (key: (typeof KEYS)[number]) => `/inspirations/competitors/${page.id}${key === KEYS[0] ? "" : `?view=${key}`}`;
  return (
    <div className="grid gap-8">
      {isWaiting(page) && <AutoRefresh everyMs={5000} />}
      <div className="grid gap-5">
        <Link href="/inspirations/competitors" className="w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
          {t("back")}
        </Link>
        <PageHeader
          title={<span className="[overflow-wrap:anywhere]">{name}</span>}
          description={
            <div className="grid gap-1">
              <p>{page.followedBy ? t("followedBy", { name: page.followedBy, date: since }) : t("followedSince", { date: since })}</p>
              <PageState page={page} />
            </div>
          }
          actions={
            <>
              <a href={libraryPageLink(page.id)} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "secondary" })}>
                {t("inLibrary")}
                <ExternalLink aria-hidden />
              </a>
              <StopFollowing id={page.id} name={name} />
            </>
          }
        />
        {page.readAt && <SectionTabs label={t("views.label")} current={href(view)} tabs={KEYS.map((key) => ({ href: href(key), label: t(`views.${key}`), count: counts[key] }))} />}
      </div>
      {page.readAt &&
        (ads.length > 0 ? (
          <section aria-labelledby="page-ads" className="grid gap-5">
            <h2 id="page-ads" className="sr-only">
              {t(`views.${view}`)}
            </h2>
            <Reading />
            <KeptCards key={view} ads={ads} today={localTime(new Date(), DEFAULT_TEAM_TIME_ZONE).date} heading="page-ads" onePage />
            <MoreLink path={`/inspirations/competitors/${page.id}`} query={{ view: view === KEYS[0] ? null : view }} shown={ads.length} of={counts[view]} />
          </section>
        ) : (
          <EmptyState title={t(`none.${view}.title`)} description={t(`none.${view}.body`)} />
        ))}
    </div>
  );
}
