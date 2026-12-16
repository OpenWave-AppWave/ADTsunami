import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { AuthLayout } from "@/components/auth-layout";
import { requireMember } from "@/lib/session";
import { NewPasswordForm } from "./new-password-form";

export default async function NewPasswordPage() {
  const { user } = await requireMember({ allowMustChangePassword: true });
  if (!user.mustChangePassword) redirect("/");
  const t = await getTranslations("newPassword");
  return (
    <AuthLayout title={t("title")} description={t("body")}>
      <NewPasswordForm />
    </AuthLayout>
  );
}
