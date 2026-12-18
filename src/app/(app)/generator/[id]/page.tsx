import { ArrowLeft, Download, Send } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { cn } from "cn";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { COPY_ESTIMATE_USD } from "@/lib/ad-generator/constants";
import { getBrief, runwareStatus, winnerAds } from "@/lib/ad-generator/service";
import { briefPublishes } from "@/lib/ad-publish";
import { AdPreview } from "@/components/ad-preview";
import { adForTeam, mediaPositions } from "@/lib/ad-previews";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { BriefForm } from "../brief-form";
import { DeleteBrief, DuplicateBrief, GenerateCopy, ReferencePicker } from "./brief-controls";
import { CopyView } from "./copy-view";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ v?: string | string[] }> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("generator"))("title") };
}

export default async function BriefPage({ params, searchParams }: Props) {
  await requireMember();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const [detail, runware, winners, t, tp, format] = await Promise.all([getBrief(id), runwareStatus(), winnerAds(), getTranslations("generator"), getTranslations("publish"), getFormatter()]);
  if (!detail) notFound();
  const published = await briefPublishes(detail.id);
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  const shown = detail.versions.find((v) => v.id === query.v) ?? detail.versions[0];
  // The winner ad as it looks (feature 008), with a link to its page.
  const winnerAd = detail.reference?.kind === "winner" ? await withoutQueryValues(adForTeam(detail.reference.adId)) : null;
  const winnerMedia = winnerAd?.creative ? await mediaPositions(winnerAd.id) : [];
  const winnerPreview = winnerAd && (
    <div className="grid justify-items-start gap-2">
      {winnerAd.creative && <AdPreview adId={winnerAd.id} name={winnerAd.name ?? winnerAd.id} advertiser={winnerAd.adAccountName} creative={winnerAd.creative} media={winnerMedia} hasThumbnail={winnerAd.hasThumbnail} version={winnerAd.creativeFetchedAt} className="max-w-xs" />}
      <Link href={`/ads/${winnerAd.id}`} className="text-sm font-medium underline underline-offset-2">
        {t("reference.openAd")}
      </Link>
    </div>
  );

  let blocked: string | null = null;
  if (!runware) blocked = t("notConfigured");
  else if (runware.monthSpentUsd >= runware.budgetUsd) {
    const resets = new Date(runware.monthStartsAt);
    resets.setMonth(resets.getMonth() + 1);
    blocked = t("budgetReached", { date: format.dateTime(resets, { dateStyle: "medium" }) });
  }

  return (
    <div className="grid gap-6">
      <Link href="/generator" className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-text-secondary hover:text-foreground">
        <ArrowLeft aria-hidden className="size-4" />
        {t("back")}
      </Link>
      <PageHeader
        title={detail.name}
        description={runware ? <span className="tabular-nums">{t("spent", { spent: usd(runware.monthSpentUsd), budget: usd(runware.budgetUsd) })}</span> : t("notConfigured")}
        actions={
          <>
            <DuplicateBrief name={detail.name} brief={detail.brief} />
            <DeleteBrief id={detail.id} name={detail.name} />
          </>
        }
      />

      <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-6 @4xl/main:sticky @4xl/main:top-20 @4xl/main:max-h-[calc(100dvh-6rem)] @4xl/main:overflow-y-auto @4xl/main:overscroll-contain">
          <Section id="brief" title={t("briefTitle")}>
            <BriefForm id={detail.id} initial={{ name: detail.name, ...detail.brief }} />
          </Section>
          <Section id="reference" title={t("reference.title")} intro={t("reference.intro")}>
            <ReferencePicker briefId={detail.id} reference={detail.reference} referenceCopy={detail.referenceCopy} winners={winners} winnerPreview={winnerPreview} />
          </Section>
          {published.length > 0 && (
            <Section id="published" title={tp("result.listTitle")}>
              <ul className="grid divide-y divide-border text-sm">
                {published.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <Link href={`/generator/publish/${p.id}`} className="min-w-0 font-medium break-words hover:underline">
                      {p.plan.campaign.name}
                      <span className="block text-xs font-normal text-muted-foreground">{when(p.createdAt)}</span>
                    </Link>
                    <Badge variant={p.state === "created" ? "success" : p.state === "failed" ? "danger" : "neutral"}>{tp(`result.states.${p.state}`)}</Badge>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>

        <div className="grid min-w-0 gap-6">
          <Section id="copy" title={t("copyTitle")}>
            <GenerateCopy briefId={detail.id} blocked={blocked} estimate={usd(COPY_ESTIMATE_USD)} />
            {detail.versions.length > 0 && (
              <nav aria-label={t("versions.label")}>
                <ul className="flex flex-wrap gap-2">
                  {detail.versions.map((v) => {
                    const active = v.id === shown?.id;
                    return (
                      <li key={v.id}>
                        <Link
                          href={`/generator/${detail.id}?v=${v.id}`}
                          aria-current={active ? "page" : undefined}
                          className={cn("grid rounded-md border border-border px-3 py-1.5 text-xs hover:bg-accent", active && "border-brand-ink bg-accent")}
                        >
                          <span className="flex items-center gap-1.5 font-medium">
                            {t("versions.n", { n: v.n })}
                            {v.edited && <Badge variant="neutral">{t("versions.edited")}</Badge>}
                          </span>
                          <span className="text-muted-foreground">
                            {when(v.createdAt)}
                            {v.cost !== null && ` · ${usd(v.cost)}`}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </nav>
            )}
          </Section>

          {shown && (
            <section aria-labelledby="version-title" className="grid gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 id="version-title" className="text-base font-semibold">
                  {t("versions.shown", { n: shown.n })}
                  <span className="block text-xs font-normal text-muted-foreground">{t("versions.by", { name: shown.createdBy ?? t("system"), date: when(shown.createdAt) })}</span>
                </h2>
                <div className="flex flex-wrap gap-2">
                  <a href={`/api/generator/versions/${shown.id}/export`} download className={buttonVariants({ variant: "secondary" })}>
                    <Download aria-hidden />
                    {t("export")}
                  </a>
                  <Link href={`/generator/${detail.id}/publish?v=${shown.id}`} className={buttonVariants()}>
                    <Send aria-hidden />
                    {tp("open")}
                  </Link>
                </div>
              </div>
              <CopyView
                key={shown.id}
                versionId={shown.id}
                pkg={shown.pkg}
                flags={shown.flags}
                images={detail.images.filter((i) => i.versionId === shown.id)}
                blocked={blocked}
              />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function Section({ id, title, intro, children }: { id: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} className="glass-dense grid gap-4 rounded-lg p-5">
      <div className="grid gap-1">
        <h2 id={`${id}-title`} className="text-base font-semibold">
          {title}
        </h2>
        {intro && <p className="text-sm text-text-secondary">{intro}</p>}
      </div>
      {children}
    </section>
  );
}
