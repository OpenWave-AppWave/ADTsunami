"use client";

import { ExternalLink } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "cn";
import { Thumb } from "@/components/thumb";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { isNewAd, type LibraryAd, libraryAdLink } from "@/lib/ad-library-rows";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { followPageAction, forgetAdAction, restoreAdAction, saveAdAction } from "./actions";
import { answered, cardId, focusOn } from "./browser";
import { IdeaSheet } from "./idea-sheet";
import { NoteDialog } from "./note-dialog";

const DAY = 86_400_000;
const YEAR = 365;
const PLATFORMS: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", messenger: "Messenger", audience_network: "Audience Network", threads: "Threads", whatsapp: "WhatsApp" };
const dayOf = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY;

/** Changes the ads a list holds: what a member did with one shows at once, on every card it concerns. */
export type Change = (update: (ad: LibraryAd) => LibraryAd) => void;
type Shown = {
  /** The day it is for the team, for the bar. */
  today: string;
  /** The id of the list's heading: the focus goes there when the card it was in goes. */
  heading: string;
  /** Every ad is of one followed Page: nothing about following on the cards. */
  onePage?: boolean;
};

/** Other advertisers' ads, the same card in every list. */
export function LibraryCards({ ads, change, ...shown }: { ads: LibraryAd[]; change: Change } & Shown) {
  return (
    <ul className="grid items-start gap-4 @4xl/main:grid-cols-2 @7xl/main:grid-cols-3">
      {ads.map((ad, i) => (
        // "Show more" leaves the focus on the first card after those that were there.
        <li key={ad.id} id={cardId(i)} tabIndex={-1} className="min-w-0">
          <LibraryCard ad={ad} change={change} {...shown} />
        </li>
      ))}
    </ul>
  );
}

/** The cards of a list the server read. */
export function KeptCards({ ads, ...shown }: { ads: LibraryAd[] } & Shown) {
  const [state, setState] = useState({ from: ads, ads });
  const current = state.from === ads ? state : { from: ads, ads };
  if (current !== state) setState(current);
  return <LibraryCards ads={current.ads} change={(update) => setState((s) => ({ ...s, ads: s.ads.map(update) }))} {...shown} />;
}

/** When the ad ran, on an axis of the last 12 months with a tick a month and today at the end (the words beside it say the same). */
function RunBar({ ad, today }: { ad: LibraryAd; today: string }) {
  const end = ad.active ? 0 : ad.stoppedOn && dayOf(today) - dayOf(ad.stoppedOn);
  if (ad.days === null || typeof end !== "number" || end >= YEAR) return null;
  const right = Math.max(0, end) / YEAR;
  const width = Math.min(ad.days, YEAR - end) / YEAR;
  return (
    <div aria-hidden="true" className="relative h-3 max-w-64">
      <span className={cn("absolute top-0 h-1.5 min-w-0.5", ad.active ? "bg-brand-ink" : "bg-muted-foreground")} style={{ right: `${right * 100}%`, width: `${width * 100}%` }} />
      <span className="absolute inset-x-0 top-1.5 h-px bg-foreground" />
      {Array.from({ length: 12 }, (_, i) => (
        <span key={i} className="absolute top-1.5 h-1 w-px bg-foreground" style={{ left: `${(i / 12) * 100}%` }} />
      ))}
      <span className="absolute top-1 right-0 h-2 w-px bg-brand-ink" />
    </div>
  );
}

function LibraryCard({ ad, change, today, heading, onePage = false }: { ad: LibraryAd; change: Change } & Shown) {
  const t = useTranslations("inspirations.card");
  const format = useFormatter();
  const errorText = useErrorText();
  const toast = useToast();
  const id = useId();
  const ideaButton = useRef<HTMLButtonElement>(null);
  const noteButton = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLElement>(null);
  const [open, setOpen] = useState<"idea" | "note" | null>(null);
  const [whole, setWhole] = useState(false);
  const [saving, startSaving] = useLongTask();
  const [following, startFollowing] = useLongTask();
  const { content, pageName: name } = ad;
  const text = content.bodies[0] ?? "";
  const long = text.length > 180 || text.split("\n").length > 4;
  const date = (day: string) => format.dateTime(new Date(`${day}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  // Among the saved ones an ad taken out goes, and the button with the focus goes with it.
  useLayoutEffect(() => {
    const here = card.current;
    return () => {
      if (here?.contains(document.activeElement) && here.dataset.removed !== undefined) focusOn(heading);
    };
  }, [heading]);
  const patch = (part: Partial<LibraryAd>) => change((other) => (other.id === ad.id ? { ...other, ...part } : other));
  const of = <span className="sr-only">: {t("of", { name })}</span>;

  const keep = () =>
    startSaving(async () => {
      const result = await answered(saveAdAction(ad.id));
      if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
      patch({ saved: result.saved });
      if (result.saved.note) toast({ title: t("alreadySaved"), variant: "info" });
    });
  const restore = (saved: LibraryAd["saved"]) =>
    startSaving(async () => {
      const result = await answered(restoreAdAction(ad.id));
      if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
      patch({ saved });
    });
  const forget = (saved: LibraryAd["saved"]) =>
    startSaving(async () => {
      if (card.current) card.current.dataset.removed = "";
      const result = await answered(forgetAdAction(ad.id));
      // Gone already: a teammate was faster, and that is what was asked for.
      if (!result.ok && result.error !== "not_found") {
        delete card.current?.dataset.removed;
        return toast({ title: errorText(result.error), variant: "error" });
      }
      patch({ saved: null });
      toast({ title: t("removed"), ...(result.ok && { undo: () => restore(saved) }) });
    });
  const follow = () =>
    startFollowing(async () => {
      const result = await answered(followPageAction(ad.pageId));
      if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
      change((other) => (other.pageId === ad.pageId ? { ...other, followed: true } : other));
      toast({ title: t("followedToast", { name }) });
    });

  return (
    <article ref={card} aria-labelledby={`${id}-name`} className="surface-panel @container grid gap-4 p-4">
      <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-x-4 gap-y-3 @sm:grid-cols-[10rem_minmax(0,1fr)] @sm:grid-rows-[auto_1fr]">
        <div className="group/picture relative aspect-square @sm:row-span-2">
          <Thumb
            size="fill"
            sources={ad.hasPicture ? [`/api/library/${ad.id}/picture`] : []}
            alt={t("picture", { name })}
            emptyLabel={t("noPicture")}
            kind={content.kind === "video" || content.kind === "carousel" ? content.kind : "image"}
            className="object-contain"
          />
          {/* A film shows only its first picture here, a carousel its first card. */}
          {(content.kind === "video" || content.kind === "carousel") && <span className="absolute top-1.5 left-1.5 rounded-sm bg-foreground px-1.5 text-xs font-medium text-background">{t(`kinds.${content.kind}`)}</span>}
          {/* Only while the tile without a picture stands there: an icon alone does not say that there is none. */}
          <span aria-hidden="true" className="absolute inset-x-1 bottom-1.5 hidden text-center text-xs text-text-secondary group-has-[[role=img]>svg]/picture:block">
            {t("noPictureShort")}
          </span>
        </div>
        <div className="grid min-w-0 gap-2.5">
          <div className={onePage ? "sr-only" : "flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1"}>
            <h3 id={`${id}-name`} dir="auto" className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
              {name}
            </h3>
            {!onePage &&
              (ad.followed ? (
                <Link href={`/inspirations/competitors/${ad.pageId}`} className="text-xs text-text-secondary underline decoration-text-decor underline-offset-4 hover:decoration-current">
                  {t("followed")}
                  {of}
                </Link>
              ) : (
                <Button type="button" variant="secondary" size="xs" pending={following} onClick={follow}>
                  {t("follow")}
                  <span className="sr-only">: {name}</span>
                </Button>
              ))}
          </div>
          <div className="grid gap-1.5">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-medium tabular-nums">
              {ad.days === null ? t(ad.active ? "runs" : "ended") : t(ad.active ? "runsFor" : "ranFor", { days: ad.days })}
              {onePage && isNewAd(ad, 7) && <Badge variant="info">{t("new")}</Badge>}
              {!ad.active && ad.days !== null && <Badge variant="neutral">{t("ended")}</Badge>}
            </p>
            <RunBar ad={ad} today={today} />
            {ad.startedOn && <p className="text-xs text-muted-foreground tabular-nums">{ad.active || !ad.stoppedOn ? t("since", { date: date(ad.startedOn) }) : t("between", { from: date(ad.startedOn), to: date(ad.stoppedOn) })}</p>}
          </div>
        </div>
        <div className="col-span-2 grid min-w-0 content-start gap-1.5 text-sm @sm:col-span-1 @sm:col-start-2">
          {content.titles[0] && <p dir="auto" className="font-medium [overflow-wrap:anywhere]">{content.titles[0]}</p>}
          <p id={`${id}-text`} dir="auto" className={cn("[overflow-wrap:anywhere] whitespace-pre-line", !text && "text-text-secondary", long && !whole && "line-clamp-4")}>
            {text || t("noText")}
          </p>
          {long && (
            <Button type="button" variant="link" size="sm" className="justify-self-start px-0" aria-expanded={whole} aria-controls={`${id}-text`} onClick={() => setWhole(!whole)}>
              {t(whole ? "less" : "whole")}
              {of}
            </Button>
          )}
        </div>
      </div>

      <dl className="grid gap-x-4 gap-y-1 text-sm [&>div]:grid [&>div]:grid-cols-[6rem_minmax(0,1fr)] [&>div]:items-baseline [&>div]:gap-x-4 @sm:[&>div]:grid-cols-[10rem_minmax(0,1fr)] [&_dd]:[overflow-wrap:anywhere] [&_dt]:text-xs [&_dt]:text-muted-foreground">
        {content.hosts.length > 0 && (
          <div>
            <dt>{t("leadsTo")}</dt>
            <dd>{content.hosts.join(", ")}</dd>
          </div>
        )}
        {ad.euReach !== null && (
          <div>
            <dt>{t("reach")}</dt>
            <dd className="tabular-nums">{t("reachValue", { count: Number(ad.euReach.toPrecision(2)) })}</dd>
          </div>
        )}
        {content.platforms.length > 0 && (
          <div>
            <dt>{t("shown")}</dt>
            <dd>{content.platforms.map((platform) => PLATFORMS[platform] ?? platform).join(", ")}</dd>
          </div>
        )}
      </dl>

      {ad.saved && (
        <div className="grid justify-items-start gap-1 border-t border-border pt-3 text-sm">
          {ad.saved.note && <p className="max-w-prose [overflow-wrap:anywhere] whitespace-pre-line">{ad.saved.note}</p>}
          <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
            {t(ad.saved.by ? "savedBy" : "savedAt", { date: format.dateTime(new Date(ad.saved.at), { dateStyle: "medium" }), name: ad.saved.by ?? "" })}
            <Button ref={noteButton} type="button" variant="link" size="xs" className="px-0" onClick={() => setOpen("note")}>
              {t(ad.saved.note ? "changeNote" : "addNote")}
              {of}
            </Button>
          </p>
        </div>
      )}
      {ad.gone && <p className="text-xs text-text-secondary">{t("gone")}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <Button ref={ideaButton} type="button" variant="secondary" onClick={() => setOpen("idea")}>
          {t(ad.idea ? "seeIdea" : "takeApart")}
          {of}
        </Button>
        <Button type="button" variant={ad.saved ? "ghost" : "secondary"} pending={saving} onClick={() => (ad.saved ? forget(ad.saved) : keep())}>
          {t(ad.saved ? "remove" : "save")}
          {of}
        </Button>
        {!ad.gone && (
          <a href={libraryAdLink(ad.id)} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "ghost", className: "ml-auto text-text-secondary" })}>
            <span>
              {t("open")}
              <span className="sr-only">
                : {t("of", { name })} ({t("newTab")})
              </span>
            </span>
            <ExternalLink aria-hidden />
          </a>
        )}
      </div>

      {open === "idea" && <IdeaSheet ad={ad} onIdea={(idea) => patch({ idea })} onClose={() => setOpen(null)} opener={ideaButton} />}
      {open === "note" && ad.saved && <NoteDialog ad={ad} saved={ad.saved} onSaved={(saved) => patch({ saved })} onClose={() => setOpen(null)} opener={noteButton} />}
    </article>
  );
}
