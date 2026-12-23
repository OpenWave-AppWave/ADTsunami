import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { Suspense } from "react";
import { CampaignTabs } from "@/components/campaign-tabs";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { TideProgress } from "@/components/tide-progress";
import { buttonVariants } from "@/components/ui/button";
import { withoutQueryValues } from "@/lib/db";
import { errorText } from "@/lib/error-text";
import { listForms } from "@/lib/lead-forms";
import { requireMember } from "@/lib/session";
import { Refusal } from "../refusal";
import { FormList } from "./form-list";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("forms"))("title") };
}

/** The lead forms of the Pages that tracked accounts reach (feature 022), read live from Meta while the page is already open. */
export default async function FormsPage() {
  const { user } = await requireMember();
  const t = await getTranslations("forms");
  return (
    <div className="grid grid-cols-1 gap-5">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <Link href="/campaigns/forms/new" className={buttonVariants()}>
            {t("new")}
          </Link>
        }
      />
      <CampaignTabs />
      <Suspense fallback={<TideProgress label={t("reading")} expect={t("readingExpect")} />}>
        <LiveForms memberId={user.id} />
      </Suspense>
    </div>
  );
}

async function LiveForms({ memberId }: { memberId: string }) {
  const [listed, t, all] = await Promise.all([withoutQueryValues(listForms(memberId)), getTranslations("forms"), getTranslations()]);
  if (!listed.ok) return <Refusal refused={listed} />;
  const { accounts, pages, forms, unread } = listed;
  if (!accounts) {
    return (
      <EmptyState
        title={all("campaigns.empty.noAccountsTitle")}
        description={t("empty.noAccountsBody")}
        action={
          <Link href="/accounts" className={buttonVariants({ variant: "secondary" })}>
            {all("campaigns.empty.noAccountsAction")}
          </Link>
        }
      />
    );
  }
  return (
    <>
      {unread.length > 0 && (
        <ul className="grid max-w-prose gap-1 text-sm text-warning">
          {unread.map(({ page, error }) => (
            <li key={`${page}:${error}`} className="[overflow-wrap:anywhere]">
              {page === null ? errorText(all, error, "adActions") : t("unread", { page, why: errorText(all, error, "adActions") })}
            </li>
          ))}
        </ul>
      )}
      {forms.length > 0 ? (
        <FormList forms={forms} pages={pages} />
      ) : (
        !unread.length && <EmptyState compact className="px-0" title={t(pages.length ? "empty.title" : "empty.noPagesTitle")} description={t(pages.length ? "empty.body" : "empty.noPagesBody")} />
      )}
    </>
  );
}
