import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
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

const linkClass = "w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";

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
      <Link href={`/ads/${winnerAd.id}`} className={linkClass}>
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
    <div className="grid gap-10">
      <div className="grid gap-3">
        <Link href="/generator" className={linkClass}>
          {t("back")}
        </Link>
        <PageHeader
          title={<span className="break-words">{detail.name}</span>}
          description={runware && <span className="tabular-nums">{t("spent", { spent: usd(runware.monthSpentUsd), budget: usd(runware.budgetUsd) })}</span>}
          actions={
            <>
              <DuplicateBrief name={detail.name} brief={detail.brief} />
              <DeleteBrief id={detail.id} name={detail.name} />
            </>
          }
        />
      </div>

      <div className="grid items-start gap-x-10 gap-y-10 @4xl/main:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        {/* The brief stays in view while the copy scrolls; on a narrow page it comes first. */}
        <div className="grid min-w-0 gap-10 @4xl/main:sticky @4xl/main:top-16 @4xl/main:max-h-[calc(100dvh-5rem)] @4xl/main:overflow-y-auto @4xl/main:overscroll-contain @4xl/main:pr-1 lg:@4xl/main:top-8 lg:@4xl/main:max-h-[calc(100dvh-4rem)]">
          <Panel variant="plain" aria-labelledby="brief-title" title={<span id="brief-title">{t("briefTitle")}</span>}>
            <BriefForm id={detail.id} initial={{ name: detail.name, ...detail.brief }} />
          </Panel>
          <Panel variant="plain" aria-labelledby="reference-title" title={<span id="reference-title">{t("reference.title")}</span>} bodyClassName="grid gap-5">
            <p className="text-sm text-text-secondary">{t("reference.intro")}</p>
            <ReferencePicker briefId={detail.id} reference={detail.reference} referenceCopy={detail.referenceCopy} winners={winners} winnerPreview={winnerPreview} />
          </Panel>
          {published.length > 0 && (
            <Panel variant="plain" aria-labelledby="published-title" title={<span id="published-title">{tp("result.listTitle")}</span>}>
              <ul className="grid gap-3 text-sm">
                {published.map((p) => (
                  <li key={p.id} className="flex items-start justify-between gap-3">
                    <span className="grid min-w-0 gap-0.5">
                      <Link href={`/generator/publish/${p.id}`} className="font-medium break-words underline-offset-4 hover:underline">
                        {p.plan.campaign.name}
                      </Link>
                      <time dateTime={p.createdAt.toISOString()} className="text-xs text-muted-foreground tabular-nums">
                        {when(p.createdAt)}
                      </time>
                    </span>
                    <Badge variant={p.state === "created" ? "success" : p.state === "failed" ? "danger" : "neutral"}>{tp(`result.states.${p.state}`)}</Badge>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>

        <div className="grid min-w-0 gap-10">
          <Panel variant="plain" aria-labelledby="copy-title" title={<span id="copy-title">{t("copyTitle")}</span>} bodyClassName="grid gap-6">
            <GenerateCopy briefId={detail.id} blocked={blocked} estimate={usd(COPY_ESTIMATE_USD)} primary={detail.versions.length === 0} />
            {detail.versions.length > 0 && (
              <nav aria-labelledby="versions-title" className="grid gap-2">
                <h3 id="versions-title" className="text-xs text-muted-foreground">
                  {t("versions.label")}
                </h3>
                {/* Newest first; the version on screen carries the list's "this one" mark (the leading ink bar). */}
                <ol className="grid max-h-60 overflow-y-auto">
                  {detail.versions.map((v) => {
                    const active = v.id === shown?.id;
                    return (
                      <li key={v.id}>
                        <Link
                          href={`/generator/${detail.id}?v=${v.id}`}
                          scroll={false}
                          aria-current={active ? "page" : undefined}
                          className="flex min-h-8 items-baseline justify-between gap-4 px-2 py-1.5 text-sm hover:bg-accent aria-[current=page]:font-medium aria-[current=page]:shadow-[inset_2px_0_0_var(--foreground)]"
                        >
                          <span className="flex min-w-0 items-baseline gap-3">
                            {t("versions.n", { n: v.n })}
                            {v.edited && <span className="text-xs font-normal text-muted-foreground">{t("versions.edited")}</span>}
                          </span>
                          <span className="flex shrink-0 items-baseline gap-4 text-xs font-normal text-text-secondary tabular-nums">
                            <time dateTime={v.createdAt.toISOString()}>{when(v.createdAt)}</time>
                            {v.cost !== null && <span className="w-16 text-right">{usd(v.cost)}</span>}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ol>
              </nav>
            )}
          </Panel>

          {shown && (
            <section aria-labelledby="version-title" className="grid gap-10">
              <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
                <div className="grid min-w-0 gap-0.5">
                  <h2 id="version-title" className="text-base font-medium">
                    {t("versions.shown", { n: shown.n })}
                  </h2>
                  <p className="text-xs text-muted-foreground">{t("versions.by", { name: shown.createdBy ?? t("system"), date: when(shown.createdAt) })}</p>
                </div>
                <div className="flex min-h-8 flex-wrap items-center gap-2">
                  <a href={`/api/generator/versions/${shown.id}/export`} download className={buttonVariants({ variant: "secondary" })}>
                    {t("export")}
                  </a>
                  <Link href={`/generator/${detail.id}/publish?v=${shown.id}`} className={buttonVariants()}>
                    {tp("open")}
                  </Link>
                </div>
              </header>
              <CopyView
                key={shown.id}
                versionId={shown.id}
                pkg={shown.pkg}
                flags={shown.flags}
                images={detail.images.filter((i) => i.versionId === shown.id)}
                blocked={blocked}
                publishHref={`/generator/${detail.id}/publish?v=${shown.id}`}
              />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
