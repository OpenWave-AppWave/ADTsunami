"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Textarea } from "@/components/textarea";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useErrorText } from "@/app/(app)/integrations/meta-form";
import type { Brief } from "@/lib/ad-generator/schema";
import { type BriefInput, createBriefAction, updateBriefAction } from "./actions";

// Value Equation order (research.md): offer, who, dream outcome, likelihood, time, effort, then the Grand Slam extras.
const FIELDS = [
  { key: "offer", max: 2000, long: true },
  { key: "offerName", max: 200 },
  { key: "avatar", max: 1000, long: true },
  { key: "dreamOutcome", max: 1000, long: true },
  { key: "proof", max: 2000, long: true },
  { key: "timeToResult", max: 300 },
  { key: "effortRemoved", max: 1000, long: true },
  { key: "guarantee", max: 1000, long: true },
  { key: "scarcityUrgency", max: 1000, long: true },
  { key: "bonuses", max: 1000, long: true },
  { key: "leadMagnet", max: 1000, long: true },
  { key: "ctaGoal", max: 300 },
  { key: "industryNotes", max: 1000, long: true },
] as const satisfies { key: Exclude<keyof Brief, "language">; max: number; long?: boolean }[];

const EMPTY: BriefInput = { name: "", language: "pl", ...Object.fromEntries(FIELDS.map((f) => [f.key, ""])), offer: "" };

/**
 * The brief (name, Value Equation fields, language): creates a brief without `id` (with `referenceAdId` as its winner
 * reference when given), otherwise saves it.
 */
export function BriefForm({ id, initial, referenceAdId }: { id?: string; initial?: Partial<BriefInput>; referenceAdId?: string }) {
  const t = useTranslations("generator");
  const errorText = useErrorText();
  const router = useRouter();
  const [values, setValues] = useState<BriefInput>({ ...EMPTY, ...initial });
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useTransition();
  const set = (key: keyof BriefInput) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setMessage({});
          if (!id) {
            const result = await createBriefAction(values, referenceAdId);
            if (!result.ok) return setMessage({ error: errorText(result.error) });
            return router.push(`/generator/${result.id}`);
          }
          const result = await updateBriefAction(id, values);
          setMessage(result.ok ? { success: t("briefSaved") } : { error: errorText(result.error) });
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
        <Field id="brief-name" label={t("fields.name")} required maxLength={200} value={values.name} onChange={set("name")} />
        <div className="grid content-start gap-1.5">
          <Label htmlFor="brief-language">{t("fields.language")}</Label>
          <NativeSelect id="brief-language" value={values.language} onChange={set("language")}>
            <option value="pl">{t("languages.pl")}</option>
            <option value="en">{t("languages.en")}</option>
          </NativeSelect>
        </div>
      </div>
      {FIELDS.map((f) => {
        const props = {
          id: `brief-${f.key}`,
          label: t(`fields.${f.key}`),
          help: t(`help.${f.key}`),
          maxLength: f.max,
          required: f.key === "offer",
          minLength: f.key === "offer" ? 3 : undefined,
          value: values[f.key] ?? "",
          onChange: set(f.key),
        };
        return "long" in f ? <Textarea key={f.key} rows={3} {...props} /> : <Field key={f.key} {...props} />;
      })}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" pending={pending}>
          {id ? t("saveBrief") : t("createBrief")}
        </Button>
      </div>
      <FormMessage error={message.error} success={message.success} />
    </form>
  );
}
