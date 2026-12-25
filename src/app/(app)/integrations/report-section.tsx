"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Replaceable } from "@/components/replaceable";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { DEFAULT_COLOR, markColor } from "@/lib/report/color";
import { MAX_LOGO, MAX_LOGO_SIDE } from "@/lib/report/limits";
import { useLongTask } from "@/lib/use-long-task";
import { removeReportLogoAction, setReportColorAction } from "./actions";
import type { ReplaceableForm } from "./key-form";
import { ConfirmRemove } from "./meta-form";

type Brand = { color: string | null; logo: { width: number; height: number } | null; updatedAt: Date | null; updatedBy: string | null };

function LogoForm({ form }: { form: ReplaceableForm }) {
  const t = useTranslations("integrations.reports");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string>();
  const [sending, startSending] = useLongTask();

  const upload = (file: File) =>
    startSending(async () => {
      setError(undefined);
      const response = await fetch("/api/uploads/report-logo", { method: "POST", body: file }).catch(() => null);
      const result = (await response?.json().catch(() => null)) as { ok: true } | { ok: false; error: string } | null | undefined;
      if (!result?.ok) return setError(errorText(result?.error ?? (response ? `http_${response.status}` : "network")));
      toast({ title: t("logoSaved") });
      router.refresh();
      form.done();
    });

  return (
    <div className="grid justify-items-start gap-1.5">
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg"
        hidden
        aria-label={t("chooseLogo")}
        onChange={(e) => {
          const file = e.target.files?.[0];
          // The same file can be chosen again after an error.
          e.target.value = "";
          if (file) upload(file);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" pending={sending} aria-describedby="report-logo-help" onClick={() => input.current?.click()}>
          {t("chooseLogo")}
        </Button>
        {form.cancel(sending)}
      </div>
      <p id="report-logo-help" className="text-xs text-muted-foreground">
        {t("logoHelp", { size: MAX_LOGO / 1000, side: MAX_LOGO_SIDE })}
      </p>
      <FormMessage error={error} />
    </div>
  );
}

/** How PDF reports look (feature 028): the team's logo on the cover and one colour for the charts. */
export function ReportSection({ saved }: { saved: Brand }) {
  const t = useTranslations("integrations");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const [color, setColor] = useState(saved.color ?? "");
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, start] = useLongTask();
  const code = `#${color.trim().toLowerCase().replace("#", "")}`;
  const known = /^#[0-9a-f]{6}$/.test(code) ? code : null;
  const shown = known ?? (color.trim() ? null : DEFAULT_COLOR);

  return (
    <div className="grid gap-8">
      <div className="grid gap-3">
        <h3 className="text-sm font-medium">{t("reports.logo")}</h3>
        <Replaceable
          name={t("reports.logo")}
          saved={Boolean(saved.logo)}
          summary={
            saved.logo && (
              // White, as the page of a report: a logo is made for paper.
              <div className="justify-self-start border border-border bg-white p-3">
                {/* eslint-disable-next-line @next/next/no-img-element -- the team's own file behind a session; the optimizer is off */}
                <img src={`/api/uploads/report-logo?v=${saved.updatedAt?.getTime()}`} alt={t("reports.logoAlt")} width={saved.logo.width} height={saved.logo.height} className="h-14 w-auto max-w-56 object-contain" />
              </div>
            )
          }
          actions={
            <ConfirmRemove
              label={t("reports.removeLogo")}
              title={t("reports.removeLogoTitle")}
              body={t("reports.removeLogoBody")}
              confirm={t("reports.removeLogo")}
              onConfirm={async () => {
                const result = await removeReportLogoAction();
                if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
                toast({ title: t("reports.logoRemoved") });
                router.refresh();
              }}
            />
          }
        >
          {(form) => <LogoForm form={form} />}
        </Replaceable>
      </div>

      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setMessage({});
            const result = await setReportColorAction(color);
            if (!result.ok) return setMessage({ error: errorText(result.error) });
            setMessage({ success: t("reports.colorSaved") });
            router.refresh();
          });
        }}
      >
        <Field id="report-color" label={t("reports.color")} help={t("reports.colorHelp")} value={color} onChange={(e) => setColor(e.target.value)} placeholder={DEFAULT_COLOR} maxLength={9} spellCheck={false} autoCapitalize="none" className="max-w-40 font-mono" />
        {shown && (
          <div className="flex items-center gap-3 text-sm text-text-secondary">
            <span aria-hidden className="size-8 shrink-0 border border-border" style={{ backgroundColor: shown }} />
            <p className="max-w-prose">{t(markColor(shown) === shown ? "reports.colorFits" : "reports.colorTooLight")}</p>
          </div>
        )}
        <Button type="submit" variant="secondary" pending={pending} className="justify-self-start">
          {t("reports.saveColor")}
        </Button>
        <FormMessage error={message.error} success={message.success} />
      </form>
      {saved.updatedAt && <p className="text-xs text-muted-foreground">{t("changed", { name: saved.updatedBy ?? t("system"), date: format.dateTime(saved.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>}
    </div>
  );
}
