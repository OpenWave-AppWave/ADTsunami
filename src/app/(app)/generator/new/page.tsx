import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { AdImage } from "@/components/ad-parts";
import { PageHeader } from "@/components/page-header";
import { adForTeam } from "@/lib/ad-previews";
import { withoutQueryValues } from "@/lib/db";
import { offerById } from "@/lib/manager/offer";
import { briefFromOffer } from "@/lib/manager/offer-rules";
import { requireMember } from "@/lib/session";
import { BriefForm } from "../brief-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("generator"))("newBrief") };
}

type Props = { searchParams: Promise<{ winner?: string | string[]; refresh?: string | string[]; offer?: string | string[] }> };

/**
 * A new brief; `?winner=<adId>` (the winners page) starts it with that ad as the reference, `&refresh=1` as a fresh
 * variant of a tired winner; `?offer=<id>` (the manager's "Oferta" tab) fills it with that saved offer.
 */
export default async function NewBriefPage({ searchParams }: Props) {
  await requireMember();
  const query = await searchParams;
  const [t, winner, offer] = await Promise.all([
    getTranslations("generator"),
    typeof query.winner === "string" ? withoutQueryValues(adForTeam(query.winner)) : null,
    typeof query.offer === "string" ? offerById(query.offer) : null,
  ]);
  const fromOffer = offer && briefFromOffer(offer.offer);
  const refresh = Boolean(winner) && query.refresh === "1";
  const name = winner ? (winner.name ?? winner.id) : "";
  return (
    <div className="grid max-w-3xl gap-6">
      <Link href="/generator" className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-text-secondary hover:text-foreground">
        <ArrowLeft aria-hidden className="size-4" />
        {t("back")}
      </Link>
      <PageHeader title={t("newBrief")} description={t("newBriefIntro")} />
      {winner && (
        <section aria-labelledby="new-brief-reference" className="glass-dense grid gap-3 rounded-lg p-5">
          <h2 id="new-brief-reference" className="text-base font-semibold">
            {t("reference.title")}
          </h2>
          <div className="flex min-w-0 items-center gap-3 text-sm">
            <AdImage adId={winner.id} image={winner.hasThumbnail ? "thumbnail" : null} alt="" className="size-12 shrink-0 rounded-md border border-border" />
            <span className="grid min-w-0 gap-0.5">
              <span className="truncate font-medium">{t("reference.currentWinner", { name })}</span>
              <span className="truncate text-xs text-muted-foreground">{winner.adAccountName}</span>
            </span>
          </div>
          <p className="text-sm text-text-secondary">{refresh ? t("handoff.refreshIntro") : t("handoff.intro")}</p>
          <Link href="/generator/new" className="w-fit text-sm font-medium underline underline-offset-2">
            {t("reference.clear")}
          </Link>
        </section>
      )}
      <section aria-label={t("briefTitle")} className="glass-dense rounded-lg p-5">
        <BriefForm
          key={`${winner?.id ?? ""}${refresh}${offer?.id ?? ""}`}
          referenceAdId={winner?.id}
          initial={{
            ...(fromOffer && { ...fromOffer, name: (fromOffer.offerName || fromOffer.offer).slice(0, 200) }),
            ...(winner && { name: t(refresh ? "handoff.refreshName" : "handoff.name", { name }).slice(0, 200), ...(refresh && { industryNotes: t("handoff.refreshNote", { name }).slice(0, 1000) }) }),
          }}
        />
      </section>
    </div>
  );
}
