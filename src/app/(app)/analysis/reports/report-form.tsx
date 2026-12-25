"use client";

import { cn } from "cn";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DateField } from "@/components/date-field";
import { FormMessage } from "@/components/form-message";
import { SegmentedControl } from "@/components/segmented-control";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import type { ReportRequest } from "./actions";
import { useWriting } from "./controls";

const TEMPLATES = ["client", "team"] as const;
const LANGUAGES = ["pl", "en"] as const;
type Missing = ReportRequest["without"];
type Choice = Omit<ReportRequest, "without" | "again">;

/**
 * What a report is about. New: freezes the figures in a draft and opens it. `change`: the same for a draft that is there.
 * Nothing is made while Meta did not say something: the member reads what is missing, and tries again or goes on without it.
 */
export function ReportForm({ accounts, periods, today, initial, change }: { accounts: { id: string; name: string }[]; periods: ReportRequest["period"][]; /** Each account's own day. */ today: Record<string, string>; initial: Choice; change?: { id: string; version: number } }) {
  const t = useTranslations("reports");
  const all = useTranslations();
  const errorText = useErrorText();
  const router = useRouter();
  const toast = useToast();
  const [choice, setChoice] = useState(initial);
  const [missing, setMissing] = useState<Missing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, start] = useLongTask();
  const writing = useWriting();
  const id = change ? "change" : "new";
  // A changed one stands in the narrow column beside the report.
  const columns = change ? "" : "@xl/main:grid-cols-2";

  const set = (next: Partial<Choice>) => {
    setChoice((c) => ({ ...c, ...next }));
    setMissing(null);
    setError(null);
  };
  const submit = (without: Missing, again = false) =>
    start(async () => {
      setError(null);
      const result = change ? await runLong("changeReport", change.id, change.version, { ...choice, without, again }) : await runLong("createReport", { ...choice, without, again });
      if (!result.ok) {
        setMissing("missing" in result ? result.missing : null);
        return setError(result.error);
      }
      setMissing(null);
      if (!change) return router.push(`/analysis/reports/${result.id}`);
      toast({ title: t("change.changed") });
      router.refresh();
    });

  // Said before the click: whoever reads the report next may not read this comment.
  const clears = !change ? null : choice.account !== initial.account ? "clearsAccount" : initial.template === "team" && choice.template === "client" ? "clearsTeam" : null;
  const day = today[choice.account];
  // Presets but the last month end today, which is not over.
  const running = choice.period === "custom" ? choice.until === day : choice.period !== "last_month";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit([]);
      }}
    >
      <fieldset disabled={writing} className="grid min-w-0 gap-5">
        {writing && <p className="text-sm text-pretty text-text-secondary">{t("change.writing")}</p>}
        <div className={cn("grid items-start gap-4 *:min-w-0", columns)}>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-account`}>{t("account")}</Label>
            <Select id={`${id}-account`} value={choice.account} onValueChange={(account) => set({ account })} options={accounts.map((a) => ({ value: a.id, label: a.name }))} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-period`}>{t("period")}</Label>
            <Select id={`${id}-period`} value={choice.period} onValueChange={(period) => set({ period: period as Choice["period"] })} options={periods.map((p) => ({ value: p, label: all(`adAccount.analysis.filters.presets.${p}`) }))} />
          </div>
          {choice.period === "custom" &&
            (["since", "until"] as const).map((key) => <DateField key={key} id={`${id}-${key}`} name={key} label={all(`adAccount.analysis.filters.${key}`)} value={choice[key]} onValueChange={(value) => set({ [key]: value })} max={day} invalid={error === "report_range"} />)}
        </div>
        {running && <p className="-mt-2 max-w-prose text-xs text-muted-foreground">{t("running")}</p>}

        <div className={cn("grid gap-4", columns)}>
          <div className="grid content-start justify-items-start gap-1.5">
            <span className="text-sm font-medium">{t("template")}</span>
            <SegmentedControl label={t("template")} value={choice.template} onValueChange={(template) => set({ template: template as Choice["template"] })} items={TEMPLATES.map((value) => ({ value, label: t(`templates.${value}`) }))} />
            <p className="text-xs text-pretty text-muted-foreground">{t(`templateHelp.${choice.template}`)}</p>
          </div>
          <div className="grid content-start justify-items-start gap-1.5">
            <span className="text-sm font-medium">{t("language")}</span>
            <SegmentedControl label={t("language")} value={choice.locale} onValueChange={(locale) => set({ locale: locale as Choice["locale"] })} items={LANGUAGES.map((value) => ({ value, label: t(`languages.${value}`) }))} />
          </div>
        </div>

        {clears && <p className="max-w-prose bg-warning-bg px-3 py-2 text-sm text-warning">{t(`change.${clears}`)}</p>}
        {missing && !reading ? (
          <div role="alert" className="grid max-w-prose gap-3 bg-warning-bg px-4 py-3 text-sm">
            <div className="grid gap-1">
              <p className="font-medium text-warning">{t("missing.title")}</p>
              <ul className="list-disc pl-5">
                {missing.map((part) => (
                  <li key={part}>{t(`missing.${part}`)}</li>
                ))}
              </ul>
              <p>{t("missing.body")}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => submit([], true)}>
                {t("missing.again")}
              </Button>
              <Button type="button" variant="secondary" onClick={() => submit(missing)}>
                {t("missing.without")}
              </Button>
            </div>
          </div>
        ) : (
          <Button type="submit" pending={reading} variant={change ? "secondary" : "default"} className="justify-self-start">
            {t(change ? "change.submit" : "create")}
          </Button>
        )}
        <TideProgress active={reading} label={t("reading")} expect={t("readingExpect")} className="max-w-md" />
        {error && !missing && (
          <div className="grid justify-items-start gap-2">
            <FormMessage error={errorText(error)} />
            {(error === "report_days" || error === "report_stale") && (
              <Link href={`/accounts/${choice.account}${error === "report_days" ? "#backfill-title" : ""}`} className="text-sm underline underline-offset-4">
                {error === "report_days" ? t("fetchDays") : all("campaigns.openAccount")}
              </Link>
            )}
          </div>
        )}
      </fieldset>
    </form>
  );
}
