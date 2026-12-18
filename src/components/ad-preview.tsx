"use client";

import { Play } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "cn";
import { type AdCreative, CTA_TYPES, humaniseCta } from "@/lib/ad-preview";
import { buttonVariants } from "@/components/ui/button";

type Props = {
  adId: string;
  name: string;
  /** Shown as the advertiser: the ad account's name. */
  advertiser: string;
  creative: AdCreative;
  /** Stored image positions (0 main or poster, 1..10 cards). */
  media: number[];
  hasThumbnail: boolean;
  /** When the stored images were read (the ad's `creativeFetchedAt`): part of their address, so a refresh is not hidden by the browser cache. */
  version?: Date | null;
  /** The main image's address when it is not the ad's own (feature 015: a generated image before publishing). */
  imageSrc?: string;
  className?: string;
};

const LONG_TEXT = 280;

/**
 * The ad as a feed-style card in Sea Glass (feature 008, not a Facebook clone): advertiser, primary text ("More" after
 * five lines), media (image, video with Play, carousel cards, dynamic variants), link domain, headline, description and
 * the call to action. Images and video come only from the app's own routes.
 */
export function AdPreview({ adId, name, advertiser, creative, media, hasThumbnail, version, imageSrc, className }: Props) {
  const t = useTranslations("ads.preview");
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  const v = version ? `?v=${version.getTime()}` : "";
  const image = (position: number) => (media.includes(position) ? `/api/ads/${adId}/media/${position}${v}` : position === 0 && hasThumbnail ? `/api/ads/${adId}/thumbnail` : null);
  const main = imageSrc ?? image(0);
  const body = creative.body;
  const long = body !== null && (body.length > LONG_TEXT || body.split("\n").length > 5);
  const cta = creative.cta && creative.cta !== "NO_BUTTON" ? ((CTA_TYPES as readonly string[]).includes(creative.cta) ? t(`cta.${creative.cta}`) : humaniseCta(creative.cta)) : null;
  let domain: string | null = null;
  if (creative.linkUrl) domain = new URL(creative.linkUrl).hostname.replace(/^www\./, "");

  return (
    <article aria-label={t("label", { name })} className={cn("grid w-full max-w-[30rem] content-start overflow-hidden rounded-lg border border-border bg-dense-solid", className)}>
      <header className="grid gap-0.5 px-4 pt-3 pb-2">
        <span className="truncate text-sm font-semibold">{advertiser}</span>
        <span className="text-xs text-muted-foreground">{t("sponsored")}</span>
      </header>
      {body && (
        <div className="grid justify-items-start gap-1 px-4 pb-3">
          <p id={bodyId} className={cn("text-sm whitespace-pre-line [overflow-wrap:anywhere]", long && !expanded && "line-clamp-5")}>
            {body}
          </p>
          {long && (
            <button type="button" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)} className="rounded-sm text-sm font-medium text-text-secondary hover:text-foreground">
              {expanded ? t("less") : t("more")}
            </button>
          )}
        </div>
      )}

      {creative.format === "carousel" && creative.cards.length > 0 ? (
        <ul aria-label={t("cardsLabel")} className="flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-3 contain-inline-size">
          {creative.cards.map((card, i) => {
            const src = image(i + 1);
            return (
              <li key={i} tabIndex={0} aria-label={t("card", { n: i + 1, count: creative.cards.length })} className="grid w-[72%] shrink-0 snap-start content-start overflow-hidden rounded-md border border-border">
                {src ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={src} alt={t("cardAlt", { n: i + 1, name })} loading="lazy" className="aspect-square w-full bg-muted object-cover" />
                ) : (
                  <span aria-hidden className="aspect-square w-full bg-muted" />
                )}
                {(card.title || card.body) && (
                  <span className="grid gap-0.5 bg-muted/60 px-3 py-2">
                    {card.title && <span className="truncate text-sm font-semibold">{card.title}</span>}
                    {card.body && <span className="line-clamp-2 text-xs text-text-secondary">{card.body}</span>}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : creative.format === "video" ? (
        <VideoPlayer adId={adId} name={name} poster={main} />
      ) : main ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={main} alt={t("imageAlt", { name })} className="aspect-square w-full bg-muted object-cover" />
      ) : (
        <span className="grid aspect-[1.91/1] w-full place-items-center bg-muted text-sm text-muted-foreground">{t("noMedia")}</span>
      )}

      {(domain || creative.title || creative.description || cta) && (
        <footer className="flex flex-wrap items-center gap-3 bg-muted/60 px-4 py-3">
          {/* At least 10rem for the texts: in a narrow card the button wraps below them instead of squeezing them. */}
          <div className="grid min-w-40 flex-1 gap-0.5">
            {domain && <span className="truncate text-xs text-muted-foreground">{domain}</span>}
            {creative.title && <span className="line-clamp-2 text-sm font-semibold">{creative.title}</span>}
            {creative.description && <span className="line-clamp-2 text-xs text-text-secondary">{creative.description}</span>}
          </div>
          {cta &&
            (creative.linkUrl ? (
              <a href={creative.linkUrl} target="_blank" rel="noopener noreferrer nofollow" className={buttonVariants({ variant: "secondary", size: "sm" })}>
                {cta}
                <span className="sr-only">{t("opensNewTab")}</span>
              </a>
            ) : (
              <span className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "pointer-events-none")}>{cta}</span>
            ))}
        </footer>
      )}

      {creative.format === "dynamic" && (creative.bodies.length > 1 || creative.titles.length > 1) && (
        <details className="border-t border-border px-4 py-3 text-sm">
          <summary className="w-fit cursor-pointer rounded-sm font-medium text-text-secondary hover:text-foreground">{t("variants")}</summary>
          <div className="mt-2 grid gap-3">
            {creative.bodies.length > 1 && (
              <div className="grid gap-1">
                <h3 className="text-xs font-medium text-muted-foreground">{t("variantBodies")}</h3>
                <ol className="grid list-decimal gap-1 pl-5">
                  {creative.bodies.map((text, i) => (
                    <li key={i} className="whitespace-pre-line [overflow-wrap:anywhere]">
                      {text}
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {creative.titles.length > 1 && (
              <div className="grid gap-1">
                <h3 className="text-xs font-medium text-muted-foreground">{t("variantTitles")}</h3>
                <ol className="grid list-decimal gap-1 pl-5">
                  {creative.titles.map((text, i) => (
                    <li key={i}>{text}</li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        </details>
      )}
    </article>
  );
}

/** The poster with Play; Play loads the video through the app's streaming route (never stored, Meta reached only then). */
function VideoPlayer({ adId, name, poster }: { adId: string; name: string; poster: string | null }) {
  const t = useTranslations("ads.preview");
  const [playing, setPlaying] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (playing) video.current?.focus();
  }, [playing]);

  if (playing) {
    return (
      <video ref={video} src={`/api/ads/${adId}/video`} poster={poster ?? undefined} controls autoPlay playsInline preload="metadata" aria-label={t("videoLabel", { name })} className="aspect-square w-full bg-black object-contain" />
    );
  }
  return (
    <div className="relative">
      {poster ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={poster} alt={t("posterAlt", { name })} className="aspect-square w-full bg-muted object-cover" />
      ) : (
        <span aria-hidden className="block aspect-square w-full bg-muted" />
      )}
      <button
        type="button"
        onClick={() => setPlaying(true)}
        className="glass-float absolute inset-0 m-auto inline-flex size-fit items-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <Play aria-hidden className="size-4" />
        {t("play")}
      </button>
    </div>
  );
}
