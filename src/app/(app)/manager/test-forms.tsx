"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button, buttonVariants } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { answered, readAgain } from "@/lib/answered";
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
    <details className="grid" open={defaultVariable !== "hook" || undefined}>
      {/* The summary reads as a secondary button; open, the form follows under it. */}
      <summary className={buttonVariants({ variant: "secondary", className: "w-fit list-none [&::-webkit-details-marker]:hidden" })}>{t("new")}</summary>
      <form
        className="grid gap-5 pt-5 @xl/main:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setMessage({});
            const result = await answered(createTestAction({ accountId, variable, hypothesis, adAId: adA, adBId: adB }));
            if (!result.ok) {
              readAgain(result.error, router.refresh);
              return setMessage({ error: errorText(result.error) });
            }
            setHypothesis("");
            setMessage({ success: t("created") });
            router.refresh();
          });
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={id("variable")}>{t("fields.variable")}</Label>
          <Select id={id("variable")} value={variable} onValueChange={setVariable} options={VARIABLES.map((v) => ({ value: v, label: t(`variables.${v}`) }))} />
        </div>
        <div className="grid gap-5 @md/main:grid-cols-2">
          {(
            [
              ["adA", adA, setAdA],
              ["adB", adB, setAdB],
            ] as const
          ).map(([name, value, set]) => (
            <div key={name} className="grid min-w-0 gap-1.5">
              <Label htmlFor={id(name)}>{t(`fields.${name}`)}</Label>
              {/* An account can have many ads: the list is searchable. */}
              <Combobox id={id(name)} value={value} onValueChange={set} options={ads.map((a) => ({ value: a.id, label: a.name }))} />
            </div>
          ))}
        </div>
        <div className="@xl/main:col-span-2">
          <Textarea id={id("hypothesis")} label={t("fields.hypothesis")} help={t("hypothesisHelp")} required maxLength={500} rows={2} value={hypothesis} onChange={(e) => setHypothesis(e.target.value)} />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 @xl/main:col-span-2">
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
  // The clicked button carries the progress; the others wait.
  const [chosen, setChosen] = useState<string | null>(null);
  const decide = (status: "won_a" | "won_b" | "no_winner" | "stopped") => {
    setChosen(status);
    start(async () => {
      const result = await answered(decideTestAction({ id, status }));
      if (!result.ok) {
        readAgain(result.error, router.refresh);
        return toast({ title: errorText(result.error), variant: "error" });
      }
      toast({ title: t(`decided.${status}`) });
      router.refresh();
    });
  };
  const button = (status: "won_a" | "won_b" | "no_winner" | "stopped", variant: "secondary" | "ghost", label: string, object?: string) => (
    <Button type="button" size="sm" variant={variant} pending={pending && chosen === status} disabled={pending && chosen !== status} onClick={() => decide(status)}>
      {label}
      {object && <span className="sr-only">: {object}</span>}
    </Button>
  );
  return (
    <div role="group" aria-labelledby={`decide-${id}`} className="flex flex-wrap items-center gap-2">
      <span id={`decide-${id}`} className="mr-2 text-sm font-medium">
        {t("pickWinner")}
      </span>
      {button("won_a", "secondary", t("winA"), a)}
      {button("won_b", "secondary", t("winB"), b)}
      {button("no_winner", "secondary", t("noWinner"))}
      {button("stopped", "ghost", t("stop"))}
    </div>
  );
}
