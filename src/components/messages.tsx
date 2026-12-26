"use client";

import { type Messages as Texts, NextIntlClientProvider } from "next-intl";
import dynamic from "next/dynamic";
import { type ReactNode, use } from "react";
import type { Locale } from "@/lib/locale";

// Every text of a language as a file the browser keeps until the next release. In the page it was three quarters of
// every answer, and came again with every refresh.
const nothing = () => () => null;
const FILES = {
  // `Hint` draws nothing: Next.js names the file of a `dynamic` import in the page's head, so it comes with the scripts.
  pl: { load: () => import("../../messages/pl.json"), Hint: dynamic(() => import("../../messages/pl.json").then(nothing)) },
  en: { load: () => import("../../messages/en.json"), Hint: dynamic(() => import("../../messages/en.json").then(nothing)) },
};
// One promise for each language: `use` waits for the same one at every render.
const loaded = new Map<Locale, Promise<{ default: Texts }>>();

/**
 * Without its texts a page cannot go on. A file that does not come is most often one a release took away, so the page is
 * loaded anew: what the server sends then names the new one. Until then it stays as it came, readable. Once for each
 * file, which the error names: when the same one does not come again (or there is no storage to know it), it is shown.
 */
function anew(error: unknown) {
  const lost = sessionStorage.getItem("texts-lost") ?? "";
  if (lost.includes(String(error))) throw error;
  sessionStorage.setItem("texts-lost", `${lost}${error}\n`);
  setTimeout(() => location.reload(), 1000);
  return new Promise<never>(() => {});
}

export function Messages({ locale, timeZone, children }: { locale: Locale; timeZone: string; children: ReactNode }) {
  const { load, Hint } = FILES[locale];
  if (!loaded.has(locale)) loaded.set(locale, typeof window === "undefined" ? load() : load().catch(anew));
  const { default: messages } = use(loaded.get(locale) as Promise<{ default: Texts }>);
  return (
    <NextIntlClientProvider locale={locale} timeZone={timeZone} messages={messages}>
      <Hint />
      {children}
    </NextIntlClientProvider>
  );
}
