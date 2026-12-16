import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { requireMember } from "@/lib/session";
import { BriefForm } from "../brief-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("generator"))("newBrief") };
}

export default async function NewBriefPage() {
  await requireMember();
  const t = await getTranslations("generator");
  return (
    <div className="grid max-w-3xl gap-6">
      <Link href="/generator" className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-text-secondary hover:text-foreground">
        <ArrowLeft aria-hidden className="size-4" />
        {t("back")}
      </Link>
      <PageHeader title={t("newBrief")} description={t("newBriefIntro")} />
      <section aria-label={t("briefTitle")} className="glass-dense rounded-lg p-5">
        <BriefForm />
      </section>
    </div>
  );
}
