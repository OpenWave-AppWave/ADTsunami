"use client";

import { ChevronRight, ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/field";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { followPageAction } from "../actions";

const STEPS = ["one", "two", "three"] as const;

/** Follows a company by a pasted link of the Ad Library; its page opens next and says what happens now. */
export function FollowForm() {
  const t = useTranslations("inspirations.competitors");
  const errorText = useErrorText();
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        const link = String(new FormData(e.currentTarget).get("link"));
        start(async () => {
          setError(undefined);
          const result = await followPageAction(link);
          if (result.ok) router.push(`/inspirations/competitors/${result.pageId}`);
          else setError(errorText(result.error === "invalid" ? "library_page_link" : result.error));
        });
      }}
    >
      <Field id="library-link" name="link" label={t("link")} help={t("help")} placeholder={t("placeholder")} error={error} required maxLength={2000} autoComplete="off" />
      <Button type="submit" pending={pending} className="justify-self-start">
        {t("add")}
      </Button>
      <details className="group/where text-sm">
        <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-2 pr-2 font-medium hover:bg-accent [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground group-open/where:rotate-90" />
          {t("where")}
        </summary>
        <ol className="mt-2 grid list-decimal gap-1.5 pl-5 text-text-secondary">
          {STEPS.map((step) => (
            <li key={step}>{t(`whereSteps.${step}`)}</li>
          ))}
        </ol>
        <a href="https://www.facebook.com/ads/library/" target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1.5 underline decoration-text-decor underline-offset-4 hover:decoration-current">
          {t("openLibrary")}
          <ExternalLink aria-hidden className="size-4" />
        </a>
      </details>
    </form>
  );
}
