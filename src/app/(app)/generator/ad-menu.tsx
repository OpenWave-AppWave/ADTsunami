"use client";

import { Ellipsis } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { deleteBriefAction, duplicateBriefAction } from "./actions";

/** What can be done with an ad in the list: the same offer once more, or away with its texts and pictures (what it made in Meta stays). */
export function AdMenu({ id, name, copies }: { id: string; name: string; /** Its offer can start another ad: one filled on one screen has "Add another" instead. */ copies: boolean }) {
  const t = useTranslations("newAd.menu");
  const common = useTranslations("common");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const trigger = useRef<HTMLButtonElement>(null);
  // The dialog opens once the menu is gone, so the two never fight over the focus.
  const asked = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const [pending, start] = useLongTask();

  const duplicate = () =>
    start(async () => {
      const result = await duplicateBriefAction(id);
      if (result.ok) router.push(`/generator/${result.id}?step=offer`);
      else toast({ title: errorText(result.error), variant: "error" });
    });
  const remove = () =>
    start(async () => {
      const result = await deleteBriefAction(id);
      toast(result.ok ? { title: t("deleted", { name }) } : { title: errorText(result.error), variant: "error" });
      setDeleting(false);
    });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} type="button" variant="ghost" size="icon-sm" pending={pending && !deleting} aria-label={t("label", { name })}>
            <Ellipsis aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(e) => {
            if (!asked.current) return;
            asked.current = false;
            e.preventDefault();
            setDeleting(true);
          }}
        >
          {copies && <DropdownMenuItem onSelect={duplicate}>{t("duplicate")}</DropdownMenuItem>}
          <DropdownMenuItem variant="destructive" onSelect={() => void (asked.current = true)}>
            {t("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={deleting} onOpenChange={(open) => !open && !pending && setDeleting(false)}>
        <AlertDialogContent
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            (trigger.current?.isConnected ? trigger.current : document.getElementById("main"))?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("deleteTitle", { name })}</AlertDialogTitle>
            <AlertDialogDescription>{t("deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{common("cancel")}</AlertDialogCancel>
            <Button type="button" variant="destructive" pending={pending} onClick={remove}>
              {t("delete")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
