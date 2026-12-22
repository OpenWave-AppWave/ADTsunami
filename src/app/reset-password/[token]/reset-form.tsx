"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useErrorText } from "@/lib/error-text";
import { type FormEvent, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { resetPasswordAction } from "./actions";

export function ResetForm({ token, email }: { token: string; email: string }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password"));
    setPending(true);
    setError(null);
    const result = await resetPasswordAction(token, password, String(form.get("repeat")));
    if (!result.ok) {
      setPending(false);
      setError(errorText(result.error));
      return;
    }
    await authClient.signIn.email({ email: result.email, password });
    router.replace("/");
    router.refresh();
  }

  return (
    <form method="post" onSubmit={onSubmit} className="grid gap-4">
      <Field fieldSize="lg" id="email" type="email" value={email} readOnly autoComplete="username" label={t("common.email")} />
      <Field fieldSize="lg"
        id="password"
        name="password"
        type="password" reveal
        autoComplete="new-password"
        required
        minLength={12}
        maxLength={128}
        label={t("passwordReset.newPassword")}
        help={t("invite.passwordHelp")}
      />
      <Field fieldSize="lg" id="repeat" name="repeat" type="password" reveal autoComplete="new-password" required minLength={12} maxLength={128} label={t("passwordReset.repeat")} />
      {error && <FormMessage error={error} />}
      <Button size="lg" pending={pending} pendingLabel={t("passwordReset.saving")} type="submit">
        {t("passwordReset.save")}
      </Button>
    </form>
  );
}
