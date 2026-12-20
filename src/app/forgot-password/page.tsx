import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthLayout } from "@/components/auth-layout";
import { GLYPHS, Wordmark } from "@/components/wave-mark";
import { buttonVariants } from "@/components/ui/button";
import { getSession } from "@/lib/session";
import { smtpConfigured } from "@/lib/system-mail";
import { ForgotForm } from "./forgot-form";

const brand = <Wordmark name="adtsunami" glyph={GLYPHS.adtsunami} />;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("passwordReset"))("title") };
}

export default async function ForgotPasswordPage() {
  const [session, configured, t] = await Promise.all([getSession(), smtpConfigured(), getTranslations("passwordReset")]);
  if (session && !session.user.deactivatedAt) redirect("/account");
  if (!configured) {
    return (
      <AuthLayout brand={brand} title={t("title")} description={t("notConfigured")}>
        <Link href="/sign-in" className={buttonVariants({ variant: "secondary" })}>
          {t("toSignIn")}
        </Link>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout brand={brand} title={t("title")} description={t("subtitle")}>
      <ForgotForm />
    </AuthLayout>
  );
}
