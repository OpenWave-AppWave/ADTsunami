"use client";

import { cn } from "cn";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { hitClass } from "@/components/ui/control";
import { authClient } from "@/lib/auth-client";
import { forgetUnsavedAds } from "@/lib/unsaved-ad";

export function SignInForm({ next, canReset }: { next: string; canReset: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // Also a session that ended by itself leaves nothing for whoever signs in next.
  useEffect(() => forgetUnsavedAds(), []);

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
      // An assistant's sign-in goes on outside the pages of the app.
      if (next.startsWith("/api/")) return window.location.assign(next);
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
    <form method="post" onSubmit={onSubmit} className="grid gap-4">
      <Field fieldSize="lg" id="email" name="email" type="email" autoComplete="username" required maxLength={254} label={t("common.email")} />
      <Field fieldSize="lg" id="password" name="password" type="password" reveal autoComplete="current-password" required maxLength={128} label={t("common.password")}
        aside={
          canReset && (
            <Link href="/forgot-password" className={cn(hitClass, "text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline")}>
              {t("signIn.forgot")}
            </Link>
          )
        }
      />
      {error && <FormMessage error={error} />}
      <Button size="lg" pending={pending} pendingLabel={t("signIn.submitting")} type="submit">
        {t("signIn.submit")}
      </Button>
    </form>
  );
}
