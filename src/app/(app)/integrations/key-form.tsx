"use client";

import { useFormatter, useTranslations } from "next-intl";
import { type ComponentProps, type ReactNode, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import type { Replaceable } from "@/components/replaceable";
import { Button } from "@/components/ui/button";
import { useLongTask } from "@/lib/use-long-task";

/** What `Replaceable` hands to its form. */
export type ReplaceableForm = Parameters<ComponentProps<typeof Replaceable>["children"]>[0];

/** Why a saved service does not work, in sight before anything is opened. */
export function Unreadable({ children }: { children: ReactNode }) {
  return <p className="bg-warning/10 px-3 py-2 text-sm text-warning">{children}</p>;
}

/** Who saved a key and when, and whether it can still be read. */
export function KeyFacts({ saved }: { saved: { updatedAt: Date; updatedBy: string | null; readable: boolean } }) {
  const t = useTranslations("integrations");
  const format = useFormatter();
  return (
    <div className="grid gap-3">
      <p className="text-xs text-muted-foreground">{t("changed", { name: saved.updatedBy ?? t("system"), date: format.dateTime(saved.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>
      {!saved.readable && <Unreadable>{t("keyUnreadable")}</Unreadable>}
    </div>
  );
}

/** A provider's API key and the member's own password. `save` gives the error to show, or nothing once the key is stored. */
export function KeyForm({
  id,
  label,
  help,
  submit,
  save,
  cancel,
}: {
  id: string;
  label: string;
  help: string;
  submit: string;
  save: (key: string, ownPassword: string) => Promise<string | undefined>;
  cancel: ReplaceableForm["cancel"];
}) {
  const [key, setKey] = useState("");
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  return (
    <form
      className="grid max-w-3xl gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(undefined);
          const problem = await save(key, own);
          setOwn("");
          setError(problem);
        });
      }}
    >
      <div className="grid items-start gap-4 @2xl/main:grid-cols-2">
        <Field id={`${id}-key`} type="password" label={label} help={help} required maxLength={500} value={key} onChange={(e) => setKey(e.target.value)} autoComplete="new-password" />
        <OwnPasswordField id={`${id}-own-password`} value={own} onChange={setOwn} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" pending={pending}>
          {submit}
        </Button>
        {cancel(pending)}
      </div>
      <FormMessage error={error} />
    </form>
  );
}
