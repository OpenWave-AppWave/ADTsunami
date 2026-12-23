import { useTranslations } from "next-intl";
import { type ReactNode } from "react";
import { cn } from "cn";
import { SegmentedControl } from "@/components/segmented-control";
import type { LeadForm } from "@/lib/lead-form";

const SCREENS = ["intro", "questions", "privacy", "end"] as const;
export type Screen = (typeof SCREENS)[number];

// Drawn, not built from controls: nothing here can be filled in, so nothing may take the focus.
const box = "shadow-[inset_0_0_0_1px_var(--input)]";
const Answer = () => <span aria-hidden="true" className={cn("block h-8 rounded-sm", box)} />;
const Mark = ({ round = false }: { round?: boolean }) => <span aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", round ? "rounded-full" : "rounded-sm", box)} />;
const lines = "[overflow-wrap:anywhere] whitespace-pre-line";

/** The form as a person sees it on a phone, one screen at a time. */
export function FormPreview({ form, page, screen, onScreen }: { form: LeadForm; page: string; screen: Screen; onScreen: (screen: Screen) => void }) {
  const t = useTranslations("forms.preview");
  const contact = useTranslations("generator.prefill");
  const { intro, consents, thankYou } = form;
  const empty = (value: string, placeholder: string) => (value.trim() ? value : <span className="text-muted-foreground">{placeholder}</span>);
  const screens: Record<Screen, { body: ReactNode; button: string | null }> = {
    intro: {
      body:
        intro.headline.trim() || intro.text.trim() ? (
          <>
            <p className={cn("text-base font-medium", lines)}>{empty(intro.headline, t("headline"))}</p>
            <p className={cn("text-sm", lines)}>{empty(intro.text, t("text"))}</p>
          </>
        ) : (
          <p className="text-sm text-text-secondary">{t("noIntro")}</p>
        ),
      button: t("next"),
    },
    questions: {
      body: (
        <>
          {form.questions.map((q, i) => (
            <div key={i} className="grid gap-1.5">
              <p className={cn("text-sm font-medium", lines)}>{empty(q.text, t("question"))}</p>
              {q.kind === "open" ? (
                <Answer />
              ) : (
                <ul className="grid gap-1.5">
                  {q.options.map((option, n) => (
                    <li key={n} className="flex gap-2 text-sm">
                      <Mark round />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{option}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
          {form.contact.length > 0 && (
            <div className="grid gap-3">
              <p className="text-xs text-muted-foreground">{t("contact")}</p>
              {form.contact.map((field) => (
                <div key={field} className="grid gap-1.5">
                  <p className="text-sm">{contact(field)}</p>
                  <Answer />
                </div>
              ))}
            </div>
          )}
          {!form.questions.length && !form.contact.length && <p className="text-sm text-text-secondary">{t("asksNothing")}</p>}
        </>
      ),
      button: t("next"),
    },
    privacy: {
      body: (
        <>
          {form.higherIntent && <p className="text-sm text-text-secondary">{t("review")}</p>}
          <p className="text-sm text-text-secondary">
            {t("policy")} <span className="text-foreground underline underline-offset-4 [overflow-wrap:anywhere]">{empty(form.privacy.text, t("link"))}</span>
          </p>
          {consents.boxes.length > 0 && (
            <div className="grid gap-3">
              <p className={cn("text-sm font-medium", lines)}>{consents.title}</p>
              <p className={cn("text-sm text-text-secondary", lines)}>{consents.text}</p>
              <ul className="grid gap-3">
                {consents.boxes.map((consent, i) => (
                  <li key={i} className="flex gap-2 text-sm">
                    <Mark />
                    <span className={cn("min-w-0", lines)}>
                      {empty(consent.text, t("consent"))} <span className="text-xs text-muted-foreground">{t(consent.required ? "required" : "optional")}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ),
      button: t("send"),
    },
    end: {
      body: (
        <>
          <p className={cn("text-base font-medium", lines)}>{empty(thankYou.headline, t("headline"))}</p>
          <p className={cn("text-sm", lines)}>{thankYou.text}</p>
        </>
      ),
      button: thankYou.button === "none" ? null : thankYou.buttonText || t("button"),
    },
  };
  const { body, button } = screens[screen];
  const at = SCREENS.indexOf(screen);
  return (
    <div className="grid min-w-0 gap-3">
      <SegmentedControl label={t("screens")} value={screen} onValueChange={(value) => onScreen(value as Screen)} items={SCREENS.map((value) => ({ value, label: t(`names.${value}`) }))} />
      <div className="surface-panel grid min-h-80 max-w-[22rem] grid-rows-[auto_1fr_auto]">
        <div className="grid gap-2 px-4 pt-3">
          <p className="truncate text-xs text-muted-foreground">{page}</p>
          <div aria-hidden="true" className="h-0.5 bg-border">
            <div className="h-full bg-foreground" style={{ width: `${((at + 1) / SCREENS.length) * 100}%` }} />
          </div>
        </div>
        {/* Focusable so that a long form scrolls from the keyboard. */}
        <div role="group" aria-label={t("screen", { name: t(`names.${screen}`) })} tabIndex={0} className="grid max-h-[28rem] content-start gap-5 overflow-y-auto p-4 focus-visible:outline-offset-[-2px]">
          {body}
        </div>
        {button && (
          <div className="p-4 pt-0">
            <p className="grid min-h-9 place-items-center rounded-sm bg-primary px-3 py-1.5 text-center text-sm font-medium text-primary-foreground [overflow-wrap:anywhere]">{button}</p>
          </div>
        )}
      </div>
      <p className="max-w-prose text-xs text-muted-foreground">{t("note")}</p>
    </div>
  );
}
