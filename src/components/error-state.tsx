"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

/**
 * Error (STATE-MAPS.md): the page failed to load. Says it in one line, offers the retry the route's error boundary gives
 * (`reset`), and shows the digest so a report can name it. The shell around it stays, so navigation still works. Used
 * by each app's `error.tsx`: `export default function Error({ error, reset }) { return <ErrorState digest={error.digest} retry={reset} /> }`.
 */
export function ErrorState({ digest, retry, title, description }: { digest?: string; retry?: () => void; title?: string; description?: string }) {
  const t = useTranslations("error");
  return (
    <section role="alert" className="grid max-w-xl content-start justify-items-start gap-1 py-2">
      <h2 className="text-sm font-medium">{title ?? t("title")}</h2>
      <p className="text-sm text-text-secondary">{description ?? t("description")}</p>
      {digest && (
        <p className="text-xs text-muted-foreground">
          {t("code")} <code className="font-mono select-all">{digest}</code>
        </p>
      )}
      {retry && (
        <Button variant="outline" className="mt-3" onClick={retry}>
          {t("retry")}
        </Button>
      )}
    </section>
  );
}
