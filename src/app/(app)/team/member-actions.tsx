"use client";

import { Ellipsis } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { useFormStatus } from "react-dom";
import { useErrorText } from "@/lib/error-text";
import { Field } from "@/components/field";
import { CopyField } from "@/components/copy-field";
import { FormMessage } from "@/components/form-message";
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

type Dialog = "temporary" | "reactivate" | "deactivate" | null;

export function MemberActions({ id, name, deactivated, hours }: { id: string; name: string; deactivated: boolean; /** How long a temporary password works. */ hours: number }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [password, setPassword] = useState<string | null>(null);
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const run = (action: () => Promise<{ ok: boolean; error?: string; password?: string }>, close = true) =>
    startTransition(async () => {
      setError(null);
      const result = await action();
      setOwn("");
      if (!result.ok) return setError(errorText(result.error ?? "generic"));
      if (result.password) setPassword(result.password);
      else if (close) setDialog(null);
    });

  const closeDialog = (open: boolean) => {
    if (open || pending) return;
    setDialog(null);
    setPassword(null);
    setOwn("");
    setError(null);
  };
  // The dialog would start at Cancel; here there is something to type first.
  const toOwnField = (event: Event) => {
    event.preventDefault();
    document.getElementById(`own-password-${id}`)?.focus();
  };
  const ownField = <Field id={`own-password-${id}`} type="password" label={t("team.ownPassword")} required maxLength={1024} value={own} onChange={(e) => setOwn(e.target.value)} autoComplete="current-password" />;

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
            <DropdownMenuItem onSelect={() => setDialog("reactivate")}>{t("team.reactivate.action")}</DropdownMenuItem>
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
        <AlertDialogContent onOpenAutoFocus={toOwnField}>
          <form className="contents" onSubmit={(e) => (e.preventDefault(), run(() => setTemporaryPasswordAction(id, own), false))}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("team.temporaryPassword.title", { name })}</AlertDialogTitle>
            <AlertDialogDescription>{password ? t("team.temporaryPassword.result", { name, hours }) : t("team.temporaryPassword.body", { hours })}</AlertDialogDescription>
          </AlertDialogHeader>
          {password && <CopyField value={password} label={t("team.temporaryPassword.title", { name })} />}
          {!password && ownField}
          {error && <FormMessage error={error} />}
          <AlertDialogFooter>
            {password ? (
              <AlertDialogCancel>{t("common.close")}</AlertDialogCancel>
            ) : (
              <>
                <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
                <Button type="submit" pending={pending}>
                  {t("team.temporaryPassword.confirm")}
                </Button>
              </>
            )}
          </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={dialog === "reactivate"} onOpenChange={closeDialog}>
        <AlertDialogContent onOpenAutoFocus={toOwnField}>
          <form className="contents" onSubmit={(e) => (e.preventDefault(), run(() => reactivateMemberAction(id, own)))}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("team.reactivate.title", { name })}</AlertDialogTitle>
              <AlertDialogDescription>{t("team.reactivate.body")}</AlertDialogDescription>
            </AlertDialogHeader>
            {ownField}
            {error && <FormMessage error={error} />}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
              <Button type="submit" pending={pending}>
                {t("team.reactivate.action")}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={dialog === "deactivate"} onOpenChange={closeDialog}>
        <AlertDialogContent onOpenAutoFocus={toOwnField}>
          <form className="contents" onSubmit={(e) => (e.preventDefault(), run(() => deactivateMemberAction(id, own)))}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("team.deactivate.title", { name })}</AlertDialogTitle>
              <AlertDialogDescription>{t("team.deactivate.body")}</AlertDialogDescription>
            </AlertDialogHeader>
            {ownField}
            {error && <FormMessage error={error} />}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
              <Button type="submit" variant="destructive" pending={pending}>
                {t("team.deactivate.confirm")}
              </Button>
            </AlertDialogFooter>
          </form>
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
