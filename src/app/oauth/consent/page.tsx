import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { AuthLayout } from "@/components/auth-layout";
import { GLYPHS, Wordmark } from "@/components/wave-mark";
import { clientName } from "@/lib/oauth-grants";
import { requireMember } from "@/lib/session";
import { ConsentForm } from "./consent-form";

const brand = <Wordmark name="adtsunami" glyph={GLYPHS.adtsunami} />;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("oauth"))("pageTitle") };
}

/**
 * What an AI assistant asks for, and the member's answer. The address is signed by the OAuth library, which checks it
 * when the answer is sent; a made-up one shows a question whose answer is refused.
 */
export default async function ConsentPage({ searchParams }: PageProps<"/oauth/consent">) {
  const [{ user }, query, t] = await Promise.all([requireMember(), searchParams, getTranslations("oauth")]);
  const one = (name: string) => (typeof query[name] === "string" ? query[name] : "");
  const client = clientName(one("client_id"));
  const back = URL.canParse(one("redirect_uri")) ? new URL(one("redirect_uri")) : null;
  const scopes = one("scope").split(" ");
  if (!client || !back || !scopes.includes("mcp")) redirect("/oauth/error?error=invalid_request");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(back.hostname);
  return (
    <AuthLayout brand={brand} title={t("title", { client })} description={t("signedInAs", { name: user.name, email: user.email })}>
      <dl className="grid gap-3 text-sm">
        {[
          [t("from"), new URL(one("client_id")).hostname],
          [t("returnsTo"), local ? t("thisComputer") : back.hostname],
        ].map(([name, value]) => (
          <div key={name} className="grid gap-0.5">
            <dt className="text-xs text-muted-foreground">{name}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {local && (
        <p className="flex gap-2 text-sm">
          <span aria-hidden className="mt-1.5 size-1.5 shrink-0 bg-warning" />
          {t("localWarning", { client })}
        </p>
      )}
      <ConsentForm write={scopes.includes("write")} stay={scopes.includes("offline_access")} />
    </AuthLayout>
  );
}
