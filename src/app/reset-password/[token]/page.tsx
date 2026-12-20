import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { AuthLayout } from "@/components/auth-layout";
import { GLYPHS, Wordmark } from "@/components/wave-mark";
import { buttonVariants } from "@/components/ui/button";
import { withoutQueryValues } from "@/lib/db";
import { findOpenReset } from "@/lib/team";
import { ResetForm } from "./reset-form";

const brand = <Wordmark name="adtsunami" glyph={GLYPHS.adtsunami} />;

// The token is in the URL; never leak it to other sites through the Referer header.
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("passwordReset"))("resetTitle"), referrer: "no-referrer" };
}

export default async function ResetPasswordPage({ params }: PageProps<"/reset-password/[token]">) {
  const { token } = await params;
  const [link, t] = await Promise.all([token.length <= 100 ? withoutQueryValues(findOpenReset(token)) : null, getTranslations("passwordReset")]);
  if (!link) {
    return (
      <AuthLayout brand={brand} title={t("invalidTitle")} description={t("invalidBody")}>
        <Link href="/forgot-password" className={buttonVariants({ variant: "secondary" })}>
          {t("again")}
        </Link>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout brand={brand} title={t("resetTitle")} description={t("resetSubtitle")}>
      <ResetForm token={token} email={link.email} />
    </AuthLayout>
  );
}
