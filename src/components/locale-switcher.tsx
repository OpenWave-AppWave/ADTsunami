"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useId, useTransition } from "react";
import { setLocaleAction } from "@/app/actions";
import { LOCALES } from "@/lib/locale";
import { Select } from "@/components/ui/select";

/** `quiet` on the door screens: language is chosen once, so it should not weigh as much as a form field. */
export function LocaleSwitcher({ withLabel = false, quiet = false }: { withLabel?: boolean; quiet?: boolean }) {
  const t = useTranslations("language");
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className={withLabel ? "text-sm font-medium" : "sr-only"}>
        {t("label")}
      </label>
      <Select
        id={id}
        value={locale}
        disabled={pending}
        variant={quiet ? "quiet" : "field"}
        className={quiet ? undefined : "w-auto min-w-28"}
        onValueChange={(next) => {
          startTransition(async () => {
            await setLocaleAction(next);
            router.refresh();
          });
        }}
        options={LOCALES.map((value) => ({ value, label: t(value) }))}
      />
    </div>
  );
}
