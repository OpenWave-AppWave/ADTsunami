import { ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";
import { buttonVariants } from "@/components/ui/button";
import { competitor } from "@/lib/ad-library";
import { isLongRunning, isNewAd, LIBRARY_ID, type LibraryAd, libraryPageLink, orderAds } from "@/lib/ad-library-rows";
import { withoutQueryValues } from "@/lib/db";
import { DEFAULT_TEAM_TIME_ZONE, localTime } from "@/lib/report-period";
import { requireMember } from "@/lib/session";
import { KeptCards } from "../../cards";
import { Reading } from "../../head";
import { PageState } from "../page-state";
import { StopFollowing } from "./stop-following";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inspirations.tabs"))("competitors") };
}

const VIEWS: Record<"running" | "new" | "long" | "ended", (ads: LibraryAd[]) => LibraryAd[]> = {
  running: (ads) => orderAds(ads.filter((ad) => ad.active), "longest"),
  new: (ads) => orderAds(ads.filter((ad) => isNewAd(ad, 7)), "newest"),
  long: (ads) => orderAds(ads.filter(isLongRunning), "longest"),
  ended: (ads) => ads.filter((ad) => !ad.active).sort((a, b) => (b.stoppedOn ?? "").localeCompare(a.stoppedOn ?? "")),
};
const KEYS = ["running", "new", "long", "ended"] as const;

/** One followed company: its ads as the daily reading knows them. */
export default async function CompetitorPage({ params, searchParams }: PageProps<"/inspirations/competitors/[pageId]">) {
  await requireMember();
  const [{ pageId }, query, t, format] = await Promise.all([params, searchParams, getTranslations("inspirations.page"), getFormatter()]);
  const found = LIBRARY_ID.test(pageId) ? await withoutQueryValues(competitor(pageId)) : null;
  if (!found) notFound();
  const { page, ads } = found;
  const view = KEYS.find((key) => key === query.view) ?? KEYS[0];
  const shown = VIEWS[view](ads);
  const name = page.name === page.id ? t("unnamed", { id: page.id }) : page.name;
  const since = format.dateTime(new Date(page.followedAt), { dateStyle: "medium" });
  const href = (key: (typeof KEYS)[number]) => `/inspirations/competitors/${page.id}${key === KEYS[0] ? "" : `?view=${key}`}`;
  return (
    <div className="grid gap-8">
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
        {page.readAt && <SectionTabs label={t("views.label")} current={href(view)} tabs={KEYS.map((key) => ({ href: href(key), label: t(`views.${key}`), count: VIEWS[key](ads).length }))} />}
      </div>
      {page.readAt &&
        (shown.length > 0 ? (
          <section aria-label={t(`views.${view}`)} className="grid gap-5">
            <Reading />
            <KeptCards key={view} ads={shown} today={localTime(new Date(), DEFAULT_TEAM_TIME_ZONE).date} onePage />
          </section>
        ) : (
          <EmptyState title={t(`none.${view}.title`)} description={t(`none.${view}.body`)} />
        ))}
    </div>
  );
}
