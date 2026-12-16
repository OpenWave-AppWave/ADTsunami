import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { AuthLayout } from "@/components/auth-layout";
import { buttonVariants } from "@/components/ui/button";
import { withoutQueryValues } from "@/lib/db";
import { findOpenReset } from "@/lib/team";
import { ResetForm } from "./reset-form";

// The token is in the URL; never leak it to other sites through the Referer header.
export const metadata: Metadata = { referrer: "no-referrer" };

export default async function ResetPasswordPage({ params }: PageProps<"/reset-password/[token]">) {
  const { token } = await params;
  const [link, t] = await Promise.all([token.length <= 100 ? withoutQueryValues(findOpenReset(token)) : null, getTranslations("passwordReset")]);
  if (!link) {
    return (
      <AuthLayout title={t("invalidTitle")} description={t("invalidBody")}>
        <Link href="/forgot-password" className={buttonVariants({ variant: "secondary" })}>
          {t("again")}
        </Link>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title={t("resetTitle")} description={t("resetSubtitle")}>
      <ResetForm token={token} email={link.email} />
    </AuthLayout>
  );
}
