"use client";

import { useTranslations } from "next-intl";
import { Field } from "@/components/field";

/** The member's own password, for what a session alone must not do (`withOwnPassword`). Cleared after every try. */
export function OwnPasswordField({ id, value, onChange, required = true }: { id: string; value: string; onChange: (value: string) => void; required?: boolean }) {
  const t = useTranslations("team");
  return <Field id={id} type="password" label={t("ownPassword")} required={required} maxLength={1024} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="current-password" />;
}
