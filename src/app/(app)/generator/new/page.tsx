import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { accountChoices, askedTarget, fromOffer, startAccount, startingAds } from "@/lib/ad-generator/flow";
import { briefSchema } from "@/lib/ad-generator/schema";
import { GOALS } from "@/lib/ad-goals";
import { ideaFor } from "@/lib/ad-library";
import { LIBRARY_ID } from "@/lib/ad-library-rows";
import { adForTeam } from "@/lib/ad-previews";
import { withoutQueryValues } from "@/lib/db";
import { errorText } from "@/lib/error-text";
import { offerById, offerFor } from "@/lib/manager/offer";
import { requireMember } from "@/lib/session";
import { aiBlocks } from "../ai-blocks";
import { Frame } from "../frame";
import { OfferStep } from "../offer-step";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("newAd"))("title") };
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * The first step of a new ad. The address may bring something to start from: `?winner=<adId>` an ad (with `&refresh=1`
 * a new variant of a tired one), `?offer=<id>` a saved offer, `?account=<id>` the ad account, `?goal=` what it is for,
 * `&campaign=<id>` and `&adset=<id>` the ones of that account it goes into, `?inspiration=<id>` an ad of Meta's library whose idea it takes up.
 */
export default async function NewAdPage({ searchParams }: Props) {
  const { user } = await requireMember();
  const query = await searchParams;
  const one = (key: string) => (typeof query[key] === "string" ? query[key] : "");
  const [t, all, { accounts, usual }, ads, winner, offer, inspiration, blocked] = await Promise.all([
    getTranslations("newAd"),
    getTranslations(),
    accountChoices(user.id, user.locale === "en" ? "en" : "pl"),
    startingAds(),
    one("winner") ? withoutQueryValues(adForTeam(one("winner"))) : null,
    one("offer") ? offerById(one("offer")) : null,
    LIBRARY_ID.test(one("inspiration")) ? withoutQueryValues(ideaFor(one("inspiration"))) : null,
    aiBlocks(),
  ]);
  const { accountId, unavailable } = await withoutQueryValues(startAccount(one("account") || offer?.adAccountId || winner?.adAccountId, { accounts, usual }));
  const target = accountId && accountId === one("account") ? await withoutQueryValues(askedTarget(accountId, { campaign: one("campaign"), adset: one("adset") })) : null;
  const into = target?.ok ? target : null;
  const saved = offer || !accountId ? null : await offerFor(accountId);
  const from = offer && (await fromOffer(offer));
  const refresh = Boolean(winner) && one("refresh") === "1";
  const winnerName = winner ? (winner.name ?? winner.id) : "";
  // Winners and tired ads are judged by their leads, so an ad made from one is for leads as well.
  const given = into ? into.goal : winner ? "leads" : GOALS.find((goal) => goal === one("goal"));
  // An empty offer is what the member types; the schema's other fields have their own empty values.
  const account = accounts.find((a) => a.id === accountId);
  const empty = { ...briefSchema.parse({ offer: "---", language: account?.language ?? (user.locale === "en" ? "en" : "pl") }), offer: "" };
  return (
    <Frame
      step="offer"
      target={
        target && !target.ok && (
          <p role="alert" className="max-w-prose text-sm text-warning">
            {t("target.refused", { why: errorText(all, target.error, "newAd") })}
          </p>
        )
      }
    >
      <OfferStep
        key={`${winner?.id ?? ""}${refresh}${offer?.id ?? ""}${inspiration?.id ?? ""}${accountId}${JSON.stringify(into?.join)}`}
        memberId={user.id}
        accounts={accounts}
        unavailable={unavailable}
        target={into}
        ads={winner && !ads.some((a) => a.id === winner.id) ? [{ id: winner.id, name: winnerName, account: winner.adAccountName, winner: false }, ...ads] : ads}
        savedOffer={saved && { id: saved.id, name: (saved.offer.offerName || saved.offer.offer).slice(0, 80) }}
        handoff={winner && (refresh ? "refresh" : "winner")}
        goalGiven={given !== undefined}
        blocked={blocked.texts}
        start={{
          name: winner ? t(refresh ? "offer.refreshName" : "offer.winnerName", { name: winnerName }).slice(0, 200) : "",
          goal: given ?? account?.goal ?? "leads",
          brief: { ...(from?.brief ?? empty), ...(refresh && { industryNotes: t("offer.refreshNote", { name: winnerName }).slice(0, 1000) }) },
          accountId,
          referenceAdId: winner?.id ?? null,
          referenceCopy: "",
          join: into?.join ?? null,
        }}
        // The idea leads the first texts; without one, what the offer's audit found.
        hint={inspiration?.notes ?? from?.hint}
        inspiration={inspiration}
      />
    </Frame>
  );
}
