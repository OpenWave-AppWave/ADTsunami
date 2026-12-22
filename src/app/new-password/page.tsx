import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { AuthLayout } from "@/components/auth-layout";
import { GLYPHS, Wordmark } from "@/components/wave-mark";
import { resumeAuthorize } from "@/lib/oauth-grants";
import { requireMember } from "@/lib/session";
import { NewPasswordForm } from "./new-password-form";

const brand = <Wordmark name="adtsunami" glyph={GLYPHS.adtsunami} />;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("newPassword"))("title") };
}

export default async function NewPasswordPage({ searchParams }: PageProps<"/new-password">) {
  const [{ user }, query] = await Promise.all([requireMember({ allowMustChangePassword: true }), searchParams]);
  if (!user.mustChangePassword) redirect("/");
  const t = await getTranslations("newPassword");
  return (
    <AuthLayout brand={brand} title={t("title")} description={t("body")}>
      <NewPasswordForm resume={resumeAuthorize(query)} />
    </AuthLayout>
  );
}
