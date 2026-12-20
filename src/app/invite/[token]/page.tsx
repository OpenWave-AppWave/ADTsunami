import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { AuthLayout } from "@/components/auth-layout";
import { GLYPHS, Wordmark } from "@/components/wave-mark";
import { SignOutButton } from "@/components/sign-out-button";
import { buttonVariants } from "@/components/ui/button";
import { getSession } from "@/lib/session";
import { findOpenInvite } from "@/lib/team";
import { AcceptInviteForm } from "./accept-invite-form";

const brand = <Wordmark name="adtsunami" glyph={GLYPHS.adtsunami} />;

// The token is in the URL; never leak it to other sites through the Referer header.
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("invite"))("title"), referrer: "no-referrer" };
}

export default async function InvitePage({ params }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const [invite, session, t] = await Promise.all([findOpenInvite(token), getSession(), getTranslations("invite")]);
  if (!invite) {
    return (
      <AuthLayout brand={brand} title={t("invalidTitle")} description={t("invalidBody")}>
        <Link href="/sign-in" className={buttonVariants({ variant: "secondary" })}>
          {t("toSignIn")}
        </Link>
      </AuthLayout>
    );
  }
  if (session) {
    return (
      <AuthLayout brand={brand} title={t("signedInTitle", { email: session.user.email })} description={t("signedInBody")}>
        <SignOutButton />
      </AuthLayout>
    );
  }
  return (
    <AuthLayout brand={brand} title={t("title")} description={t("subtitle", { email: invite.email })}>
      <AcceptInviteForm token={token} email={invite.email} />
    </AuthLayout>
  );
}
