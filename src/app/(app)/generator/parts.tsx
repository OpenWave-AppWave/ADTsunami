"use client";

import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useId, useRef, useTransition } from "react";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import type { CopyPackage } from "@/lib/ad-generator/schema";

export type Note = CopyPackage["ads"][number]["compliance"][number];
export type AiBlock = { text: string; href: string } | null;

// The first page of a visit keeps the browser's own focus; every step opened after it starts at its question.
let visited = false;

/** The step's question; it takes the focus when the member comes from another step. */
export function StepTitle({ children }: { children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (visited) title.current?.focus();
    visited = true;
  }, []);
  return (
    <h1 ref={title} tabIndex={-1} className="w-fit text-2xl font-medium outline-none">
      {children}
    </h1>
  );
}

/** Opens another step; the first value is true until it is on screen, so that the button that opened it stays busy. */
export function useGo(): [boolean, (href: string) => void] {
  const router = useRouter();
  const [going, start] = useTransition();
  return [going, useCallback((href: string) => start(() => router.push(href)), [router])];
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

/** Settings most people leave alone, behind their name. */
export function Fold({ title, hint, open, children }: { title: string; hint?: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group/fold min-w-0 border-t border-border last:border-b">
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
