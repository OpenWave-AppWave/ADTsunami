import { useTranslations } from "next-intl";

/** What the helper needs from a next-intl translator (client `useTranslations`, server `getTranslations`). */
type Translator = { (key: string): string; has(key: string): boolean };

// Codes that come from our own code or a provider (snake_case); anything else is never echoed.
const REPORTABLE = /^[a-z0-9_]{1,80}$/;

/**
 * An error code as a sentence: the area's own text (`<namespace>.errors.<code>`), else the shared one
 * (`errors.<code>`), else the generic text with the code in brackets, so a new answer from a provider can be reported.
 */
export function errorText(t: Translator, code: string, namespace?: string) {
  if (namespace && t.has(`${namespace}.errors.${code}`)) return t(`${namespace}.errors.${code}`);
  if (t.has(`errors.${code}`)) return t(`errors.${code}`);
  return REPORTABLE.test(code) ? `${t("errors.generic")} (${code})` : t("errors.generic");
}

/** `errorText` bound to the current locale, for client components and synchronous server components. */
export function useErrorText(namespace?: string) {
  const t = useTranslations();
  return (code: string) => errorText(t, code, namespace);
}
