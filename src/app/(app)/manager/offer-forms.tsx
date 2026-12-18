"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useErrorText } from "@/lib/error-text";
import { OFFER_FIELDS, type OfferInput } from "@/lib/manager/offer-rules";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { saveOfferAction } from "./actions";

const EMPTY: OfferInput = { language: "pl", ...Object.fromEntries(OFFER_FIELDS.map((f) => [f.key, ""])), offer: "" };

/** The offer of one scope (an account, or the team's default with null): every save is a new row, the latest wins. */
export function OfferForm({ accountId, initial }: { accountId: string | null; initial: OfferInput | null }) {
  const t = useTranslations("manager.offer");
  const tg = useTranslations("generator");
  const errorText = useErrorText("manager.offer");
  const router = useRouter();
  const [values, setValues] = useState<OfferInput>({ ...EMPTY, ...initial });
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, start] = useLongTask();
  const set = (key: keyof OfferInput) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });
  return (
    <form
      aria-label={t("formLabel")}
      className="@container grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setMessage({});
          const result = await saveOfferAction(accountId, values);
          if (!result.ok) return setMessage({ error: errorText(result.error) });
          setMessage({ success: t("saved") });
          router.refresh();
        });
      }}
    >
      <div className="grid max-w-xs gap-1.5">
        <Label htmlFor="offer-language">{tg("fields.language")}</Label>
        <NativeSelect id="offer-language" value={values.language} onChange={set("language")}>
          <option value="pl">{tg("languages.pl")}</option>
          <option value="en">{tg("languages.en")}</option>
        </NativeSelect>
      </div>
      <div className="grid gap-4 @2xl:grid-cols-2">
        {OFFER_FIELDS.map((f) => {
          const props = {
            id: `offer-${f.key}`,
            label: f.key === "price" ? t("fields.price") : tg(`fields.${f.key}`),
            help: f.key === "price" ? t("help.price") : tg(`help.${f.key}`),
            maxLength: f.max,
            required: f.key === "offer",
            minLength: f.key === "offer" ? 3 : undefined,
            value: values[f.key] ?? "",
            onChange: set(f.key),
          };
          return "long" in f ? <Textarea key={f.key} rows={3} {...props} /> : <Field key={f.key} {...props} />;
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" pending={pending}>
          {t("save")}
        </Button>
        <FormMessage error={message.error} success={message.success} />
      </div>
    </form>
  );
}

/** "Oceń ofertę": the AI's scorecard of the saved offer (up to a minute, through `runLong`). */
export function AuditButton({ offerId, label }: { offerId: string; label: string }) {
  const t = useTranslations("manager.offer.audit");
  const errorText = useErrorText("manager.offer");
  const toast = useToast();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useLongTask();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        pending={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const result = await runLong("auditOffer", offerId);
            if (!result.ok) return setError(errorText(result.error));
            toast({ title: t("done") });
            router.refresh();
          })
        }
      >
        {label}
      </Button>
      {pending && (
        <p role="status" className="text-sm text-text-secondary">
          {t("running")}
        </p>
      )}
      {error && <FormMessage error={error} />}
    </div>
  );
}
