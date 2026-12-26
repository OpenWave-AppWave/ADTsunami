"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import type { LibraryError } from "@/lib/ad-library";
import { useErrorText } from "@/lib/error-text";

const DAY = 86_400_000;

/** Why Meta's library gave nothing, what to do about it and when it goes on. `error` may also be a code of the browser's request. */
export function LibraryProblem({ error, until, onRetry, pending = false }: { error: string; until: string | null; onRetry?: () => void; pending?: boolean }) {
  const t = useTranslations("inspirations.problems");
  const errorText = useErrorText();
  const format = useFormatter();
  const now = useNow();
  const known = t.has(`${error}.title`) ? (error as Exclude<LibraryError, "library_words">) : null;
  const again = until ? new Date(until) : null;
  const toSettings = known === "library_no_key" || known === "library_key_refused" ? known : null;
  return (
    <div role="alert" className="surface-panel grid max-w-[40rem] justify-items-start gap-1 p-5">
      <p className="text-base font-medium">{known ? t(`${known}.title`) : errorText(error)}</p>
      {known && <p className="text-sm text-text-secondary">{t(`${known}.body`)}</p>}
      {again && (
        <p className="text-sm tabular-nums">
          {t("again", { when: format.dateTime(again, again.getTime() - now.getTime() < DAY / 2 ? { timeStyle: "short" } : { dateStyle: "medium", timeStyle: "short" }) })}
        </p>
      )}
      {toSettings ? (
        <Link href="/integrations#zernio" className={buttonVariants({ className: "mt-3" })}>
          {t(`${toSettings}.action`)}
        </Link>
      ) : (
        // Before that time every try would end the same.
        onRetry &&
        !again && (
          <Button type="button" variant="secondary" className="mt-3" pending={pending} onClick={onRetry}>
            {t("retry")}
          </Button>
        )
      )}
    </div>
  );
}
