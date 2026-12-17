"use client";

import { Ellipsis } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { useErrorText } from "@/lib/error-text";
import { CopyField } from "@/components/copy-field";
import { FormMessage } from "@/components/form-message";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { deactivateMemberAction, reactivateMemberAction, setTemporaryPasswordAction } from "./actions";

type Dialog = "temporary" | "deactivate" | null;

export function MemberActions({ id, name, deactivated }: { id: string; name: string; deactivated: boolean }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [password, setPassword] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const run = (action: () => Promise<{ ok: boolean; error?: string; password?: string }>, close = true) =>
    startTransition(async () => {
      setError(null);
      const result = await action();
      if (!result.ok) return setError(errorText(result.error ?? "generic"));
      if (result.password) setPassword(result.password);
      else if (close) setDialog(null);
    });

  const closeDialog = (open: boolean) => {
    if (open) return;
    setDialog(null);
    setPassword(null);
    setError(null);
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="rounded-full" aria-label={t("team.members.actionsFor", { name })}>
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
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
      {error && !dialog && <FormMessage error={error} className="mt-1 text-xs" />}

      <AlertDialog open={dialog === "temporary"} onOpenChange={closeDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("team.temporaryPassword.title", { name })}</AlertDialogTitle>
            <AlertDialogDescription>
              {password ? t("team.temporaryPassword.result", { name }) : t("team.temporaryPassword.body")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {password && <CopyField value={password} label={t("team.temporaryPassword.title", { name })} />}
          {error && <FormMessage error={error} />}
          <AlertDialogFooter>
            {password ? (
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            ) : (
              <>
                <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
                <AlertDialogAction
                  disabled={pending}
                  onClick={(event) => {
                    event.preventDefault();
                    run(() => setTemporaryPasswordAction(id), false);
                  }}
                >
                  {t("team.temporaryPassword.confirm")}
                </AlertDialogAction>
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
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={(event) => {
                event.preventDefault();
                run(() => deactivateMemberAction(id));
              }}
            >
              {t("team.deactivate.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
