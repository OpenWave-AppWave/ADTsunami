import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { AuthLayout } from "@/components/auth-layout";
import { GLYPHS, Wordmark } from "@/components/wave-mark";
import { requireMember } from "@/lib/session";
import { NewPasswordForm } from "./new-password-form";

const brand = <Wordmark name="adtsunami" glyph={GLYPHS.adtsunami} />;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("newPassword"))("title") };
}

export default async function NewPasswordPage() {
  const { user } = await requireMember({ allowMustChangePassword: true });
  if (!user.mustChangePassword) redirect("/");
  const t = await getTranslations("newPassword");
  return (
    <AuthLayout brand={brand} title={t("title")} description={t("body")}>
      <NewPasswordForm />
    </AuthLayout>
  );
}
