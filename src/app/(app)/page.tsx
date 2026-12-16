import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { requireMember } from "@/lib/session";

export default async function HomePage() {
  const [{ user }, t] = await Promise.all([requireMember(), getTranslations("dashboard")]);
  return (
    <div className="grid gap-6">
      <PageHeader title={t("greeting", { name: user.name })} description={t("description")} />
      <EmptyState
        title={t("emptyTitle")}
        description={t("emptyBody")}
        action={
          <Link href="/team" className={buttonVariants()}>
            {t("emptyAction")}
          </Link>
        }
      />
    </div>
  );
}
