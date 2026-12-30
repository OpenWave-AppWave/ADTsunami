"use client";

import { useFormatter, useTranslations } from "next-intl";

/** What an AI assistant reads, what is hidden from it and what may get through all the same: the same words wherever one is allowed. */
export function AssistantReads({ id }: { id?: string }) {
  const t = useTranslations("assistantReads");
  return (
    <div id={id} className="grid max-w-prose gap-2 text-sm text-text-secondary">
      <p>{t("reads")}</p>
      <p>{t("hides")}</p>
      <p>{t("gaps")}</p>
    </div>
  );
}

/** Beside a connected assistant or its key: that it was allowed for less than it reads now, and how much it read lately. */
export function AssistantLately({ of, widenedAt, conversationsRead }: { of: "signIn" | "key"; widenedAt: Date | null; conversationsRead: number }) {
  const t = useTranslations("assistantReads");
  const format = useFormatter();
  return (
    <>
      {conversationsRead > 0 && <p className="text-xs text-muted-foreground tabular-nums">{t("lately", { count: conversationsRead })}</p>}
      {widenedAt && <p className="max-w-prose text-warning">{t(of === "key" ? "widenedKey" : "widened", { date: format.dateTime(widenedAt, { dateStyle: "medium" }) })}</p>}
    </>
  );
}
