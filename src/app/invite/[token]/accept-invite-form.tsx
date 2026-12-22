"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useErrorText } from "@/lib/error-text";
import { type FormEvent, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { acceptInviteAction } from "./actions";

export function AcceptInviteForm({ token, email }: { token: string; email: string }) {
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
    const result = await acceptInviteAction(token, String(form.get("name")), password);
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
      <Field fieldSize="lg" id="email" type="email" value={email} readOnly label={t("common.email")} />
      <Field fieldSize="lg" id="name" name="name" autoComplete="name" required maxLength={100} label={t("common.name")} />
      <Field fieldSize="lg"
        id="password"
        name="password"
        type="password" reveal
        autoComplete="new-password"
        required
        minLength={12}
        maxLength={128}
        label={t("common.password")}
        help={t("invite.passwordHelp")}
      />
      {error && <FormMessage error={error} />}
      <Button size="lg" pending={pending} pendingLabel={t("invite.submitting")} type="submit">
        {t("invite.submit")}
      </Button>
    </form>
  );
}
