import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { AuthLayout } from "@/components/auth-layout";
import { GLYPHS, Wordmark } from "@/components/wave-mark";
import { clientName, resumeAuthorize } from "@/lib/oauth-grants";
import { safeNext } from "@/lib/redirects";
import { getSession } from "@/lib/session";
import { smtpConfigured } from "@/lib/system-mail";
import { SignInForm } from "./sign-in-form";

const brand = <Wordmark name="adtsunami" glyph={GLYPHS.adtsunami} />;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("signIn"))("title") };
}

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const query = await searchParams;
  // An assistant's sign-in goes on where it was; also a member who is signed in signs in here when it asked for that.
  const resume = resumeAuthorize(query);
  const target = resume ?? safeNext(typeof query.next === "string" ? query.next : null);
  const session = await getSession();
  if (!resume && session && !session.user.deactivatedAt) redirect(target);
  const [t, canReset] = await Promise.all([getTranslations("signIn"), smtpConfigured()]);
  return (
    <AuthLayout brand={brand} title={t("title")} description={resume ? t("forAssistant", { client: clientName(String(query.client_id)) ?? "" }) : t("subtitle")}>
      <SignInForm next={target} canReset={canReset} />
    </AuthLayout>
  );
}
