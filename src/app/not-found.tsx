import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { AuthLayout } from "@/components/auth-layout";
import { buttonVariants } from "@/components/ui/button";
import { GLYPHS, Wordmark } from "@/components/wave-mark";

// The tab says it too, not just "ADTsunami" (the root not-found may set its own metadata).
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("notFound"))("title") };
}

/** An address no route answers: set like the public pages (no shell to stand in), with the one way back in. */
export default async function NotFound() {
  const t = await getTranslations("notFound");
  return (
    <AuthLayout brand={<Wordmark name="adtsunami" glyph={GLYPHS.adtsunami} />} title={t("title")} description={t("description")}>
      <Link href="/" className={buttonVariants({ className: "w-fit" })}>
        {t("home")}
      </Link>
    </AuthLayout>
  );
}
