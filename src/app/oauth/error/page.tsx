import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { AuthLayout } from "@/components/auth-layout";
import { buttonVariants } from "@/components/ui/button";
import { GLYPHS, Wordmark } from "@/components/wave-mark";

const brand = <Wordmark name="adtsunami" glyph={GLYPHS.adtsunami} />;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("oauth"))("errorTitle") };
}

/** Where a sign-in that cannot go back to its assistant ends. Only our own texts: the address could say anything. */
export default async function OauthErrorPage({ searchParams }: PageProps<"/oauth/error">) {
  const [{ error }, t] = await Promise.all([searchParams, getTranslations("oauth")]);
  return (
    <AuthLayout brand={brand} title={t("errorTitle")} description={t(error === "invalid_client" ? "unknownClient" : error === "invalid_target" ? "wrongAddress" : error === "unavailable" ? "tryAgain" : "startAgain")}>
      <Link href="/" className={buttonVariants({ variant: "secondary" })}>
        {t("home")}
      </Link>
    </AuthLayout>
  );
}
