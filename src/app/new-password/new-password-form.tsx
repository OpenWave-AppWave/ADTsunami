"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { useErrorText } from "@/lib/error-text";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { setNewPasswordAction } from "./actions";

export function NewPasswordForm() {
  const t = useTranslations();
  const errorText = useErrorText();
  const [state, action, pending] = useActionState(setNewPasswordAction, {});
  return (
    <form action={action} className="grid gap-4">
      <Field fieldSize="lg" id="password" name="password" type="password" reveal autoComplete="new-password" required minLength={12} maxLength={128} label={t("account.newPassword")} help={t("invite.passwordHelp")} />
      <Field fieldSize="lg" id="repeat" name="repeat" type="password" reveal autoComplete="new-password" required maxLength={128} label={t("account.repeatPassword")} />
      {state.error && <FormMessage error={errorText(state.error)} />}
      <Button size="lg" pending={pending} pendingLabel={t("common.saving")} type="submit">
        {t("newPassword.submit")}
      </Button>
    </form>
  );
}
