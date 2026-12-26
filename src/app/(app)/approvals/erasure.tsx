"use client";

import { useTranslations } from "next-intl";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { answered } from "@/lib/answered";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { decideErasureAction } from "./actions";

/** "Erase here too" (asked once more, it cannot be undone) or "Keep". */
export function ErasureDecision({ id, name }: { id: string; name: string }) {
  const t = useTranslations("approvals.erasure");
  const errorText = useErrorText("approvals");
  const toast = useToast();
  const [keeping, startKeeping] = useLongTask();
  const decide = async (erase: boolean) => {
    const result = await answered(decideErasureAction(id, erase));
    toast(result.ok ? { title: t(erase ? "erased" : "kept") } : { title: errorText(result.error), variant: "error" });
  };
  return (
    <div className="flex flex-wrap gap-2">
      <ConfirmRemove label={t("erase")} ariaLabel={t("eraseNamed", { name })} title={t("confirmTitle", { name })} body={t("confirmBody")} confirm={t("erase")} disabled={keeping} onConfirm={() => decide(true)} />
      <Button type="button" variant="secondary" pending={keeping} aria-label={t("keepNamed", { name })} onClick={() => startKeeping(() => decide(false))}>
        {t("keep")}
      </Button>
    </div>
  );
}
