import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { getBrief } from "@/lib/ad-generator/service";
import { publishAccounts } from "@/lib/ad-publish";
import { requireMember } from "@/lib/session";
import { PublishWizard } from "./publish-wizard";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ v?: string | string[] }> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("publish"))("title") };
}

const linkClass = "w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";

/** The publish wizard (feature 015): one generated ad of a version, created in Meta paused after a confirmed preview. */
export default async function PublishPage({ params, searchParams }: Props) {
  await requireMember();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const [detail, accounts, t] = await Promise.all([getBrief(id), publishAccounts(), getTranslations("publish")]);
  if (!detail) notFound();
  const version = detail.versions.find((v) => v.id === query.v) ?? detail.versions[0];
  const back = `/generator/${detail.id}${version ? `?v=${version.id}` : ""}`;
  const header = (
    <div className="grid gap-3">
      <Link href={back} className={linkClass}>
        {t("back")}
      </Link>
      <PageHeader title={t("title")} description={version ? t("version", { brief: detail.name, n: version.n }) : undefined} />
    </div>
  );

  if (!version || accounts.length === 0) {
    const empty = version ? "noAccounts" : "noVersion";
    return (
      <div className="grid gap-10">
        {header}
        <EmptyState
          title={t(`${empty}.title`)}
          description={t(`${empty}.body`)}
          action={
            <Link href={version ? "/accounts" : back} className={buttonVariants()}>
              {version ? t("noAccounts.action") : t("back")}
            </Link>
          }
        />
      </div>
    );
  }

  const images = detail.images.filter((i) => i.versionId === version.id && i.status === "done").map((i) => ({ id: i.id, adIndex: i.adIndex }));
  return (
    <div className="grid gap-10">
      <div className="grid gap-5">
        {header}
        <p className="max-w-2xl text-sm text-text-secondary">{t("description")}</p>
      </div>
      <PublishWizard briefName={detail.name} versionId={version.id} pkg={version.pkg} images={images} accounts={accounts} />
    </div>
  );
}
