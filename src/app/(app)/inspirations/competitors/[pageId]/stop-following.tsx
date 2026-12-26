"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { unfollowPageAction } from "../../actions";
import { answered } from "../../browser";
import { cameFromStopping } from "../followed-title";

export function StopFollowing({ id, name }: { id: string; name: string }) {
  const t = useTranslations("inspirations.page");
  const common = useTranslations("common");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useLongTask();
  const stop = () =>
    start(async () => {
      const result = await answered(unfollowPageAction(id));
      toast(result.ok ? { title: t("stopped", { name }) } : { title: errorText(result.error), variant: "error" });
      setOpen(false);
      if (!result.ok) return;
      cameFromStopping();
      router.push("/inspirations/competitors");
    });
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="destructive-ghost">
          {t("stop")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("stopTitle", { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t("stopBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{common("cancel")}</AlertDialogCancel>
          <Button type="button" variant="destructive" pending={pending} onClick={stop}>
            {t("stop")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
