"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { useGo } from "@/app/(app)/generator/parts";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { oneAdLink } from "@/lib/new-ad-link";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";

/** "Add another": the ad just made goes on as the next one of its ad set, with its texts, picture and settings. */
export function NextAd({ id, publish, adsetId }: { id: string; /** The one this page shows: an older one changes nothing in a draft that has gone on. */ publish: string; adsetId: string }) {
  const t = useTranslations("oneAd.result");
  const errorText = useErrorText("oneAd");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useLongTask();
  const [going, go] = useGo();
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        pending={pending || going}
        onClick={() =>
          start(async () => {
            const result = await runLong("nextOneAd", id, publish);
            if (!result.ok) return setError(errorText(result.error));
            go(oneAdLink(adsetId, result.ad.id));
          })
        }
      >
        {t("another")}
      </Button>
      <FormMessage error={error} />
    </>
  );
}
