import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { buttonVariants } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { saved } from "@/lib/ad-library";
import { withoutQueryValues } from "@/lib/db";
import { DEFAULT_TEAM_TIME_ZONE, localTime } from "@/lib/report-period";
import { requireMember } from "@/lib/session";
import { KeptCards } from "../cards";
import { Head, Reading } from "../head";
import { MoreLink } from "../more-link";
import { shownOf } from "../steps";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inspirations.tabs"))("saved") };
}

/** The ads the team put aside (feature 031), newest first. */
export default async function SavedPage({ searchParams }: PageProps<"/inspirations/saved">) {
  await requireMember();
  const [query, t] = await Promise.all([searchParams, getTranslations("inspirations.saved")]);
  const one = (key: string) => (typeof query[key] === "string" && query[key] ? query[key].slice(0, 100) : null);
  const [pageId, memberId] = [one("page"), one("member")];
  const { ads, count, pages, members } = await withoutQueryValues(saved({ pageId, memberId, limit: shownOf(query.show) }));
  const filtered = Boolean(pageId || memberId);
  return (
    <div className="group/live grid gap-8">
      <Head intro={t("intro")} />
      {ads.length === 0 && !filtered ? (
        <EmptyState
          title={t("empty.title")}
          description={t("empty.body")}
          action={
            <Link href="/inspirations" className={buttonVariants()}>
              {t("empty.action")}
            </Link>
          }
        />
      ) : (
        <>
          <LiveFilterForm aria-label={t("filters")} className="grid gap-3 @xl/main:flex @xl/main:flex-wrap">
            <div className="grid min-w-0 gap-1.5 @xl/main:w-64">
              <Label htmlFor="saved-page">{t("page")}</Label>
              <Combobox id="saved-page" name="page" defaultValue={pageId ?? ""} markActive options={[{ value: "", label: t("allPages") }, ...pages.map((page) => ({ value: page.id, label: page.name }))]} />
            </div>
            <div className="grid min-w-0 gap-1.5 @xl/main:w-64">
              <Label htmlFor="saved-member">{t("member")}</Label>
              <Combobox id="saved-member" name="member" defaultValue={memberId ?? ""} markActive options={[{ value: "", label: t("allMembers") }, ...members.map((member) => ({ value: member.id, label: member.name }))]} />
            </div>
          </LiveFilterForm>
          {ads.length === 0 ? (
            <EmptyState
              title={t("noMatch.title")}
              description={t("noMatch.body")}
              action={
                <Link href="/inspirations/saved" className={buttonVariants({ variant: "secondary" })}>
                  {t("noMatch.clear")}
                </Link>
              }
            />
          ) : (
            <section aria-labelledby="saved-title" className="grid gap-5 transition-opacity group-has-[[data-pending]]/live:opacity-60">
              <div className="grid gap-3">
                <h2 id="saved-title" tabIndex={-1} className="text-base font-medium tabular-nums outline-none">
                  {t("count", { count })}
                </h2>
                <Reading />
              </div>
              <KeptCards ads={ads} today={localTime(new Date(), DEFAULT_TEAM_TIME_ZONE).date} heading="saved-title" />
              <MoreLink path="/inspirations/saved" query={{ page: pageId, member: memberId }} shown={ads.length} of={count} />
            </section>
          )}
        </>
      )}
    </div>
  );
}
