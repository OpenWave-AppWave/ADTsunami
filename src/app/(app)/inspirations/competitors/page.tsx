import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { EmptyState } from "@/components/empty-state";
import { MailOff } from "@/components/mail-off";
import { Panel } from "@/components/panel";
import { buttonVariants } from "@/components/ui/button";
import { competitors, type FollowedPage, type LibraryError, libraryNews, libraryState } from "@/lib/ad-library";
import { MAX_FOLLOWED } from "@/lib/ad-library-rows";
import { withoutQueryValues } from "@/lib/db";
import { slackWebhook } from "@/lib/lead-alerts";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { FOLLOWED } from "../browser";
import { Head } from "../head";
import { FollowForm } from "./follow-form";
import { NewsSettings } from "./news-settings";
import { AfterStopping } from "./after-stopping";
import { isWaiting, PageState } from "./page-state";
import { RetryProblem } from "./retry-problem";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inspirations.tabs"))("competitors") };
}

const FIGURES = ["running", "new7", "ended7", "long"] as const;

/** What stands in the way of every company until somebody, or Meta, changes it; the rest passes by itself. */
const LASTING: LibraryError[] = ["library_no_key", "library_key_refused", "library_no_card", "library_closed"];

/** The companies the team follows (feature 031), and the daily message about them. */
export default async function CompetitorsPage() {
  const { user } = await requireMember();
  const [pages, news, { blocked }, mail, slack, all, format] = await Promise.all([withoutQueryValues(competitors()), withoutQueryValues(libraryNews(user.id)), withoutQueryValues(libraryState(user.id)), smtpStatus(), slackWebhook(), getTranslations("inspirations"), getFormatter()]);
  const t = await getTranslations("inspirations.competitors");
  const figure = (page: FollowedPage, key: (typeof FIGURES)[number]) => (page.readAt === null || (key === "ended7" && !page.whole) ? "—" : format.number(page[key]));
  const problem = [blocked?.error, ...pages.map((page) => page.error)].find((error) => error && LASTING.includes(error));
  return (
    <div className="grid gap-10">
      {pages.some(isWaiting) && <AutoRefresh everyMs={5000} />}
      <AfterStopping />
      <Head intro={t("intro")} />
      {problem && <RetryProblem error={problem} />}
      {pages.length === 0 && (
        <EmptyState
          title={t("empty.title")}
          description={t("empty.body")}
          action={
            <Link href="/inspirations" className={buttonVariants()}>
              {t("empty.action")}
            </Link>
          }
        />
      )}
      {pages.length > 0 && (
        <section aria-labelledby={FOLLOWED} className="grid max-w-work gap-3">
          <h2 id={FOLLOWED} tabIndex={-1} className="text-base font-medium tabular-nums outline-none">
            {t("list", { count: pages.length, max: MAX_FOLLOWED })}
          </h2>
          <ul className="grid border-t border-border">
            {pages.map((page) => (
              <li key={page.id} className="relative grid gap-x-8 gap-y-3 border-b border-border px-2 py-4 hover:bg-accent @3xl/main:grid-cols-[minmax(0,1fr)_auto]">
                <div className="grid min-w-0 content-start gap-1">
                  {/* The link covers the row. */}
                  <Link href={`/inspirations/competitors/${page.id}`} className="w-fit text-sm font-medium underline-offset-4 [overflow-wrap:anywhere] after:absolute after:inset-0 hover:underline">
                    {page.name === page.id ? all("page.unnamed", { id: page.id }) : page.name}
                  </Link>
                  {page.new1 > 0 && (
                    <p className="flex items-center gap-1.5 text-sm">
                      <span aria-hidden="true" className="size-1.5 bg-brand-ink" />
                      {t("new1", { count: page.new1 })}
                    </p>
                  )}
                  <PageState page={page} />
                </div>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-3 @md/main:grid-cols-4 @3xl/main:w-[34rem] @3xl/main:grid-cols-[1fr_1fr_1.4fr_1fr]">
                  {FIGURES.map((key) => (
                    <div key={key} className="grid content-start gap-0.5">
                      <dt className="text-xs text-muted-foreground">{t(key)}</dt>
                      <dd className="text-base tabular-nums">{figure(page, key)}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="grid max-w-work items-start gap-10 @3xl/main:grid-cols-2">
        <Panel title={t("label")}>{pages.length >= MAX_FOLLOWED ? <p className="text-sm text-text-secondary">{t("full", { max: MAX_FOLLOWED })}</p> : <FollowForm />}</Panel>
        <Panel title={all("news.title")} bodyClassName="grid gap-5">
          <p className="text-sm text-text-secondary">{all("news.intro")}</p>
          {mail === null && <MailOff />}
          <NewsSettings news={news} slackSet={slack !== null} />
        </Panel>
      </div>
    </div>
  );
}
