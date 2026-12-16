import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { AuthLayout } from "@/components/auth-layout";
import { safeNext } from "@/lib/redirects";
import { getSession } from "@/lib/session";
import { smtpConfigured } from "@/lib/system-mail";
import { SignInForm } from "./sign-in-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("signIn"))("title") };
}

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const { next } = await searchParams;
  const target = safeNext(typeof next === "string" ? next : null);
  const session = await getSession();
  if (session && !session.user.deactivatedAt) redirect(target);
  const [t, canReset] = await Promise.all([getTranslations("signIn"), smtpConfigured()]);
  return (
    <AuthLayout title={t("title")} description={t("subtitle")}>
      <SignInForm next={target} canReset={canReset} />
    </AuthLayout>
  );
}
