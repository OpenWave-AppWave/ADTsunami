"use client";

import { useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { requestResetAction } from "./actions";

export function ForgotForm() {
  const t = useTranslations();
  const errorText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    const result = await requestResetAction(String(new FormData(event.currentTarget).get("email")));
    setPending(false);
    if (result.ok) setSent(true);
    else setError(errorText(result.error));
  }

  if (sent) {
    return (
      <div className="grid gap-4">
        <FormMessage success={t("passwordReset.sent")} className="text-foreground" />
        <Link href="/sign-in" className="justify-self-start text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
          {t("passwordReset.toSignIn")}
        </Link>
      </div>
    );
  }
  return (
    <form method="post" onSubmit={onSubmit} className="grid gap-4">
      <Field fieldSize="lg" id="email" name="email" type="email" autoComplete="username" required maxLength={254} label={t("common.email")} />
      {error && <FormMessage error={error} />}
      <Button size="lg" pending={pending} pendingLabel={t("passwordReset.sending")} type="submit">
        {t("passwordReset.send")}
      </Button>
      <Link href="/sign-in" className="justify-self-start text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
        {t("passwordReset.toSignIn")}
      </Link>
    </form>
  );
}
