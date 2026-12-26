"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { answered } from "@/lib/answered";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { decideAction } from "./actions";

/** Approve (at the lead's version on the screen) and Reject, or only Dismiss for a proposal that can no longer be applied. */
export function Decision({ id, what, lead, version }: { id: string; what: string; lead: string; version: number | null }) {
  const t = useTranslations("approvals");
  const errorText = useErrorText("approvals");
  const toast = useToast();
  const [pending, start] = useLongTask();
  const blocked = version === null;
  const [chosen, setChosen] = useState<boolean>();
  const decide = (approve: boolean) => {
    if (pending) return;
    setChosen(approve);
    start(async () => {
      const result = await answered(decideAction(id, approve ? version : null));
      toast(result.ok ? { title: t(approve ? "approved" : blocked ? "dismissed" : "rejected") } : { title: errorText(result.error), variant: "error" });
    });
  };
  return (
    <div className="flex flex-wrap gap-2">
      {!blocked && (
        <Button size="sm" pending={pending && chosen === true} aria-label={t("approveNamed", { what, lead })} onClick={() => decide(true)}>
          {t("approve")}
        </Button>
      )}
      <Button size="sm" variant="secondary" pending={pending && chosen === false} aria-label={t(blocked ? "dismissNamed" : "rejectNamed", { what, lead })} onClick={() => decide(false)}>
        {t(blocked ? "dismiss" : "reject")}
      </Button>
    </div>
  );
}
