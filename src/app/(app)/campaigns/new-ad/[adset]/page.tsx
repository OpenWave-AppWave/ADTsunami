import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { aiBlocks } from "@/app/(app)/generator/ai-blocks";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { oneAdStart } from "@/lib/ad-generator/one-ad";
import { publishForPage } from "@/lib/ad-publish";
import { withoutQueryValues } from "@/lib/db";
import { errorText } from "@/lib/error-text";
import { newAdLink, oneAdLink } from "@/lib/new-ad-link";
import { requireMember } from "@/lib/session";
import { OneAdScreen } from "./one-ad-form";
import { Result } from "./result";

type Props = { params: Promise<{ adset: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("oneAd"))("title") };
}

/**
 * One ad into an ad set on one screen (feature 035). `?ad=`: one draft, else the member's unfinished one. `?made=`: the
 * publish that came out of it. `?form=`: a lead form just made for it.
 */
export default async function OneAdPage({ params, searchParams }: Props) {
  const { user } = await requireMember();
  const [{ adset }, query, locale, t] = await Promise.all([params, searchParams, getLocale(), getTranslations("oneAd")]);
  const asked = (key: string) => (typeof query[key] === "string" ? query[key] : undefined);
  const made = asked("made");
  const detail = made ? await withoutQueryValues(publishForPage(made, user.id)) : null;
  if (made && detail?.plan.adset?.id !== adset) notFound();
  const [start, blocks, all] = await Promise.all([detail ? null : withoutQueryValues(oneAdStart(user.id, adset, locale === "en" ? "en" : "pl", asked("ad"))), aiBlocks(), getTranslations()]);
  if (!detail && !start) notFound();
  const { publish } = start?.draft ?? {};
  if (publish && publish.state !== "failed") redirect(`${oneAdLink(adset)}?made=${publish.id}`);
  const place = detail ? { account: detail.adAccountId, campaign: detail.plan.campaign.name, adset: detail.plan.adsetName } : start && { account: start.account.id, campaign: start.campaign.name, adset: start.adset.name };
  return (
    <div className="grid gap-8">
      <div className="grid gap-3">
        {place && (
          <Link href={`/campaigns?${new URLSearchParams({ account: place.account, level: "ad", adset })}`} className="w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
            {t("backToAdset")}
          </Link>
        )}
        <PageHeader title={t("title")} description={place && <span className="[overflow-wrap:anywhere]">{t("where", { campaign: place.campaign, adset: place.adset })}</span>} />
      </div>
      {detail && <Result detail={detail} adsetId={adset} />}
      {start &&
        (start.refused !== null ? (
          <div className="grid justify-items-start gap-4">
            <div role="alert" className="grid max-w-prose gap-1 text-sm">
              <p className="font-medium">{t("refused")}</p>
              <p className="text-warning">{errorText(all, start.refused, "oneAd")}</p>
            </div>
            <Link href={newAdLink({ account: start.account.id, campaign: start.campaign.id })} className={buttonVariants({ variant: "secondary" })}>
              {t("elsewhere")}
            </Link>
          </div>
        ) : (
          <OneAdScreen start={start} blocks={blocks} newForm={asked("form") ?? null} />
        ))}
    </div>
  );
}
