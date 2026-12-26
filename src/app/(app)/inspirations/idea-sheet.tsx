"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { FormMessage } from "@/components/form-message";
import { TideProgress } from "@/components/tide-progress";
import { Button, buttonVariants } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { LibraryAd, LibraryIdea } from "@/lib/ad-library-rows";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";

/** What only the settings can change: trying again would end the same. */
const IN_SETTINGS = ["ai_not_configured", "runware_not_configured", "openrouter_not_configured", "runware_key_refused", "openrouter_key_refused", "budget_reached"];
const PARTS = ["hook", "promise", "proof", "call", "form"] as const;

/** An ad's idea in our words, and the way to an own ad from it. Opening it for an ad nobody asked about yet asks the AI. */
export function IdeaSheet({ ad, onIdea, onClose, opener }: { ad: LibraryAd; onIdea: (idea: LibraryIdea) => void; onClose: () => void; opener: RefObject<HTMLButtonElement | null> }) {
  const t = useTranslations("inspirations.idea");
  const errorText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const [reading, start] = useLongTask();
  const asked = useRef(false);
  const { id, idea } = ad;
  const told = useRef(onIdea);
  useEffect(() => {
    told.current = onIdea;
  });
  const ask = useCallback(
    () =>
      start(async () => {
        setError(null);
        const result = await runLong("takeApart", id);
        if (result.ok && result.ad.idea) told.current(result.ad.idea);
        else setError(result.ok ? "ai_invalid" : result.error);
      }),
    [id, start],
  );
  useEffect(() => {
    if (idea || asked.current) return;
    asked.current = true;
    ask();
  }, [idea, ask]);
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="w-full gap-0 overflow-y-auto sm:max-w-md"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener.current?.focus();
        }}
      >
        <SheetHeader className="pr-12">
          <SheetTitle>{t("title")}</SheetTitle>
          <SheetDescription className="[overflow-wrap:anywhere]">{t("of", { name: ad.pageName })}</SheetDescription>
        </SheetHeader>
        <div className="grid gap-6 p-4 pt-2">
          <TideProgress active={reading} label={t("working")} expect={t("expect")} />
          {error && !reading && (
            <div className="grid justify-items-start gap-3">
              <FormMessage error={errorText(error)} />
              {IN_SETTINGS.includes(error) ? (
                <Link href="/integrations#runware" className={buttonVariants()}>
                  {t("toSettings")}
                </Link>
              ) : (
                <Button type="button" variant="secondary" onClick={ask}>
                  {t("retry")}
                </Button>
              )}
            </div>
          )}
          {idea && (
            <>
              <section aria-labelledby="idea-take-over" className="grid gap-1.5">
                <h3 id="idea-take-over" className="text-base font-medium">
                  {t("takeOver")}
                </h3>
                <p className="text-sm [overflow-wrap:anywhere] whitespace-pre-line">{idea.takeOver}</p>
              </section>
              <dl className="grid gap-4">
                {PARTS.map((part) => (
                  <div key={part} className="grid gap-1">
                    <dt className="text-xs text-muted-foreground">{t(`parts.${part}`)}</dt>
                    <dd className={idea[part] ? "text-sm [overflow-wrap:anywhere]" : "text-sm text-text-secondary"}>{idea[part] || t("missing")}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </div>
        {idea && (
          <SheetFooter className="sticky bottom-0 border-t border-border bg-popover">
            <Link href={`/generator/new?inspiration=${id}`} className={buttonVariants({ size: "lg" })}>
              {t("own")}
            </Link>
            <p className="text-xs text-text-secondary">{t("ownHelp")}</p>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
