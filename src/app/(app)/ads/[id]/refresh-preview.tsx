"use client";

import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";

import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useErrorText } from "../../integrations/meta-form";

/** "Refresh preview": reads the ad's creative from Meta now (10 per minute per member). */
export function RefreshPreview({ adId }: { adId: string }) {
  const t = useTranslations("ads.page");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [pending, startTransition] = useLongTask();
  return (
    <Button
      type="button"
      variant="secondary"
      pending={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await runLong("refreshAdPreview", adId);
          if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
          toast({ title: t("refreshed") });
          router.refresh();
        })
      }
    >
      {!pending && <RefreshCw aria-hidden />}
      {t("refresh")}
    </Button>
  );
}
