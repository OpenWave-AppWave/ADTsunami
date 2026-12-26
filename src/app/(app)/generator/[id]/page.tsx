import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Refusal } from "@/app/(app)/campaigns/refusal";
import { EmptyState } from "@/components/empty-state";
import { TideProgress } from "@/components/tide-progress";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { accountChoices, adPictures, placeStart, startAccount, startingAds, summaryOf } from "@/lib/ad-generator/flow";
import { ownAt } from "@/lib/ad-generator/schema";
import { type BriefDetail, getBrief } from "@/lib/ad-generator/service";
import { joinOf, openStep, outcomeOf, reachedStep, type Step, STEPS } from "@/lib/ad-generator/steps";
import { targetFor } from "@/lib/ad-generator/target";
import { writingOf } from "@/lib/ad-generator/writing";
import { briefVideos } from "@/lib/ad-videos";
import { briefPublishes } from "@/lib/ad-publish";
import { copiedPlaces } from "@/lib/copied-words";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { aiBlocks } from "../ai-blocks";
import { CheckStep } from "../check-step";
import { Frame } from "../frame";
import { ImageStep } from "../image-step";
import { More } from "../more";
import { OfferStep } from "../offer-step";
import { CopiedNote, Fold, StepBar } from "../parts";
import { PlaceStep } from "../place-step";
import { TextStep } from "../text-step";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("newAd"))("title") };
}

/**
 * A new ad at one of its steps (`?step=`), or without one where it got to: the publish that came out of it, or its first
 * open step. `?v=<version>` shows earlier texts.
 */
export default async function AdPage({ params, searchParams }: Props) {
  const { user } = await requireMember();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const ad = await getBrief(id);
  if (!ad) notFound();
  const version = typeof query.v === "string" ? query.v : null;
  const publishes = await briefPublishes(ad.id);
  if (!query.step && !version) {
    const made = outcomeOf(publishes[0], ad.updatedAt);
    if (made) redirect(`/generator/publish/${made.id}`);
  }
  const reached = reachedStep(ad.flow);
  const step = openStep(query.step ?? (version ? "text" : null), reached);
  // Without the AI there is nothing to pick from.
  const own = step === "text" && !ad.versions.length && (ad.flow.own !== null || (await aiBlocks()).texts !== null);
  const live = step === "place" || step === "check";
  const Content = CONTENT[step];
  // The first step says it with a way out, the fourth is where it is chosen, the last one lists it.
  const join = step === "text" || step === "image" ? joinOf(ad.flow) : null;
  return (
    <Frame id={ad.id} name={ad.name} step={step} reached={reached} question={own ? "own" : step} made={publishes.length > 0 && <Made publishes={publishes} open={step === "check"} />} target={
        <>
          {join && <Target ad={ad} join={join} href={`/generator/${ad.id}?step=${STEPS.indexOf(reached) >= STEPS.indexOf("place") ? "place" : "offer"}`} />}
          {step !== "offer" && step !== "text" && <Copied ad={ad} step={step} />}
        </>
      }>
      {live ? (
        <Suspense key={step} fallback={<Reading />}>
          <Content ad={ad} memberId={user.id} version={version} openForm={query.open === "form"} />
        </Suspense>
      ) : (
        <Content ad={ad} memberId={user.id} version={version} openForm={false} />
      )}
    </Frame>
  );
}

async function Target({ ad, join, href }: { ad: BriefDetail; join: NonNullable<ReturnType<typeof joinOf>>; href: string }) {
  const [target, t] = await Promise.all([withoutQueryValues(targetFor(ad.flow.accountId ?? "", join)), getTranslations("newAd")]);
  // One that is gone is said at the fourth step, where another is chosen.
  if (!target.ok) return null;
  return (
    <p className="flex max-w-prose flex-wrap items-baseline gap-x-4 gap-y-1 text-sm text-text-secondary">
      <span className="min-w-0 [overflow-wrap:anywhere]">{t(target.adset ? "target.adset" : "target.campaign", { campaign: target.campaign, adset: target.adset ?? "" })}</span>
      <Link href={href} className="text-foreground underline underline-offset-4">
        {t("change")}
      </Link>
    </p>
  );
}

const COPIED_AT = { passage: { step: "text", label: "toText" }, picture: { step: "image", label: "toPicture" }, form: { step: "place&open=form", label: "toForm" } } as const;

/** After the texts: what still stands word for word in the ad the idea comes from, wherever people would read it. */
async function Copied({ ad, step }: { ad: BriefDetail; step: Step }) {
  const t = await getTranslations("newAd");
  // The form is made at the fourth step, which says it beside the form itself.
  const notes = copiedPlaces(ad).filter(({ where }) => where !== "form" || step === "check");
  if (!notes.length) return null;
  return (
    <div className="grid max-w-prose gap-5">
      {notes.map(({ where, passage }) => (
        <div key={`${where} ${passage}`} className="grid justify-items-start gap-2">
          <CopiedNote where={where} passage={passage} />
          {COPIED_AT[where].step !== step && (
            <Link href={`/generator/${ad.id}?step=${COPIED_AT[where].step}`} className="text-sm underline underline-offset-4">
              {t(`copied.${COPIED_AT[where].label}`)}
            </Link>
          )}
        </div>
      ))}
    </div>
  );
}

type StepProps = { ad: BriefDetail; memberId: string; version: string | null; openForm: boolean };

const CONTENT = { offer: Offer, text: Texts, image: Pictures, place: Place, check: Check };

async function Reading() {
  return <TideProgress label={(await getTranslations("newAd"))("reading")} />;
}

async function Offer({ ad, memberId }: StepProps) {
  const [{ accounts, usual }, ads, blocked, kept] = await Promise.all([accountChoices(memberId, ad.brief.language), startingAds(), aiBlocks(), withoutQueryValues(writingOf(ad.id))]);
  if (!kept) notFound();
  const { reference } = ad;
  const { accountId, unavailable } = await startAccount(ad.flow.accountId, { accounts, usual });
  const target = ad.flow.join && ad.flow.accountId === accountId ? await withoutQueryValues(targetFor(accountId ?? "", ad.flow.join)) : null;
  const texts = shownOf(ad);
  return (
    <OfferStep
      id={ad.id}
      start={{ ...kept.kept.offer, accountId, join: target?.ok ? target.join : null }}
      kept={kept}
      target={target?.ok ? target : null}
      accounts={accounts}
      unavailable={unavailable}
      ads={reference?.kind === "winner" && !ads.some((a) => a.id === reference.adId) ? [{ id: reference.adId, name: reference.adName, account: null, winner: false }, ...ads] : ads}
      inspiration={ad.inspiration}
      hasUpload={reference?.kind === "upload"}
      hasTexts={ad.versions.length > 0}
      hasOwn={texts !== undefined && ownAt(texts) >= 0}
      blocked={blocked.texts}
    />
  );
}

/** The texts an ad goes on with: the picked ones, else the newest. */
const shownOf = ({ versions, flow }: BriefDetail) => versions.find((v) => v.id === flow.pick?.versionId) ?? versions[0];

async function Texts({ ad, version }: StepProps) {
  const { goal, pick, hint } = ad.flow;
  const pinned = ad.versions.find((v) => v.id === version);
  const shown = pinned ?? shownOf(ad);
  const [blocked, start] = await Promise.all([aiBlocks(), withoutQueryValues(writingOf(ad.id))]);
  if (!start) notFound();
  return (
    <TextStep
      // Another version asked for: other cards. Texts written anew take their place in the same ones.
      key={pinned?.id ?? "now"}
      id={ad.id}
      goal={goal}
      versionId={shown?.id ?? null}
      ads={shown?.pkg.ads ?? []}
      ownIndex={shown ? ownAt(shown) : -1}
      picked={pick && pick.versionId === shown?.id ? pick.adIndex : null}
      start={start}
      pinned={pinned !== undefined}
      hint={hint ?? ""}
      inspired={ad.inspiration !== null}
      copied={shown?.flags.filter((flag) => flag.message === "copied_words") ?? []}
      blocked={blocked.texts}
      more={shown && <More id={ad.id} versions={ad.versions} shown={shown} />}
    />
  );
}

async function Pictures({ ad }: StepProps) {
  const { pick, imageId, videoId } = ad.flow;
  const picked = ad.versions.find((v) => v.id === pick?.versionId)?.pkg.ads[pick?.adIndex ?? 0];
  if (!pick || !picked) notFound();
  const [blocked, others, videos] = await Promise.all([aiBlocks(), adPictures(ad.reference?.kind === "winner" ? ad.reference.adId : null), briefVideos(ad.id)]);
  const own = (image: BriefDetail["images"][number]) => Number(image.adIndex === pick.adIndex);
  return (
    <ImageStep
      id={ad.id}
      pick={pick}
      idea={picked.image}
      images={[...ad.images].sort((a, b) => own(b) - own(a))}
      imageId={imageId}
      videos={videos}
      videoId={videoId}
      others={others}
      blocked={blocked.pictures}
    />
  );
}

/** A step that needs Meta and did not get an answer: why, and the way back. */
async function Stopped({ error, back }: { error: string; back: string }) {
  const t = await getTranslations("newAd");
  const own = error === "account_unavailable" || error === "currency_unknown";
  const known = own || error === "invalid" || error === "not_found";
  return (
    <div className="grid grid-rows-[minmax(0,1fr)_auto] gap-8">
      <div className="content-start">{known ? <p role="alert" className="max-w-prose text-sm text-destructive">{t(`errors.${own ? error : "choices_gone"}`)}</p> : <Refusal refused={{ error }} />}</div>
      <StepBar back={back}>
        <span />
      </StepBar>
    </div>
  );
}

const readsLeft = (memberId: string) => allow(`publish-read:${memberId}`, 30, 60_000);

async function Place({ ad, memberId, openForm }: StepProps) {
  const back = `/generator/${ad.id}?step=image`;
  if (!readsLeft(memberId)) return <Stopped error="rate_limited" back={back} />;
  const start = await withoutQueryValues(placeStart(memberId, ad.id));
  // Fields start from what is kept: another place kept meanwhile is another form.
  if (start.ok) return <PlaceStep key={JSON.stringify([start.draft, start.words, start.mark])} id={ad.id} start={start} copied={copiedPlaces(ad).flatMap(({ where, passage }) => (where === "form" ? [passage] : []))} openForm={openForm} />;
  if (start.error !== "account_unavailable" || ad.flow.accountId) return <Stopped error={start.error} back={back} />;
  const t = await getTranslations("newAd.noAccounts");
  return (
    <EmptyState
      title={t("title")}
      description={t("body")}
      action={
        <Link href="/accounts" className={buttonVariants()}>
          {t("action")}
        </Link>
      }
    />
  );
}

async function Check({ ad, memberId }: StepProps) {
  const back = `/generator/${ad.id}?step=place`;
  if (!readsLeft(memberId)) return <Stopped error="rate_limited" back={back} />;
  const [summary, { accounts }] = await Promise.all([withoutQueryValues(summaryOf(ad.id, memberId)), accountChoices(memberId, ad.brief.language)]);
  if (!summary.ok) return <Stopped error={summary.error} back={back} />;
  return <CheckStep id={ad.id} account={accounts.find((a) => a.id === summary.plan.adAccountId)?.name ?? summary.plan.adAccountId} summary={summary} />;
}

/** The ads already made from these texts, one click away at every step; open before the next one is created. */
async function Made({ publishes, open }: { publishes: Awaited<ReturnType<typeof briefPublishes>>; open: boolean }) {
  const [t, tp, format] = await Promise.all([getTranslations("newAd.check"), getTranslations("publish.result.states"), getFormatter()]);
  return (
    <Fold key={String(open)} title={t("made")} hint={format.number(publishes.length)} open={open}>
      <ul className="grid gap-2 text-sm">
        {publishes.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Link href={`/generator/publish/${p.id}`} className="min-w-0 [overflow-wrap:anywhere] underline underline-offset-4">
              {p.plan.headline}
            </Link>
            <Badge variant={p.state === "created" ? "success" : p.state === "failed" ? "danger" : "neutral"}>{tp(p.state)}</Badge>
            <time dateTime={p.createdAt.toISOString()} className="text-xs text-muted-foreground tabular-nums">
              {format.dateTime(p.createdAt, { dateStyle: "medium", timeStyle: "short" })}
            </time>
          </li>
        ))}
      </ul>
    </Fold>
  );
}
