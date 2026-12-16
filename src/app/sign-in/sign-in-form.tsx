"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

export function SignInForm({ next, canReset }: { next: string; canReset: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    let retryAfter: string | null = null;
    // Through the HTTP endpoint, not a Server Action: only HTTP requests are rate limited.
    const { error } = await authClient.signIn.email(
      { email: String(form.get("email")).trim().toLowerCase(), password: String(form.get("password")) },
      { onError: (context) => void (retryAfter = context.response.headers.get("X-Retry-After")) },
    );
    if (!error) {
      router.replace(next);
      router.refresh();
      return;
    }
    setPending(false);
    if (error.status === 429) setError(t("signIn.tooMany", { seconds: retryAfter ?? "10" }));
    else if (error.status && error.status < 500) setError(t("signIn.invalid"));
    else setError(t("errors.generic"));
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4">
      <Field id="email" name="email" type="email" autoComplete="username" required maxLength={254} label={t("common.email")} />
      <Field id="password" name="password" type="password" autoComplete="current-password" required maxLength={128} label={t("common.password")} />
      {error && <FormMessage error={error} />}
      <Button pending={pending} type="submit">
        {pending ? t("signIn.submitting") : t("signIn.submit")}
      </Button>
      {canReset && (
        <Link href="/forgot-password" className="justify-self-center text-sm text-text-secondary underline-offset-2 hover:underline">
          {t("signIn.forgot")}
        </Link>
      )}
    </form>
  );
}
