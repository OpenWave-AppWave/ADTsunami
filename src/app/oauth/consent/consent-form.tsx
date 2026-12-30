"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { AssistantReads } from "@/components/assistant-reads";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";

/** `stay`: the assistant asked to stay signed in. */
export function ConsentForm({ stay }: { stay: boolean }) {
  const t = useTranslations("oauth");
  const reads = useTranslations("assistantReads");
  const [sending, setSending] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string>();

  async function answer(accept: boolean) {
    setSending(accept ? "allow" : "deny");
    setError(undefined);
    const body = JSON.stringify({ accept, ...(accept ? { scope: stay ? "mcp offline_access" : "mcp" } : {}), oauth_query: window.location.search.slice(1) });
    // The page's policy lets no form lead elsewhere, so the way back is taken from the answer.
    const response = await fetch("/api/auth/oauth2/consent", { method: "POST", headers: { "Content-Type": "application/json" }, body }).catch(() => null);
    const url = response?.ok ? ((await response.json().catch(() => null)) as { url?: string } | null)?.url : null;
    if (url) return window.location.assign(url);
    setSending(null);
    setError(t(response && response.status < 500 && response.status !== 429 ? "expired" : "tryAgain"));
  }

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void answer(true);
      }}
    >
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t("access")}</legend>
        <div className="grid">
          <label className="flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11">
            <Checkbox checked disabled readOnly aria-describedby="oauth-read" />
            {reads("label")}
          </label>
          <div className="pl-6">
            <AssistantReads id="oauth-read" />
          </div>
        </div>
      </fieldset>
      <p className="text-sm text-text-secondary">{t(stay ? "until" : "untilHour")}</p>
      <FormMessage error={error} />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" size="lg" pending={sending === "allow"} disabled={sending !== null}>
          {t("allow")}
        </Button>
        <Button type="button" size="lg" variant="secondary" pending={sending === "deny"} disabled={sending !== null} onClick={() => void answer(false)}>
          {t("deny")}
        </Button>
      </div>
    </form>
  );
}
