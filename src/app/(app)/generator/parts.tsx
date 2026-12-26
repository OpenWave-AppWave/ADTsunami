"use client";

import { ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useId, useRef, useTransition } from "react";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import type { CopyPackage } from "@/lib/ad-generator/schema";
import type { RunView } from "@/lib/ad-generator/writing";
import type { CopiedPlace } from "@/lib/copied-words";
import type { SaveState } from "./live";

export type Note = CopyPackage["ads"][number]["compliance"][number];
export type AiBlock = { text: string; href: string } | null;

// The first page of a visit keeps the browser's own focus; every step opened after it starts at its question.
let visited = false;
/** `filling`: the AI was asked for the details; `error`: what went wrong after the ad was saved. */
export type Staying = { filling: boolean; error: string | null };
let staying: Staying | null = null;

/** The page that opens next is the same step under its own address: the focus stays with what the member did last. */
export const stayHere = (how: Staying) => void (staying = how);
/** How this page is opening, when it opens that way. */
export const isStaying = () => staying;
/** It has opened; every effect of its first render still knows. */
export const stayed = () => void setTimeout(() => (staying = null));

/** The step's question; it takes the focus when the member comes from another step. */
export function StepTitle({ children }: { children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (visited && !staying) title.current?.focus();
    visited = true;
  }, []);
  return (
    <h1 ref={title} tabIndex={-1} className="w-fit text-2xl font-medium outline-none">
      {children}
    </h1>
  );
}

let onward: string | null = null;
/** Once the step saved first is open under its own address, the one after it opens: browser Back then finds the step, not an empty new ad. */
export const goOnTo = (href: string) => void (onward = href);
/** Where the page of ad `id` was only passed on the way to. */
export function takeOnward(id: string) {
  const href = onward;
  onward = null;
  return href?.startsWith(`/generator/${id}?`) ? href : null;
}
/** The empty new ad has closed: unless the ad it became is open now, nothing is on its way any more. */
export function dropOnward() {
  if (onward?.split("?")[0] !== location.pathname) onward = null;
}

/** Opens another step; the first value is true until it is on screen, so that the button that opened it stays busy. */
export function useGo(): [boolean, (href: string, how?: "push" | "replace") => void] {
  const router = useRouter();
  const [going, start] = useTransition();
  return [going, useCallback((href, how = "push") => start(() => router[how](href)), [router])];
}

/** The end of every step: back on the left, the one main button on the right, always at the bottom of the screen. */
export function StepBar({ back, children }: { back?: string; children: ReactNode }) {
  const t = useTranslations("newAd");
  return (
    <div className="sticky bottom-0 z-(--z-sticky) -mx-4 -mb-6 flex items-center justify-between gap-3 self-end bg-background px-4 py-3 shadow-[inset_0_1px_0_var(--border)] sm:-mx-6 sm:px-6 lg:mx-0 lg:-mb-8 lg:px-0">
      {back ? (
        <Link href={back} className={buttonVariants({ variant: "ghost", size: "lg" })}>
          {t("previous")}
        </Link>
      ) : (
        <span />
      )}
      {children}
    </div>
  );
}

/** Instead of the progress when the server does not answer: nobody knows whether the AI still writes. */
export function Unknown() {
  return (
    <p role="status" className="max-w-prose text-sm text-warning">
      {useTranslations("newAd.ai")("unknown")}
    </p>
  );
}

/** The question `Elsewhere` asks; the bar at the bottom leads to it. */
const CONFLICT = "ad-conflict";

/** Whether what was typed is kept. Not announced: it changes with every pause. */
export function SaveNote({ state, className }: { state: SaveState; className?: string }) {
  const t = useTranslations("newAd.saving");
  if (!state) return null;
  if (state === "failed") {
    return (
      <span role="alert" className={cn("text-xs text-destructive", className)}>
        {t("failed")}
      </span>
    );
  }
  if (state === "conflict") {
    // The question itself stands under the fields, maybe out of sight.
    const show = () => {
      const question = document.getElementById(CONFLICT);
      question?.scrollIntoView({ block: "center" });
      question?.focus({ preventScroll: true });
    };
    return (
      <Button type="button" variant="link" className={cn("px-0 text-xs text-warning", className)} onClick={show}>
        {t(state)}
      </Button>
    );
  }
  return <span className={cn("text-xs text-muted-foreground", className)}>{t(state)}</span>;
}

/** Somebody saved other words meanwhile: the member decides whose stay. */
export function Elsewhere({ children, onTheirs, onMine }: { children: ReactNode; onTheirs: () => void; onMine: () => void }) {
  const t = useTranslations("newAd.saving");
  return (
    <div id={CONFLICT} role="alert" tabIndex={-1} className="grid max-w-prose justify-items-start gap-2 text-sm">
      <p className="text-warning">{children}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={onTheirs}>
          {t("theirs")}
        </Button>
        <Button type="button" variant="secondary" size="sm" onClick={onMine}>
          {t("mine")}
        </Button>
      </div>
    </div>
  );
}

/** What a run that did not end well has cost, in the words of the month's budget. */
export function RunCost({ run }: { run: RunView }) {
  const t = useTranslations("newAd.saving");
  const format = useFormatter();
  if (!run.settled) return <>{t("counting")}</>;
  return <>{run.costUsd > 0 ? t("charged", { cost: format.number(run.costUsd, { style: "currency", currency: "USD", maximumFractionDigits: 3 }) }) : t("free")}</>;
}

/** Settings most people leave alone, behind their name. */
export function Fold({ title, hint, open, onToggle, children }: { title: string; hint?: ReactNode; open?: boolean; onToggle?: (open: boolean) => void; children: ReactNode }) {
  return (
    <details open={open} onToggle={onToggle && ((e) => onToggle(e.currentTarget.open))} className="group/fold min-w-0 border-t border-border last:border-b">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 py-2 text-sm font-medium hover:bg-accent [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground group-open/fold:rotate-90" />
        <span>{title}</span>
        {hint && <span className="ml-auto min-w-0 truncate pl-3 text-xs font-normal text-muted-foreground">{hint}</span>}
      </summary>
      <div className="grid gap-5 pt-2 pb-6 pl-6 max-sm:pl-0">{children}</div>
    </details>
  );
}

/** A choice that is already made, as one line with what can be done about it; `children` is what "Change" opens. */
export function Line({ label, value, open, onToggle, actions, children }: { label: string; value: ReactNode; open: boolean; onToggle: () => void; actions?: ReactNode; children: ReactNode }) {
  const t = useTranslations("newAd");
  const id = useId();
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="grid min-w-0 flex-1 basis-56 gap-1">
          <p className="text-sm font-medium">{label}</p>
          <p className="text-sm [overflow-wrap:anywhere] text-text-secondary">{value}</p>
        </div>
        <div className="flex gap-2">
          {actions}
          <Button type="button" variant="secondary" size="sm" aria-expanded={open} aria-controls={id} onClick={onToggle}>
            {t(open ? "close" : "change")}
            <span className="sr-only">: {label}</span>
          </Button>
        </div>
      </div>
      <div id={id} hidden={!open} className="grid gap-5 border-l-2 border-border pl-4">
        {children}
      </div>
    </div>
  );
}

const SEVERITY = { info: "info", warning: "warning", block: "danger" } as const;

/** What to look at before the ad goes out: how serious it is, what it is about and what to do. */
export function NoteText({ note }: { note: Note }) {
  const t = useTranslations("newAd");
  return (
    <span className="grid min-w-0 justify-items-start gap-1 text-sm">
      <Badge variant={SEVERITY[note.severity]}>{t(`severity.${note.severity}`)}</Badge>
      <span className="[overflow-wrap:anywhere]">{note.issue}</span>
      {note.fix && <span className="text-xs [overflow-wrap:anywhere] text-text-secondary">{t("fix", { fix: note.fix })}</span>}
    </span>
  );
}

/** Words that stand the same way in the ad whose idea this one takes up. */
export function CopiedNote({ passages, where = "passage" }: { passages: string[]; where?: CopiedPlace["where"] }) {
  const t = useTranslations("newAd.copied");
  const rest = passages.length - 3;
  return (
    <div className="grid min-w-0 justify-items-start gap-1 text-sm">
      <Badge variant="warning">{t("title")}</Badge>
      {passages.slice(0, 3).map((passage) => (
        <p key={passage} className="line-clamp-3 [overflow-wrap:anywhere]">
          {t(where, { passage })}
        </p>
      ))}
      {rest > 0 && <p>{t("more", { count: rest })}</p>}
      <p className="text-xs text-text-secondary">{t("fix")}</p>
    </div>
  );
}

const COPIED_AT = { passage: { step: "text", label: "toText" }, picture: { step: "image", label: "toPicture" }, form: { step: "place&open=form", label: "toForm" } } as const;

/** The way to where such words are corrected. */
export function CopiedFix({ id, where }: { id: string; where: CopiedPlace["where"] }) {
  const t = useTranslations("newAd.copied");
  return (
    <Link href={`/generator/${id}?step=${COPIED_AT[where].step}`} className="w-fit text-sm underline underline-offset-4">
      {t(COPIED_AT[where].label)}
    </Link>
  );
}

/** Why the AI cannot help now and where to change that. */
export function AiNotice({ blocked, id }: { blocked: NonNullable<AiBlock>; id?: string }) {
  const t = useTranslations("newAd");
  return (
    <p id={id} className="max-w-prose text-sm text-warning">
      {blocked.text}{" "}
      <Link href={blocked.href} className={cn("whitespace-nowrap text-foreground underline underline-offset-4")}>
        {t("ai.setUp")}
      </Link>
    </p>
  );
}
