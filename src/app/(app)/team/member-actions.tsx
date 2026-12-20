"use client";

import { Ellipsis } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { useFormStatus } from "react-dom";
import { useErrorText } from "@/lib/error-text";
import { CopyField } from "@/components/copy-field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { deactivateMemberAction, reactivateMemberAction, setTemporaryPasswordAction } from "./actions";

type Dialog = "temporary" | "deactivate" | null;

export function MemberActions({ id, name, deactivated }: { id: string; name: string; deactivated: boolean }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [password, setPassword] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // In a dialog the error stays in it, beside the action that failed; from the menu (reactivate) it is a toast.
  const run = (action: () => Promise<{ ok: boolean; error?: string; password?: string }>, close = true) =>
    startTransition(async () => {
      setError(null);
      const result = await action();
      if (!result.ok) {
        const text = errorText(result.error ?? "generic");
        return dialog ? setError(text) : toast({ title: text, variant: "error" });
      }
      if (result.password) setPassword(result.password);
      else if (close) setDialog(null);
    });

  const closeDialog = (open: boolean) => {
    if (open || pending) return;
    setDialog(null);
    setPassword(null);
    setError(null);
  };

  return (
    <>
      <DropdownMenu>
        <Tooltip>
          {/* Focus that returns here after the menu or a dialog closes is not a request for the hint: only hover or keyboard focus opens it. */}
          <TooltipTrigger asChild onFocus={(e) => !e.currentTarget.matches(":focus-visible") && e.preventDefault()}>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t("team.members.actionsFor", { name })}>
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{t("team.members.actions")}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end">
          {deactivated ? (
            <DropdownMenuItem onSelect={() => run(() => reactivateMemberAction(id))}>{t("team.reactivate.action")}</DropdownMenuItem>
          ) : (
            <>
              <DropdownMenuItem onSelect={() => setDialog("temporary")}>{t("team.temporaryPassword.action")}</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => setDialog("deactivate")}>
                {t("team.deactivate.action")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={dialog === "temporary"} onOpenChange={closeDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("team.temporaryPassword.title", { name })}</AlertDialogTitle>
            <AlertDialogDescription>{password ? t("team.temporaryPassword.result", { name }) : t("team.temporaryPassword.body")}</AlertDialogDescription>
          </AlertDialogHeader>
          {password && <CopyField value={password} label={t("team.temporaryPassword.title", { name })} />}
          {error && <FormMessage error={error} />}
          <AlertDialogFooter>
            {password ? (
              <AlertDialogCancel>{t("common.close")}</AlertDialogCancel>
            ) : (
              <>
                <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
                <Button type="button" pending={pending} onClick={() => run(() => setTemporaryPasswordAction(id), false)}>
                  {t("team.temporaryPassword.confirm")}
                </Button>
              </>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={dialog === "deactivate"} onOpenChange={closeDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("team.deactivate.title", { name })}</AlertDialogTitle>
            <AlertDialogDescription>{t("team.deactivate.body")}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <FormMessage error={error} />}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
            <Button type="button" variant="destructive" pending={pending} onClick={() => run(() => deactivateMemberAction(id))}>
              {t("team.deactivate.confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The revoke button of an open invite's row: a plain form post, with its progress shown while the page revalidates. */
export function RevokeInviteButton({ label, ariaLabel }: { label: string; ariaLabel: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="destructive-ghost" size="sm" pending={pending} aria-label={ariaLabel}>
      {label}
    </Button>
  );
}
