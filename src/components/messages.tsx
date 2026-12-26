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

/** The other language of a page that was open during a release: its file is gone, the page from the server has the new one. */
const reload = () => {
  location.reload();
  return new Promise<never>(() => {});
};

export function Messages({ locale, timeZone, children }: { locale: Locale; timeZone: string; children: ReactNode }) {
  const { load, Hint } = FILES[locale];
  if (!loaded.has(locale)) loaded.set(locale, typeof window !== "undefined" && loaded.size > 0 ? load().catch(reload) : load());
  const { default: messages } = use(loaded.get(locale) as Promise<{ default: Texts }>);
  return (
    <NextIntlClientProvider locale={locale} timeZone={timeZone} messages={messages}>
      <Hint />
      {children}
    </NextIntlClientProvider>
  );
}
