import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";

/** A record that is gone (a deleted lead, an ad the team no longer has): said inside the shell, with the one way on. */
export default async function AppNotFound() {
  const t = await getTranslations("notFound");
  return (
    <PageHeader
      title={t("title")}
      description={t("description")}
      actions={
        <Link href="/" className={buttonVariants()}>
          {t("home")}
        </Link>
      }
    />
  );
}
