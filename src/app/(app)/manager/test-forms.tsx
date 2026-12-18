"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { createTestAction, decideTestAction } from "./actions";

const VARIABLES = ["hook", "callout", "offer", "image", "form", "audience", "other"] as const;

/** "Nowy test": the variable (constraint), the hypothesis and the two ads of the account. */
export function NewTestForm({ accountId, ads, defaultVariable }: { accountId: string; ads: { id: string; name: string }[]; defaultVariable: string }) {
  const t = useTranslations("manager.tests");
  const errorText = useErrorText("manager");
  const router = useRouter();
  const [variable, setVariable] = useState(defaultVariable);
  const [hypothesis, setHypothesis] = useState("");
  const [adA, setAdA] = useState(ads[0]?.id ?? "");
  const [adB, setAdB] = useState(ads[1]?.id ?? "");
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, start] = useLongTask();
  if (ads.length < 2) return <p className="text-sm text-text-secondary">{t("needTwoAds")}</p>;
  const id = (name: string) => `test-${accountId}-${name}`;
  return (
    <details className="rounded-md border border-border p-4" open={defaultVariable !== "hook" || undefined}>
      <summary className="cursor-pointer text-sm font-medium">{t("new")}</summary>
      <form
        className="mt-3 grid gap-3 @xl/main:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setMessage({});
            const result = await createTestAction({ accountId, variable, hypothesis, adAId: adA, adBId: adB });
            if (!result.ok) return setMessage({ error: errorText(result.error) });
            setHypothesis("");
            setMessage({ success: t("created") });
            router.refresh();
          });
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={id("variable")}>{t("fields.variable")}</Label>
          <NativeSelect id={id("variable")} value={variable} onChange={(e) => setVariable(e.target.value)}>
            {VARIABLES.map((v) => (
              <option key={v} value={v}>
                {t(`variables.${v}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-3 @md/main:grid-cols-2">
          {(
            [
              ["adA", adA, setAdA],
              ["adB", adB, setAdB],
            ] as const
          ).map(([name, value, set]) => (
            <div key={name} className="grid min-w-0 gap-1.5">
              <Label htmlFor={id(name)}>{t(`fields.${name}`)}</Label>
              <NativeSelect id={id(name)} value={value} onChange={(e) => set(e.target.value)}>
                {ads.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ))}
        </div>
        <div className="@xl/main:col-span-2">
          <Textarea id={id("hypothesis")} label={t("fields.hypothesis")} help={t("hypothesisHelp")} required maxLength={500} rows={2} value={hypothesis} onChange={(e) => setHypothesis(e.target.value)} />
        </div>
        <div className="flex flex-wrap items-center gap-3 @xl/main:col-span-2">
          <Button type="submit" pending={pending} disabled={adA === adB || !hypothesis.trim()}>
            {t("start")}
          </Button>
          {adA === adB && <p className="text-sm text-warning">{t("sameAd")}</p>}
          <FormMessage error={message.error} success={message.success} />
        </div>
      </form>
    </details>
  );
}

/** "Wybierz zwycięzcę": A, B, no winner, or stop. */
export function DecideTest({ id, a, b }: { id: string; a: string; b: string }) {
  const t = useTranslations("manager.tests");
  const errorText = useErrorText("manager");
  const toast = useToast();
  const router = useRouter();
  const [pending, start] = useLongTask();
  const decide = (status: "won_a" | "won_b" | "no_winner" | "stopped") =>
    start(async () => {
      const result = await decideTestAction({ id, status });
      if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
      toast({ title: t(`decided.${status}`) });
      router.refresh();
    });
  return (
    <div role="group" aria-label={t("pickWinner")} className="flex flex-wrap items-center gap-1.5">
      <span className="text-sm font-medium">{t("pickWinner")}</span>
      <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => decide("won_a")}>
        {t("winA")}
        <span className="sr-only">: {a}</span>
      </Button>
      <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => decide("won_b")}>
        {t("winB")}
        <span className="sr-only">: {b}</span>
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => decide("no_winner")}>
        {t("noWinner")}
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => decide("stopped")}>
        {t("stop")}
      </Button>
    </div>
  );
}
